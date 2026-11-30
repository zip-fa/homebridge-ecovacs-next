import { join } from 'node:path';

import type {
  API,
  DynamicPlatformPlugin,
  Logging,
  MatterAccessory,
  PlatformAccessory,
} from 'homebridge';

import type { EcovacsConfig } from './config.js';
import type { Robot } from './robot/robot.js';
import { HapRobot } from './accessories/hap.js';
import { MatterRobot } from './accessories/matter.js';
import { Account } from './account/account.js';
import { CodeNeeded } from './account/sign-in.js';
import { Store } from './account/store.js';
import { detailed } from './log.js';
import { PLATFORM_NAME, PLUGIN_NAME, STORE_DIR } from './settings.js';

/** Try again this long after the cloud could not be reached */
const RETRY_MS = 5 * 60 * 1000;
/** Wait this long for a robot's state before registering it with Matter */
const READY_WAIT_MS = 20_000;

/**
 * The Ecovacs platform: signs in, then shows each robot as a Matter robot
 * vacuum when Homebridge has Matter, or as HomeKit switches when it has not.
 */
export class EcovacsPlatform implements DynamicPlatformPlugin {
  private readonly cachedHap = new Map<string, PlatformAccessory>();
  private readonly cachedMatter = new Map<string, MatterAccessory>();
  private account?: Account;
  private retryTimer?: NodeJS.Timeout;
  private shuttingDown = false;
  private readonly log: Logging;

  constructor(
    log: Logging,
    private readonly config: EcovacsConfig,
    private readonly api: API,
  ) {
    this.log = config.debug ? detailed(log) : log;
    this.log.debug(
      `Homebridge ${api.serverVersion}, Node ${process.version}, ${api.matter ? 'Matter' : 'HomeKit (no Matter)'}`,
    );
    api.on('didFinishLaunching', () => void this.start());
    api.on('shutdown', () => {
      this.shuttingDown = true;
      clearTimeout(this.retryTimer);
      this.account?.stop();
    });
  }

  configureAccessory(accessory: PlatformAccessory): void {
    this.cachedHap.set(accessory.UUID, accessory);
  }

  configureMatterAccessory(accessory: MatterAccessory): void {
    this.cachedMatter.set(accessory.UUID, accessory);
  }

  private async start(): Promise<void> {
    const { username, password, countryCode } = this.config;

    if (!username || !password || !countryCode) {
      this.log.warn('Sign in to Ecovacs in the plugin settings to begin');

      return;
    }

    const account = new Account(
      {
        brand: this.config.useYeedi ? 'yeedi' : 'ecovacs',
        country: countryCode,
        email: username,
        password,
      },
      new Store(join(this.api.user.storagePath(), STORE_DIR)),
      this.log,
      this.config.verificationCode?.trim() || undefined,
    );

    // Set first, so a shutdown during sign-in still stops it
    this.account = account;
    let robots: Robot[];

    try {
      robots = (await account.connect()).filter((r) => this.isShown(r));
    } catch (err) {
      account.stop();

      if (err instanceof CodeNeeded) {
        this.log.warn(err.message);
      } else if (!this.shuttingDown) {
        this.log.error(`Could not sign in to Ecovacs: ${err.message}`);
        this.retryTimer = setTimeout(() => void this.start(), RETRY_MS);
      }

      return;
    }

    if (this.shuttingDown) {
      account.stop();

      return;
    }

    this.log.info(
      `Signed in, with ${robots.length} robot(s): ${robots.map((r) => r.name).join(', ')}`,
    );

    // The account works; a failure here is Homebridge's, and signing in again
    // would not help
    try {
      await (this.api.matter
        ? this.showOnMatter(robots)
        : this.showOnHap(robots));
    } catch (err) {
      this.log.error(`Could not add the robots to Home: ${err.message}`);
    }
  }

  private isShown(robot: Robot): boolean {
    return !this.config.devices?.some(
      (device) => device.deviceId === robot.device.did && device.ignoreDevice,
    );
  }

  private async showOnMatter(robots: Robot[]): Promise<void> {
    const matter = this.api.matter as NonNullable<API['matter']>;

    // Robots that were HomeKit switches before Matter was turned on
    this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [
      ...this.cachedHap.values(),
    ]);

    // A robot's state shapes its clean modes and rooms; give each a moment
    await Promise.all(
      robots.map((robot) =>
        Promise.race([
          robot.ready,
          new Promise((resolve) => setTimeout(resolve, READY_WAIT_MS)),
        ]).then(() =>
          this.log.debug(
            `[${robot.name}] ${robot.state.online ? 'ready' : 'no state yet'}: ${robot.state.rooms.length} room(s), ${robot.state.maps.length} map(s)`,
          ),
        ),
      ),
    );

    const accessories = robots.map(
      (robot) => new MatterRobot(this.api, robot, robot.log),
    );
    const uuids = new Set(accessories.map((a) => a.uuid));
    const gone = [...this.cachedMatter.values()].filter(
      (cached) => !uuids.has(cached.UUID),
    );

    if (gone.length) {
      await matter.unregisterPlatformAccessories(
        PLUGIN_NAME,
        PLATFORM_NAME,
        gone,
      );
    }

    this.log.debug(
      `Registering ${accessories.length} Matter robot(s); ${gone.length} removed`,
    );
    await matter.registerPlatformAccessories(
      PLUGIN_NAME,
      PLATFORM_NAME,
      accessories.map((a) => a.accessory()),
    );
    this.log.debug('Matter robots registered');
    accessories.forEach((a) => a.markRegistered());
  }

  private async showOnHap(robots: Robot[]): Promise<void> {
    const { uuid } = this.api.hap;
    const added: PlatformAccessory[] = [];
    const kept = new Set<string>();

    for (const robot of robots) {
      const id = uuid.generate(robot.device.did);
      let accessory = this.cachedHap.get(id);

      if (!accessory) {
        accessory = new this.api.platformAccessory(robot.name, id);
        added.push(accessory);
      }

      kept.add(id);
      new HapRobot(this.api, accessory, robot, robot.log);
    }

    this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, added);
    this.api.unregisterPlatformAccessories(
      PLUGIN_NAME,
      PLATFORM_NAME,
      [...this.cachedHap.values()].filter((a) => !kept.has(a.UUID)),
    );
  }
}
