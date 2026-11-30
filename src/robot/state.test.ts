import zlib from 'node:zlib';

import { describe, expect, it } from 'vitest';

import {
  eventName,
  initialState,
  parseFurniture,
  parseRooms,
  reduce,
} from './state.js';

const x12 = initialState(true);
const t8 = initialState(false);

describe('eventName', () => {
  it('names replies and pushes alike', () => {
    expect(eventName('getBattery')).toBe('Battery');
    expect(eventName('onBattery')).toBe('Battery');
    expect(eventName('getCleanInfo_V2')).toBe('CleanInfo');
    expect(eventName('onCachedMapInfo')).toBe('CachedMapInfo');
  });
});

describe('reduce', () => {
  it('reads WorkState on newer robots', () => {
    const cleaning = reduce(x12, 'onWorkState', {
      robotState: { state: 'cleaning', cleanState: { type: 'freeClean' } },
      paused: 0,
    });

    expect(cleaning.activity).toBe('cleaning');
    expect(cleaning.cleanType).toBe('freeClean');
    expect(
      reduce(x12, 'getWorkState', {
        robotState: { state: 'cleaning' },
        paused: 1,
      }).activity,
    ).toBe('paused');
    expect(
      reduce(x12, 'onWorkState', {
        robotState: { state: 'idle' },
        stationState: { state: 'washing' },
      }).station,
    ).toBe('washing');
  });

  it('keeps a clean open while the robot is at the station mid-clean', () => {
    const away = reduce(x12, 'onWorkState', {
      robotState: { state: 'cleaning', cleanState: { type: 'auto' } },
      stationState: { state: 'goCharging' },
      paused: 0,
    });

    expect(away.activity).toBe('returning');
    expect(away.inClean).toBe(true);
    expect(
      reduce(x12, 'onWorkState', {
        robotState: { state: 'idle' },
        stationState: { state: 'goCharging' },
      }).inClean,
    ).toBe(false);
  });

  it('ignores CleanInfo on newer robots, which always say idle there', () => {
    const cleaning = { ...x12, activity: 'cleaning' as const };

    expect(reduce(cleaning, 'onCleanInfo_V2', { state: 'idle' }).activity).toBe(
      'cleaning',
    );
  });

  it('reads CleanInfo on older robots', () => {
    expect(
      reduce(t8, 'onCleanInfo_V2', {
        state: 'clean',
        cleanState: { motionState: 'working', content: { type: 'spotArea' } },
      }),
    ).toMatchObject({ activity: 'cleaning', cleanType: 'spotArea' });
    expect(
      reduce(t8, 'onCleanInfo_V2', {
        state: 'clean',
        cleanState: { motionState: 'pause' },
      }).activity,
    ).toBe('paused');
    expect(reduce(t8, 'onCleanInfo_V2', { state: 'goCharging' }).activity).toBe(
      'returning',
    );
  });

  it('keeps only real errors', () => {
    expect(reduce(t8, 'onError', { code: [100] }).errors).toEqual([]);
    expect(reduce(t8, 'onError', { code: [102, 0] }).errors).toEqual([102]);
    expect(reduce(t8, 'onError', { code: 1027 }).errors).toEqual([1027]);
  });

  it('reads battery, charging and settings', () => {
    expect(reduce(t8, 'getBattery', { value: 87, isLow: 0 })).toMatchObject({
      battery: 87,
      batteryLow: false,
    });
    expect(reduce(t8, 'onChargeState', { isCharging: 1 })).toMatchObject({
      charging: true,
      docked: true,
    });
    expect(reduce(t8, 'onSpeed', { speed: 1000 }).suction).toBe(1000);
    expect(reduce(x12, 'onWorkMode', { mode: 3 }).workMode).toBe(3);
    expect(
      reduce(t8, 'getWaterInfo', { enable: 1, amount: 2, type: 1 }),
    ).toMatchObject({ mopAttached: true, water: 2 });
    expect(
      reduce(x12, 'getWaterInfo', { enable: 0, customAmount: 30 }).water,
    ).toBeUndefined();
  });

  it('follows the station emptying the dust bin', () => {
    const emptying = reduce(t8, 'onAutoEmpty', { status: 1, enable: 1 });

    expect(emptying.station).toBe('emptying');
    expect(reduce(emptying, 'onAutoEmpty', { status: 0 }).station).toBe('idle');
  });

  it('lists the built maps and the one in use', () => {
    const state = reduce(x12, 'getCachedMapInfo', {
      info: [
        { mid: '9', index: 1, built: 1, using: 0, name: 'Upstairs' },
        { mid: '7', index: 0, built: 1, using: 1, name: '' },
        { mid: '0', index: 2, built: 0, using: 0 },
      ],
    });

    expect(state.maps.map((map) => map.id)).toEqual(['7', '9']);
    expect(state.mapId).toBe('7');
  });

  it('takes the map from the position while no map is built', () => {
    const state = reduce(t8, 'getPos', {
      deebotPos: { x: 10, y: -20, a: 0, invalid: 0 },
      mid: '557467832',
    });

    expect(state).toMatchObject({ position: [10, -20], mapId: '557467832' });
  });

  it('leaves the state alone for unknown events and empty data', () => {
    expect(reduce(t8, 'onSomethingNew', { a: 1 })).toBe(t8);
    expect(reduce(t8, 'onBattery', undefined)).toBe(t8);
  });
});

describe('parseRooms', () => {
  it('unpacks getMapSet_V2 rooms', () => {
    const rows = [
      ['0', '', '0', '2', '0', '-225', '-6625', '1-0-2', ' ', '1'],
      ['2', 'Kitchen', '0', '0', '0', '1500', '300', '', ' ', '1'],
    ];
    const subsets = zlib
      .zstdCompressSync(Buffer.from(JSON.stringify(rows)))
      .toString('base64');

    expect(parseRooms('7', { mid: '7', subsets })).toEqual([
      { id: '0', mapId: '7', name: '', type: 0, center: [-225, -6625] },
      { id: '2', mapId: '7', name: 'Kitchen', type: 0, center: [1500, 300] },
    ]);
  });

  it('reads getMapSet rooms', () => {
    expect(
      parseRooms('5', {
        subsets: [
          { mssid: '4', name: 'Bedroom', subtype: '3' },
          { mssid: '5' },
        ],
      }),
    ).toEqual([
      { id: '4', mapId: '5', name: 'Bedroom', type: 3 },
      { id: '5', mapId: '5', name: '', type: 0 },
    ]);
  });

  it('gives no rooms for a map without any', () => {
    expect(parseRooms('5', { count: 0, subsets: [] })).toEqual([]);
    expect(parseRooms('5', { subsets: '' })).toEqual([]);
    expect(parseRooms('5', {})).toEqual([]);
  });
});

describe('clean queue and furniture', () => {
  const pack = (value: unknown): string =>
    zlib
      .zstdCompressSync(Buffer.from(JSON.stringify(value)))
      .toString('base64');

  it('reads the clean queue, rooms and zones in order', () => {
    const info = pack([
      {
        queue_state: 1,
        content: [
          {
            task_id: 12,
            order: 2,
            task_area: {
              area_type: 2,
              id: 0,
              map_id: 427871156,
              contour: [
                { x: -1053, y: -2958 },
                { x: -1653, y: -1983 },
              ],
            },
            task_status: { status: 1, start_time: '0', end_time: '' },
          },
          {
            task_id: 11,
            order: 1,
            type: 1,
            sub_type_deebot: 31,
            sub_type_omni: 255,
            task_area: { area_type: 0, id: 3, map_id: 427871156 },
            task_status: {
              status: 2,
              start_time: '1764500000000',
              end_time: '0',
            },
          },
        ],
      },
    ]);

    expect(reduce(x12, 'getCleanTaskQueue', { info, infoSize: 99 })).toEqual({
      ...x12,
      queue: [
        {
          id: 11,
          mapId: '427871156',
          roomId: '3',
          status: 2,
          kind: { type: 1, sub_type_deebot: 31, sub_type_omni: 255 },
          start: 1764500000000,
          end: undefined,
        },
        {
          id: 12,
          mapId: '427871156',
          center: [-1353, -2470],
          status: 1,
          kind: { type: 1, sub_type_deebot: 255, sub_type_omni: 255 },
          start: undefined,
          end: undefined,
        },
      ],
    });
    expect(
      reduce(x12, 'onCleanTaskQueue', { info: 'x', infoSize: 2 }).queue,
    ).toEqual([]);
  });

  it('reads the progress of a clean', () => {
    expect(
      reduce(x12, 'getWorkProgressReport', { clean: 11, wash: 20 }).progress,
    ).toBe(11);
  });

  it('reads furniture outlines, leaving carpets out', () => {
    const data = {
      info: [
        {
          content: '-1053,-2958;-1053,-1983;-1653,-1983;-1653,-2958;4',
          fid: 0,
          type: 4,
        },
        { content: '0,0;10,10;2', fid: 1, type: 20 },
      ],
    };

    expect(parseFurniture('427871156', data)).toEqual([
      {
        id: '0',
        mapId: '427871156',
        type: 4,
        outline: [
          [-1053, -2958],
          [-1053, -1983],
          [-1653, -1983],
          [-1653, -2958],
        ],
        center: [-1353, -2470],
      },
    ]);
  });
});
