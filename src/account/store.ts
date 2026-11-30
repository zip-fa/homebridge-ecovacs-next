import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AccountSession, RiskCheck } from '../ecovacs/auth.js';
import type { RobotProfile } from '../robot/robot.js';

/** A robot as the settings UI lists it */
export interface DeviceSnapshot {
  did: string;
  name: string;
  model: string;
  /** The accessory UUID, which also names its Matter storage */
  uuid: string;
  online: boolean;
  battery?: number;
  activity?: string;
  charging?: boolean;
  docked?: boolean;
  rooms: number;
  profile?: RobotProfile;
}

export interface StoredAccount {
  /** The account the rest belongs to; anything stored for another is ignored */
  email?: string;
  session?: AccountSession;
  /** A sign-in held for the emailed code */
  riskCheck?: RiskCheck & { sentAt: number };
  devices?: DeviceSnapshot[];
}

/**
 * What the plugin keeps between runs, in one JSON file only the Homebridge
 * user can read: the Ecovacs sign-in, and the robots for the settings UI.
 * The settings UI reads and writes the same file.
 */
export class Store {
  private readonly file: string;
  /** Writes in turn, so one does not undo another */
  private writes: Promise<void> = Promise.resolve();

  constructor(private readonly dir: string) {
    this.file = join(dir, 'account.json');
  }

  /** What is stored for this account */
  async read(email: string): Promise<StoredAccount> {
    try {
      const stored: StoredAccount = JSON.parse(
        await readFile(this.file, 'utf8'),
      );

      return sameAccount(stored.email, email) ? stored : { email };
    } catch {
      return { email };
    }
  }

  /** Change some of what is stored for this account */
  update(email: string, changes: Partial<StoredAccount>): Promise<void> {
    const write = this.writes.then(() => this.write(email, changes));

    this.writes = write.catch(() => undefined);

    return write;
  }

  private async write(
    email: string,
    changes: Partial<StoredAccount>,
  ): Promise<void> {
    const next = { ...(await this.read(email)), ...changes, email };
    const temp = `${this.file}.tmp`;

    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await writeFile(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
    await chmod(temp, 0o600);
    await rename(temp, this.file);
  }
}

const sameAccount = (a = '', b = ''): boolean =>
  a.trim().toLowerCase() === b.trim().toLowerCase();
