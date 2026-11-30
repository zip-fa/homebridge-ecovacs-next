import { Buffer } from 'node:buffer';

import { uuid } from '@homebridge/hap-nodejs';
import { describe, expect, it } from 'vitest';

import { continentOf, Region } from './brand.js';
import { installationId, uuidFrom } from './installation.js';
import { packet, readPackets } from './mqtt.js';
import { md5, sign } from './signing.js';

describe('installation', () => {
  it('makes the same UUID as HAP', () => {
    for (const text of ['someone@example.com', 'a', '']) {
      expect(uuidFrom(text)).toBe(uuid.generate(text));
    }
  });

  it('derives the device ID the earlier plugin used', () => {
    const email = 'someone@example.com';

    expect(installationId(email)).toBe(md5(`${uuid.generate(email)}0`));
  });
});

describe('signing', () => {
  it('signs the parameters in key order', () => {
    const key = { appKey: 'k', secret: 's' };
    const signed = sign({ b: 2, a: 1 }, key);

    expect(signed.a).toBe('1');
    expect(signed.b).toBe('2');
    expect(Object.values(signed)).toContain(md5('ka=1b=2s'));
  });
});

describe('region', () => {
  it('finds the continent of a country', () => {
    expect(continentOf('ua')).toBe('eu');
    expect(continentOf('US')).toBe('na');
    expect(continentOf('JP')).toBe('as');
    expect(continentOf('AU')).toBe('ww');
  });

  it('picks the regional servers', () => {
    const region = new Region('ecovacs', 'UA');

    expect(region.portal).toBe('https://api-app.dc-eu.ww.ecouser.net/api');
    expect(region.mqttHost).toBe('mq-eu.ecouser.net');
    expect(region.loginHost('api')).toBe('https://gl-ua-api.ecovacs.com');
    expect(new Region('yeedi', 'CN').loginHost('api')).toBe(
      'https://gl-cn-api.yeedi.cn',
    );
  });
});

describe('mqtt packets', () => {
  it('reads back what it writes, across split chunks', () => {
    const big = Buffer.alloc(300, 7);
    const stream = Buffer.concat([
      packet(3, 0, Buffer.from('hello')),
      packet(3, 2, big),
    ]);
    const seen: [number, number, number][] = [];
    const onPacket = (type: number, flags: number, body: Buffer): void => {
      seen.push([type, flags, body.length]);
    };

    const rest = readPackets(stream.subarray(0, 10), onPacket);

    readPackets(Buffer.concat([rest, stream.subarray(10)]), onPacket);

    expect(seen).toEqual([
      [3, 0, 5],
      [3, 2, 300],
    ]);
  });
});
