import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { Store } from './store.js';

const session = { uid: 'u', accessToken: 't' };

describe('Store', () => {
  it('keeps what is stored for the account, readable by its owner only', async () => {
    const dir = join(await mkdtemp(join(tmpdir(), 'store-')), 'plugin');
    const store = new Store(dir);

    await store.update('Someone@Example.com', { session });

    expect((await store.read('someone@example.com')).session).toEqual(session);
    expect((await stat(join(dir, 'account.json'))).mode & 0o777).toBe(0o600);
  });

  it('ignores what was stored for another account', async () => {
    const store = new Store(await mkdtemp(join(tmpdir(), 'store-')));

    await store.update('a@example.com', { session });

    expect(await store.read('b@example.com')).toEqual({
      email: 'b@example.com',
    });
  });

  it('applies changes made at the same time', async () => {
    const store = new Store(await mkdtemp(join(tmpdir(), 'store-')));

    await Promise.all([
      store.update('a@example.com', { session }),
      store.update('a@example.com', { devices: [] }),
    ]);

    expect(await store.read('a@example.com')).toMatchObject({
      session,
      devices: [],
    });
  });
});
