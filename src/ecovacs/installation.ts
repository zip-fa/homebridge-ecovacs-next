import { createHash } from 'node:crypto';

import { md5 } from './signing.js';

/**
 * A UUID from text, the same as HAP's uuid.generate: a SHA-1 of the text laid
 * out as a version 4 UUID
 */
export function uuidFrom(text: string): string {
  const hex = createHash('sha1').update(text).digest('hex');
  const variant = ((parseInt(hex[15], 16) & 0x3) | 0x8).toString(16);

  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(12, 15)}`,
    `${variant}${hex.slice(16, 19)}`,
    hex.slice(19, 31),
  ].join('-');
}

/**
 * The device ID this installation logs in with. It is derived from the
 * account the way earlier versions of the plugin did it, so a login that
 * already passed the Ecovacs check from here is not checked again
 */
export function installationId(email: string): string {
  return md5(`${uuidFrom(email)}0`);
}
