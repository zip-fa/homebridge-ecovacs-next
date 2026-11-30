import type {
  AccountSession,
  EcovacsLogin,
  PortalSession,
} from '../ecovacs/auth.js';
import type { DeviceInfo, RobotReply } from '../ecovacs/cloud.js';
import type { Log } from '../log.js';
import { Region } from '../ecovacs/brand.js';
import { EcovacsCloud } from '../ecovacs/cloud.js';
import { SessionRejected } from '../ecovacs/errors.js';
import { uuidFrom } from '../ecovacs/installation.js';
import { MqttClient } from '../ecovacs/mqtt.js';
import { brief } from '../log.js';
import { Robot } from '../robot/robot.js';

import type { DeviceSnapshot, Store } from './store.js';
import type { Credentials } from './sign-in.js';
import { loginFor, signIn } from './sign-in.js';

/** Read every robot's whole state this often; pushes cover the rest */
const REFRESH_MS = 5 * 60 * 1000;
/** Look at the session's expiry this often, and renew it a day ahead */
const RENEW_CHECK_MS = 60 * 60 * 1000;
const RENEW_AHEAD_MS = 24 * 60 * 60 * 1000;
const SNAPSHOT_DELAY_MS = 5_000;
/**
 * After a renewal fails, commands fail at once for this long instead of each
 * signing in with the password again, which Ecovacs may take for an attack
 */
const RENEW_RETRY_MS = 15 * 60 * 1000;

/** The accessory UUID of a robot, the same on every run */
export const robotUuid = (did: string): string => uuidFrom(`ecovacs-${did}`);

/**
 * An Ecovacs account: signed in, with its robots, one MQTT connection for
 * all their pushes, and the sessions renewed before they run out.
 */
export class Account {
  public robots: Robot[] = [];
  private readonly login: EcovacsLogin;
  private readonly region: Region;
  private cloud?: EcovacsCloud;
  private mqtt?: MqttClient;
  private session?: AccountSession;
  private renewing?: Promise<void>;
  private renewFailure?: { at: number; error: Error };
  private timers: NodeJS.Timeout[] = [];
  private snapshotTimer?: NodeJS.Timeout;

  constructor(
    private readonly credentials: Credentials,
    private readonly store: Store,
    private readonly log: Log,
    private readonly code?: string,
  ) {
    this.login = loginFor(credentials);
    this.region = new Region(credentials.brand, credentials.country);
  }

  /**
   * Sign in and list the robots. Their state is read in the background, so
   * this returns before slower robots have answered
   */
  async connect(): Promise<Robot[]> {
    const portal = await this.portalSession();
    const cloud = new EcovacsCloud(this.region, this.login.resource, portal);
    const devices = await cloud.devices();
    const stored = (await this.store.read(this.credentials.email)).devices;
    const profileOf = (did: string) =>
      stored?.find((device) => device.did === did)?.profile;
    const commands = {
      command: (device: DeviceInfo, name: string, data?: unknown) =>
        this.command(device, name, data),
    };

    this.cloud = cloud;
    this.robots = devices.map((device) => {
      const robot = new Robot(
        device,
        commands,
        this.prefixed(device.name),
        profileOf(device.did),
      );

      robot.on('state', () => this.snapshotSoon());

      return robot;
    });
    this.listen(portal, devices);
    this.refreshAll();
    this.timers.push(
      setInterval(() => this.refreshAll(), REFRESH_MS),
      setInterval(() => void this.renewIfDue(), RENEW_CHECK_MS),
    );
    this.snapshotSoon();

    return this.robots;
  }

  stop(): void {
    this.timers.forEach(clearInterval);
    clearTimeout(this.snapshotTimer);
    this.mqtt?.stop();
    this.robots.forEach((robot) => robot.dispose());
  }

  /** One MQTT connection for the pushes of every robot */
  private listen(portal: PortalSession, devices: DeviceInfo[]): void {
    const mqtt = new MqttClient({
      host: this.region.mqttHost,
      clientId: `${portal.uid}@ecouser/${this.login.resource}`,
      username: `${portal.uid}@ecouser`,
      password: portal.token,
    });

    mqtt.on('message', (topic: string, payload: Buffer) => {
      // iot/atr/<event>/<did>/<class>/<resource>/j
      const [, , event, did] = topic.split('/');
      const robot = this.robots.find((r) => r.device.did === did);

      try {
        const data: unknown = JSON.parse(payload.toString()).body?.data;

        this.log.debug(`[${robot?.name ?? did}] push ${event} ${brief(data)}`);
        robot?.onPush(event, data);
      } catch (err) {
        this.log.debug(`Unreadable push ${event}: ${err}`);
      }
    });
    let reconnect = false;

    // After a reconnect, catch up on what was missed meanwhile
    mqtt.on('connected', () => {
      this.log.debug(
        `MQTT connected to ${this.region.mqttHost}, for ${devices.length} robot(s)`,
      );

      if (reconnect) {
        this.refreshAll();
      }

      reconnect = true;
    });
    mqtt.on('disconnected', (reason: string) =>
      this.log.debug(`MQTT disconnected: ${reason}`),
    );

    for (const device of devices) {
      mqtt.subscribe(
        `iot/atr/+/${device.did}/${device.class}/${device.resource}/j`,
      );
    }

    mqtt.start();
    this.mqtt = mqtt;
  }

  /** A command to a robot, renewing the session once if the portal refuses it */
  private async command(
    device: DeviceInfo,
    name: string,
    data?: unknown,
  ): Promise<RobotReply> {
    const cloud = this.cloud as EcovacsCloud;
    const started = Date.now();
    const call = async () => {
      try {
        return await cloud.command(device, name, data);
      } catch (err) {
        if (!(err instanceof SessionRejected)) {
          throw err;
        }

        this.log.debug(`${name}: session refused, renewing it`);
        await this.renew();

        return cloud.command(device, name, data);
      }
    };
    const took = () => `${Date.now() - started} ms`;

    try {
      const reply = await call();

      this.log.debug(
        `[${device.name}] ${name} ${brief(data ?? {})} → ${reply.code}${reply.msg ? ` ${reply.msg}` : ''} ${brief(reply.data)} (${took()})`,
      );

      return reply;
    } catch (err) {
      this.log.debug(
        `[${device.name}] ${name} ${brief(data ?? {})} → ${String(err)} (${took()})`,
      );
      throw err;
    }
  }

  private refreshAll(): void {
    for (const robot of this.robots) {
      robot.refresh().catch((err) => this.log.debug(`Refresh: ${err}`));
    }
  }

  private async renewIfDue(): Promise<void> {
    const expiresAt = this.cloud?.session.expiresAt ?? 0;

    if (expiresAt - Date.now() < RENEW_AHEAD_MS) {
      await this.renew().catch((err) =>
        this.log.warn(`Could not renew the Ecovacs session: ${err.message}`),
      );
    }
  }

  /** A new portal session, for the cloud and MQTT alike. One at a time */
  private renew(): Promise<void> {
    const failure = this.renewFailure;

    if (failure && Date.now() - failure.at < RENEW_RETRY_MS) {
      return Promise.reject(failure.error);
    }

    this.renewing ??= this.portalSession(true)
      .then((portal) => {
        if (this.cloud) {
          this.cloud.session = portal;
        }

        this.mqtt?.setPassword(portal.token);
        this.renewFailure = undefined;
        this.log.debug('Renewed the Ecovacs session');
      })
      .catch((err: Error) => {
        this.renewFailure = { at: Date.now(), error: err };
        throw err;
      })
      .finally(() => {
        this.renewing = undefined;
      });

    return this.renewing;
  }

  /**
   * A portal session from the stored sign-in, signing in again with the
   * password once that is no longer accepted
   */
  private async portalSession(renewing = false): Promise<PortalSession> {
    const { email } = this.credentials;

    this.session ??= (await this.store.read(email)).session;

    if (this.session) {
      try {
        return await this.login.portalSession(this.session);
      } catch (err) {
        if (!(err instanceof SessionRejected)) {
          throw err;
        }

        this.log.debug(`Stored sign-in refused (${err.message}), signing in`);
      }
    }

    this.session = await signIn(
      this.credentials,
      this.store,
      renewing ? undefined : this.code,
    );

    return this.login.portalSession(this.session);
  }

  /** Keep the robot list the settings UI shows up to date */
  private snapshotSoon(): void {
    clearTimeout(this.snapshotTimer);
    this.snapshotTimer = setTimeout(() => {
      const devices: DeviceSnapshot[] = this.robots.map((robot) => ({
        did: robot.device.did,
        name: robot.device.name,
        model: robot.device.model,
        uuid: robotUuid(robot.device.did),
        online: robot.state.online,
        battery: robot.state.battery,
        activity: robot.state.activity,
        charging: robot.state.charging,
        docked: robot.state.docked,
        rooms: robot.state.rooms.length,
        profile: robot.profile,
      }));

      this.store
        .update(this.credentials.email, { devices })
        .catch((err) => this.log.debug(`Could not save the robots: ${err}`));
    }, SNAPSHOT_DELAY_MS);
  }

  private prefixed(name: string): Log {
    return {
      info: (message) => this.log.info(`[${name}] ${message}`),
      warn: (message) => this.log.warn(`[${name}] ${message}`),
      debug: (message) => this.log.debug(`[${name}] ${message}`),
    };
  }
}
