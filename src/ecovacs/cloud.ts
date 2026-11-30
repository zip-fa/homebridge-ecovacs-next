import type { PortalSession } from './auth.js';
import type { Region } from './brand.js';
import { REALM } from './auth.js';
import { EcovacsError, SessionRejected } from './errors.js';
import type { Json } from './http.js';
import { postJson } from './http.js';

/** A robot on the account, as the device list gives it */
export interface DeviceInfo {
  did: string;
  /** The model code, such as c4wu9j for the X12 OmniCyclone */
  class: string;
  resource: string;
  name: string;
  model: string;
  serialNumber: string;
}

/** The body of a robot's reply. Code 0 is success */
export interface RobotReply {
  code: number;
  msg?: string;
  data?: Json;
}

/** 'rcp not support' - the robot does not know the command */
export const UNSUPPORTED = 20003;

/**
 * The Ecovacs portal: the account's device list, and commands to its robots.
 * Robots on the older XMPP protocol (company eco-legacy) are left out.
 */
export class EcovacsCloud {
  constructor(
    private readonly region: Region,
    private readonly resource: string,
    public session: PortalSession,
  ) {}

  async devices(): Promise<DeviceInfo[]> {
    const reply = await this.post('appsvr/app.do', {
      todo: 'GetGlobalDeviceList',
      userid: this.session.uid,
    });

    return (reply.devices ?? [])
      .filter((device: Json) => device.company === 'eco-ng')
      .map((device: Json) => ({
        did: device.did,
        class: device.class,
        resource: device.resource,
        name: device.nick || device.deviceName || device.did,
        model: device.deviceName || device.class,
        serialNumber: device.name || device.did,
      }));
  }

  /** Send a command to a robot and return its reply */
  async command(
    device: DeviceInfo,
    name: string,
    data: unknown = {},
  ): Promise<RobotReply> {
    const query = new URLSearchParams({
      mid: device.class,
      did: device.did,
      td: 'q',
      u: this.session.uid,
      cv: '1.94.78',
      t: 'a',
      av: '2.2.4',
    });
    const reply = await this.post(`iot/devmanager.do?${query}`, {
      cmdName: name,
      payload: {
        header: { pri: '1', ts: Date.now(), tzm: 480, ver: '0.0.50' },
        body: { data },
      },
      payloadType: 'j',
      td: 'q',
      toId: device.did,
      toRes: device.resource,
      toType: device.class,
    });

    return reply.resp?.body ?? { code: 0 };
  }

  private async post(
    path: string,
    body: Record<string, unknown>,
  ): Promise<Json> {
    const auth = {
      with: 'users',
      userid: this.session.uid,
      realm: REALM,
      token: this.session.token,
      resource: this.resource,
    };
    const reply = await postJson(`${this.region.portal}/${path}`, {
      ...body,
      auth,
    });

    if (reply?.result === 'ok' || reply?.ret === 'ok') {
      return reply;
    }

    const code = String(reply?.errno ?? '');
    const message = `${reply?.error ?? 'Ecovacs portal request failed'} (code ${code})`;

    // 3 and 1004 are the portal's 'auth error' - the session has ended
    throw ['3', '1004'].includes(code)
      ? new SessionRejected(message, code)
      : new EcovacsError(message, code);
  }
}
