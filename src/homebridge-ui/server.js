import { createHash } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

import {
  HomebridgePluginUiServer,
  RequestError,
} from '@homebridge/plugin-ui-utils';

// The compiled plugin, next to this file in dist
import { CodeNeeded, signIn } from '../account/sign-in.js';
import { Store } from '../account/store.js';
import { STORE_DIR } from '../settings.js';

/**
 * The settings page's server: signs in to Ecovacs, lists the robots the
 * plugin last saw, and reads or resets their Matter pairing.
 */
class EcovacsUiServer extends HomebridgePluginUiServer {
  constructor() {
    super();

    this.onRequest('/status', ({ email } = {}) => this.status(email));
    this.onRequest('/sign-in', (credentials) => this.signIn(credentials));
    this.onRequest('/sign-out', () =>
      rm(join(this.storeDir, 'account.json'), { force: true }),
    );
    this.onRequest('/reset-pairing', ({ uuid } = {}) =>
      rm(matterDir(this.homebridgeStoragePath, uuid), {
        recursive: true,
        force: true,
      }),
    );
    this.ready();
  }

  get storeDir() {
    return join(this.homebridgeStoragePath, STORE_DIR);
  }

  /** The sign-in, and each robot with its Matter pairing */
  async status(email) {
    if (!email) {
      return { signedIn: false, codePending: false, devices: [] };
    }

    const stored = await new Store(this.storeDir).read(email);
    const devices = await Promise.all(
      (stored.devices ?? []).map(async (device) => ({
        ...device,
        matter: await this.pairing(device.uuid),
      })),
    );

    return {
      signedIn: Boolean(stored.session),
      codePending: Boolean(stored.riskCheck),
      devices,
    };
  }

  /** The robot's Matter pairing, or null while it is not on Matter */
  async pairing(uuid) {
    try {
      const file = join(
        matterDir(this.homebridgeStoragePath, uuid),
        'commissioning.json',
      );
      const { qrCode, manualPairingCode, commissioned } = JSON.parse(
        await readFile(file, 'utf8'),
      );

      return {
        qrCode: qrCode ?? null,
        manualPairingCode: manualPairingCode ?? null,
        commissioned: Boolean(commissioned),
      };
    } catch {
      return null;
    }
  }

  /** Sign in with the password, and the emailed code once Ecovacs asks */
  async signIn({ useYeedi, countryCode, username, password, code }) {
    if (!countryCode || !username || !password) {
      throw new RequestError('Enter the country, email and password', {});
    }

    try {
      await signIn(
        {
          brand: useYeedi ? 'yeedi' : 'ecovacs',
          country: countryCode,
          email: username,
          password,
        },
        new Store(this.storeDir),
        code?.trim() || undefined,
      );

      return { signedIn: true };
    } catch (err) {
      if (err instanceof CodeNeeded) {
        return { signedIn: false, codeNeeded: true };
      }

      throw new RequestError(err.message, {});
    }
  }
}

/**
 * The folder Homebridge keeps a Matter accessory's pairing in, named as its
 * ExternalMatterAccessoryPublisher names it: the first six bytes of
 * sha1(uuid), in uppercase hex
 */
function matterDir(storagePath, uuid) {
  if (!/^[0-9a-f-]{36}$/i.test(uuid ?? '')) {
    throw new RequestError('Not an accessory UUID', {});
  }

  const id = createHash('sha1')
    .update(uuid)
    .digest('hex')
    .slice(0, 12)
    .toUpperCase();

  return join(storagePath, 'matter', id);
}

(() => new EcovacsUiServer())();
