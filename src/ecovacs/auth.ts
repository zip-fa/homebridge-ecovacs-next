import type { Region } from './brand.js';
import {
  CodeRejected,
  EcovacsError,
  SessionRejected,
  WrongCredentials,
} from './errors.js';
import type { Json } from './http.js';
import { getJson, postJson } from './http.js';
import { md5, rsaEncrypt, sign } from './signing.js';

/**
 * The login of the current Ecovacs app (3.17), the only one Ecovacs accepts
 * since November 2026:
 *
 * 1. user/login2 with the RSA-encrypted account and password. On a device it
 *    has not seen before, Ecovacs holds the login for a risk check and hands
 *    out a ticket for it.
 * 2. user/sendEmailVerifyCode emails a code to the account address.
 * 3. user/loginByRiskVerify with the ticket and the code finishes the login.
 *
 * Any of these ends in an account session, which is long-lived and is kept so
 * the password and the emailed code are needed only once. The account session
 * is swapped for a portal session (getAuthCode, then loginByItToken), which
 * the device list, the commands and MQTT work with. It lasts about a week and
 * is renewed from the account session.
 */

const APP_VERSION = '3.17.2';
const REALM = 'ecouser.net';
const PORTAL_SESSION_DAYS = 7;

/** The long-lived session the login ends in */
export interface AccountSession {
  uid: string;
  accessToken: string;
}

/** The session the portal and MQTT work with. Its uid is not the account's */
export interface PortalSession {
  uid: string;
  token: string;
  expiresAt: number;
}

/** A login held for a check, waiting for the emailed code */
export interface RiskCheck {
  riskTicket: string;
  verifyId: string;
}

export type PasswordLogin =
  { session: AccountSession } | { riskTicket: string };

/** The data of a login API reply, or the error it carries */
function unwrap(reply: Json): Json {
  const code = String(reply?.code);
  const message = `${reply?.msg || 'Ecovacs login failed'} (code ${code})`;

  switch (code) {
    case '0000':
      return reply.data;
    case '1005':
    case '1010':
      throw new WrongCredentials('Wrong account or password', code);
    case '1012':
      throw new CodeRejected('The emailed code is wrong or has expired', code);
    default:
      throw new EcovacsError(message, code);
  }
}

export class EcovacsLogin {
  private publicKey?: string;

  /**
   * @param deviceId stands for this installation. Ecovacs trusts it once a
   * login from it has passed the check, so it must stay the same
   */
  constructor(
    private readonly region: Region,
    private readonly deviceId: string,
  ) {}

  /** The MQTT and portal resource of this installation */
  get resource(): string {
    return this.deviceId.slice(0, 8);
  }

  async withPassword(email: string, password: string): Promise<PasswordLogin> {
    const data = await this.call('v2', 'user/login2', {
      encryptAccount: await this.encrypt(email),
      encryptPwd: await this.encrypt(password),
    });

    // A held login carries a ticket, and may carry a uid and token that are
    // not yet good for anything - its result says which it is
    if (data?.riskTicket && data.loginResult !== 'SUCCESS') {
      return { riskTicket: data.riskTicket };
    }

    return { session: this.accountSession(data) };
  }

  /** Have Ecovacs email the code for a held login */
  async sendCode(email: string, riskTicket: string): Promise<RiskCheck> {
    const data = await this.call('v1', 'user/sendEmailVerifyCode', {
      encryptEmail: await this.encrypt(email),
      verifyType: 'EMAIL_LOGIN_RISK_CHECK',
      supportChar: 'N',
      isForce: 'N',
    });

    if (!data?.verifyId) {
      throw new EcovacsError('Ecovacs did not send a code', 'verifyId');
    }

    return { riskTicket, verifyId: data.verifyId };
  }

  /** Finish a held login with the emailed code */
  async withCode(
    email: string,
    check: RiskCheck,
    code: string,
  ): Promise<AccountSession> {
    const data = await this.call('v2', 'user/loginByRiskVerify', {
      riskTicket: check.riskTicket,
      encryptEmail: await this.encrypt(email),
      verifyId: check.verifyId,
      verifyCode: code.trim(),
    });

    return this.accountSession(data);
  }

  /** A new portal session from the account session */
  async portalSession(account: AccountSession): Promise<PortalSession> {
    const authCode = await this.authCode(account);
    const country =
      this.region.country === 'CN' ? 'Chinese' : this.region.country;
    const org =
      this.region.country === 'CN'
        ? this.region.brand.org.replace('WW', 'CN')
        : this.region.brand.org;
    const reply = await postJson(`${this.region.portal}/users/user.do`, {
      todo: 'loginByItToken',
      edition: 'ECOGLOBLE',
      userId: account.uid,
      token: authCode,
      realm: REALM,
      resource: this.resource,
      org,
      last: '',
      country,
    });

    if (reply?.result !== 'ok' || !reply.token) {
      throw new SessionRejected(
        `Portal login failed: ${reply?.error ?? 'no token'}`,
        String(reply?.errno ?? ''),
      );
    }

    const lifetime =
      Number(reply.last) > 0
        ? Number(reply.last)
        : PORTAL_SESSION_DAYS * 24 * 3600 * 1000;

    return {
      uid: reply.userId,
      token: reply.token,
      expiresAt: Date.now() + lifetime,
    };
  }

  private async authCode(account: AccountSession): Promise<string> {
    const params = {
      uid: account.uid,
      accessToken: account.accessToken,
      authTimespan: Date.now(),
      bizType: '',
      deviceId: this.deviceId,
      openId: 'global',
    };
    const url = `${this.region.loginHost('openapi')}/v1/global/auth/getAuthCode`;

    try {
      return unwrap(
        await getJson(url, sign(params, this.region.brand.authCodeKey)),
      ).authCode;
    } catch (err) {
      // Any refusal here means the account session is no longer good
      if (err instanceof EcovacsError) {
        throw new SessionRejected(err.message, err.code);
      }

      throw err;
    }
  }

  private accountSession(data: Json): AccountSession {
    if (
      !data?.uid ||
      !data.accessToken ||
      !['', undefined, 'SUCCESS'].includes(data.loginResult)
    ) {
      throw new EcovacsError(
        `Unexpected login result '${data?.loginResult}'`,
        'loginResult',
      );
    }

    return { uid: data.uid, accessToken: data.accessToken };
  }

  private async encrypt(text: string): Promise<string> {
    if (!this.publicKey) {
      const config = await this.call('v1', 'common/getConfig', {
        keys: 'PUBLIC.KEY.CONFIG',
      });
      const entry = config?.find?.(
        (item: Json) => item?.key === 'PUBLIC.KEY.CONFIG',
      );

      this.publicKey = JSON.parse(entry?.value ?? '{}').publicKey;

      if (!this.publicKey) {
        throw new EcovacsError('Ecovacs sent no login key', 'publicKey');
      }
    }

    return rsaEncrypt(text, this.publicKey);
  }

  /** A signed request to the login API, as the current app makes it */
  private async call(
    version: 'v1' | 'v2',
    endpoint: string,
    params: Record<string, string>,
  ): Promise<Json> {
    const meta = {
      country: this.region.country.toLowerCase(),
      lang: 'EN',
      deviceId: this.deviceId,
      appCode: this.region.brand.appCode,
      appVersion: APP_VERSION,
      channel: 'google_play',
      deviceType: '1',
    };
    const now = Date.now();
    const request = {
      ...params,
      requestId: md5(String(now / 1000)),
      authTimespan: now,
      authTimeZone: 'GMT-8',
    };
    const url = `${this.region.loginHost('api')}/${version}/private/${Object.values(meta).join('/')}/${endpoint}`;

    return unwrap(
      await getJson(
        url,
        sign(request, this.region.brand.loginKey, { ...meta, ...request }),
      ),
    );
  }
}

export { REALM };
