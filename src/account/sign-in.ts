import type { AccountSession } from '../ecovacs/auth.js';
import type { BrandName } from '../ecovacs/brand.js';
import { EcovacsLogin } from '../ecovacs/auth.js';
import { Region } from '../ecovacs/brand.js';
import { EcovacsError } from '../ecovacs/errors.js';
import { installationId } from '../ecovacs/installation.js';

import type { Store } from './store.js';

export interface Credentials {
  brand: BrandName;
  country: string;
  email: string;
  password: string;
}

/** Ecovacs held the sign-in and emailed a code to finish it */
export class CodeNeeded extends EcovacsError {
  constructor() {
    super(
      'Ecovacs emailed a sign-in code to the account. Enter it in the plugin settings to finish signing in',
      'codeNeeded',
    );
    this.name = 'CodeNeeded';
  }
}

/** Ask for a new code only after this long, so a restart loop does not flood the inbox */
const CODE_RESEND_MS = 15 * 60 * 1000;

/** The login for an account, from this installation */
export function loginFor(credentials: Credentials): EcovacsLogin {
  return new EcovacsLogin(
    new Region(credentials.brand, credentials.country),
    installationId(credentials.email),
  );
}

/**
 * Sign in with the password, and the emailed code when Ecovacs asks for
 * one. Without a code it has Ecovacs email one and throws CodeNeeded; called
 * again with the code, it finishes the held sign-in. The session is stored.
 */
export async function signIn(
  credentials: Credentials,
  store: Store,
  code?: string,
): Promise<AccountSession> {
  const { email, password } = credentials;
  const login = loginFor(credentials);
  const stored = await store.read(email);
  let session: AccountSession;

  if (code && stored.riskCheck) {
    session = await login.withCode(email, stored.riskCheck, code);
  } else {
    const result = await login.withPassword(email, password);

    if (!('session' in result)) {
      const recent =
        stored.riskCheck &&
        Date.now() - stored.riskCheck.sentAt < CODE_RESEND_MS;

      if (!recent) {
        const check = await login.sendCode(email, result.riskTicket);

        await store.update(email, {
          riskCheck: { ...check, sentAt: Date.now() },
        });
      }

      throw new CodeNeeded();
    }

    session = result.session;
  }

  await store.update(email, { session, riskCheck: undefined });

  return session;
}
