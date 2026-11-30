import { Buffer } from 'node:buffer';
import {
  constants,
  createHash,
  createPublicKey,
  publicEncrypt,
} from 'node:crypto';

/** MD5 is what the Ecovacs request signatures are made of - not a security measure here */
export function md5(text: string): string {
  return createHash('md5').update(text).digest('hex');
}

/**
 * Sign request parameters the way the Ecovacs login API checks them: md5 of
 * the app key, every signed parameter as key=value in key order, and the app
 * secret. The signed set can hold more than is sent (the request's path).
 */
export function sign(
  params: Record<string, string | number>,
  key: { appKey: string; secret: string },
  signed: Record<string, string | number> = params,
): Record<string, string> {
  const text = Object.keys(signed)
    .sort()
    .map((name) => `${name}=${signed[name]}`)
    .join('');
  const query = Object.fromEntries(
    Object.entries(params).map(([name, value]) => [name, String(value)]),
  );

  return {
    ...query,
    authAppkey: key.appKey,
    authSign: md5(key.appKey + text + key.secret),
  };
}

/** RSA-encrypt with a base64 SPKI public key, as the login API wants the account and password */
export function rsaEncrypt(text: string, publicKeyBase64: string): string {
  const key = createPublicKey({
    key: Buffer.from(publicKeyBase64, 'base64'),
    format: 'der',
    type: 'spki',
  });

  return publicEncrypt(
    { key, padding: constants.RSA_PKCS1_PADDING },
    Buffer.from(text, 'utf8'),
  ).toString('base64');
}
