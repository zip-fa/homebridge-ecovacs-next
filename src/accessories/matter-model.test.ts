import { describe, expect, it } from 'vitest';

import type { CleanTask, RobotState } from '../robot/state.js';
import { initialState, TASK } from '../robot/state.js';
import { SUCTION } from '../robot/robot.js';

import {
  OPERATIONAL,
  PROGRESS,
  RUN_MODE,
  areaIdOf,
  cleanModeRefusal,
  cleanModes,
  countdownTime,
  currentCleanMode,
  estimatedEndTime,
  operationalError,
  operationalState,
  powerSource,
  queueProgress,
  resumeRefusal,
  roomAt,
  roomName,
  runMode,
  runModeRefusal,
  serviceArea,
  workModesOf,
} from './matter-model.js';

const state = (changes: Partial<RobotState> = {}): RobotState => ({
  ...initialState(true),
  online: true,
  ...changes,
});

const room = (id: string, mapId = 'm1', name = '', type = 0) => ({
  id,
  mapId,
  name,
  type,
});

describe('run mode', () => {
  it('is idle unless a clean is going on, and mapping while one maps', () => {
    expect(runMode(state({ activity: 'returning' }), false)).toBe(
      RUN_MODE.idle,
    );
    expect(runMode(state({ activity: 'paused' }), false)).toBe(
      RUN_MODE.cleaning,
    );
    expect(runMode(state({ activity: 'cleaning' }), true)).toBe(
      RUN_MODE.mapping,
    );
  });
});

describe('refusals', () => {
  it('lets a clean start, or the robot stop, when nothing is in the way', () => {
    expect(runModeRefusal(state(), RUN_MODE.cleaning)).toBeUndefined();
    expect(
      runModeRefusal(state({ activity: 'cleaning' }), RUN_MODE.idle),
    ).toBeUndefined();
  });

  it('refuses a clean over one under way', () => {
    expect(
      runModeRefusal(state({ activity: 'cleaning' }), RUN_MODE.mapping),
    ).toEqual({ status: 3, statusText: 'Already cleaning' });
  });

  it('refuses a clean with the fault that stops it', () => {
    expect(runModeRefusal(state({ errors: [114] }), RUN_MODE.cleaning)).toEqual(
      { status: 67, statusText: 'Dust bin full' },
    );
    expect(runModeRefusal(state({ errors: [108] }), RUN_MODE.cleaning)).toEqual(
      { status: 65, statusText: 'Side brush tangled' },
    );
    expect(runModeRefusal(state({ errors: [302] }), RUN_MODE.cleaning)).toEqual(
      { status: 2, statusText: 'Dirty water tank full' },
    );
    expect(
      runModeRefusal(state({ errors: [1021] }), RUN_MODE.cleaning),
    ).toBeUndefined();
  });

  it('resumes only a paused robot without a fault', () => {
    expect(resumeRefusal(state({ activity: 'paused' }))).toBeUndefined();
    expect(resumeRefusal(state({ activity: 'idle' }))).toEqual({
      commandResponseState: {
        errorStateId: 3,
        errorStateDetails: 'Not paused',
      },
    });
    expect(resumeRefusal(state({ activity: 'paused', errors: [101] }))).toEqual(
      {
        commandResponseState: {
          errorStateId: 72,
          errorStateDetails: 'Battery low',
        },
      },
    );
  });
});

describe('clean modes', () => {
  const ids = (modes: { mode: number }[]) => modes.map(({ mode }) => mode);
  const tags = (modes: { mode: number; modeTags: { value: number }[] }[]) =>
    Object.fromEntries(
      modes.map(({ mode, modeTags }) => [mode, modeTags.map((t) => t.value)]),
    );
  const x12 = cleanModes({ workModes: workModesOf(0), water: 'custom' });
  const t8 = cleanModes({ workModes: [], water: 'levels' });

  it('offers each type alone and at each level, as the app offers them', () => {
    // Vacuum, Vacuum & Mop, Vacuum then Mop; Mop only is not offered on the X12
    expect(ids(x12)).toEqual([
      10, 11, 12, 13, 14, 20, 21, 22, 23, 24, 40, 41, 42, 43, 44,
    ]);
    expect(ids(cleanModes({ workModes: workModesOf(2) }))).toContain(30);
    expect(ids(t8)).toEqual([10, 11, 12, 13, 14, 20, 21, 22, 23, 24]);
    expect(ids(cleanModes({ workModes: [] }))).toEqual([10, 11, 12, 13, 14]);
  });

  it('tags every mode with its type, and no two alike', () => {
    const x12Tags = tags(x12);

    expect(x12Tags[10]).toEqual([16385]);
    expect(x12Tags[20]).toEqual([16385, 16386]);
    expect(x12Tags[21]).toEqual([16385, 16386, 2]);
    expect(x12Tags[40]).toEqual([16385, 16386, 16387]);
    expect(Object.values(x12Tags).every((t) => t.includes(16385))).toBe(true);

    for (const modes of [x12, t8]) {
      const sets = modes.map(({ modeTags }) =>
        modeTags
          .map((t) => t.value)
          .sort()
          .join(),
      );

      expect(new Set(sets).size).toBe(sets.length);
    }
  });

  it('shows the type the robot is in, whatever was last chosen', () => {
    // The bug: vacuum and mop showed as plain vacuum
    const mopping = state({ workMode: 0, suction: SUCTION.standard });

    expect(currentCleanMode(x12, mopping)).toBe(22);
    expect(currentCleanMode(x12, mopping, 12)).toBe(22);
    expect(currentCleanMode(x12, state({ workMode: 1, suction: 1 }))).toBe(13);
    expect(currentCleanMode(x12, state({ workMode: 3, suction: 2 }))).toBe(44);
    // Dry mopping and the like show as the type they belong to
    expect(currentCleanMode(x12, state({ workMode: 7, suction: 0 }))).toBe(42);
  });

  it('keeps showing a choice while the robot is as it left it', () => {
    const vacuuming = state({ workMode: 1, suction: SUCTION.quiet });

    expect(currentCleanMode(x12, vacuuming, 10)).toBe(10);
    expect(currentCleanMode(x12, vacuuming, 11)).toBe(11);
    expect(currentCleanMode(x12, vacuuming, 20)).toBe(11);
  });

  it('shows a type alone when its level is unknown', () => {
    expect(currentCleanMode(x12, state({ workMode: 0, suction: 9 }))).toBe(20);
  });

  it('shows water when mopping only, in steps of the app slider', () => {
    const mop = cleanModes({ workModes: workModesOf(2), water: 'custom' });

    expect(currentCleanMode(mop, state({ workMode: 2, customWater: 30 }))).toBe(
      32,
    );
    expect(currentCleanMode(mop, state({ workMode: 2, customWater: 5 }))).toBe(
      31,
    );
    expect(currentCleanMode(mop, state({ workMode: 2, customWater: 45 }))).toBe(
      34,
    );
  });

  it('follows the mop pad on robots without work modes', () => {
    const padOn = state({ mopAttached: true, water: 3, suction: 0 });
    const padOff = state({ mopAttached: false, water: 3, suction: 0 });

    expect(currentCleanMode(t8, padOn)).toBe(23);
    expect(currentCleanMode(t8, padOff)).toBe(12);
    expect(cleanModeRefusal({ mop: false }, padOn)?.status).toBe(3);
    expect(cleanModeRefusal({ mop: true }, padOff)?.status).toBe(3);
    expect(cleanModeRefusal({ mop: true, water: 2 }, padOn)).toBeUndefined();
    expect(cleanModeRefusal({ workMode: 1 }, padOn)).toBeUndefined();
  });
});

describe('operational state', () => {
  it('puts faults first, then what the robot and its station do', () => {
    expect(
      operationalState(state({ errors: [102], activity: 'cleaning' })),
    ).toBe(OPERATIONAL.error);
    expect(operationalState(state({ activity: 'returning' }))).toBe(
      OPERATIONAL.seekingCharger,
    );
    expect(operationalState(state({ docked: true, station: 'washing' }))).toBe(
      OPERATIONAL.cleaningMop,
    );
    expect(
      operationalState(
        state({ activity: 'paused', docked: true, station: 'washing' }),
      ),
    ).toBe(OPERATIONAL.cleaningMop);
    expect(
      operationalState(
        state({ docked: true, charging: true, station: 'drying' }),
      ),
    ).toBe(OPERATIONAL.charging);
    expect(operationalState(state({ docked: true, station: 'emptying' }))).toBe(
      OPERATIONAL.emptyingDustBin,
    );
    expect(operationalState(state({ docked: true, charging: true }))).toBe(
      OPERATIONAL.charging,
    );
    expect(operationalState(state({ docked: true }))).toBe(OPERATIONAL.docked);
    expect(operationalState(state())).toBe(OPERATIONAL.stopped);
  });

  it('names known faults, ignores notices, and reports unknown codes', () => {
    expect(operationalError([])).toEqual({ errorStateId: 0 });
    expect(operationalError([1021])).toEqual({ errorStateId: 0 });
    expect(operationalError([302])).toEqual({
      errorStateId: 74,
      errorStateDetails: 'Dirty water tank full',
    });
    expect(operationalError([4242])).toEqual({
      errorStateId: 2,
      errorStateDetails: 'Robot error 4242',
    });
  });
});

describe('service area', () => {
  it('numbers areas by map, and names rooms the way the app does', () => {
    const s = state({
      maps: [{ id: 'm1', name: 'Ground floor', slot: 0 }],
      rooms: [room('0'), room('2', 'm1', ' Kitchen ', 5), room('7', 'other')],
    });

    expect(serviceArea(s)).toEqual({
      supportedMaps: [{ mapId: 1, name: 'Ground floor' }],
      supportedAreas: [
        expect.objectContaining({
          areaId: 1000,
          mapId: 1,
          areaInfo: expect.objectContaining({
            locationInfo: expect.objectContaining({ locationName: 'Room' }),
          }),
        }),
        expect.objectContaining({
          areaId: 1002,
          areaInfo: expect.objectContaining({
            locationInfo: {
              locationName: 'Kitchen',
              floorNumber: null,
              areaType: 47,
            },
          }),
        }),
      ],
    });
  });

  it('lists rooms without a map while the robot has none saved', () => {
    const s = state({ rooms: [room('1', 'x')] });

    expect(serviceArea(s)).toMatchObject({
      supportedMaps: [],
      supportedAreas: [{ areaId: 1001, mapId: null }],
    });
    expect(areaIdOf(s, s.rooms[0])).toBe(1001);
  });

  it('finds the room the robot is in by the nearest room label', () => {
    const rooms = [
      { ...room('0'), center: [0, 0] as [number, number] },
      { ...room('1'), center: [5000, 0] as [number, number] },
    ];

    expect(roomAt(rooms, [4000, 100])?.id).toBe('1');
    expect(roomAt(rooms, undefined)).toBeUndefined();
    expect(roomName(room('27'))).toBe('Room 27');
  });

  it('lists furniture as landmarks to clean around, in the room they stand in', () => {
    const s = state({
      maps: [{ id: 'm1', name: '', slot: 0 }],
      rooms: [{ ...room('2', 'm1', '', 1), center: [0, 0] }],
      furniture: [
        { id: '0', mapId: 'm1', type: 4, outline: [], center: [100, 100] },
        { id: '1', mapId: 'm1', type: 1018, outline: [], center: [100, 100] },
        { id: '2', mapId: 'm1', type: 99999, outline: [], center: [100, 100] },
      ],
    });

    expect(serviceArea(s).supportedAreas.slice(1)).toEqual([
      {
        areaId: 1500,
        mapId: 1,
        areaInfo: {
          locationInfo: {
            locationName: 'Dining Table, Room 2',
            floorNumber: null,
            areaType: 52,
          },
          landmarkInfo: {
            landmarkTag: 18,
            relativePositionTag: 2,
          },
        },
      },
      expect.objectContaining({
        areaId: 1501,
        areaInfo: expect.objectContaining({ landmarkInfo: null }),
      }),
    ]);
  });
});

describe('progress', () => {
  const task = (id: number, changes: Partial<CleanTask>): CleanTask => ({
    id,
    mapId: 'm1',
    status: TASK.pending,
    kind: { type: 1, sub_type_deebot: 255, sub_type_omni: 255 },
    ...changes,
  });

  const s = state({
    activity: 'cleaning',
    maps: [{ id: 'm1', name: '', slot: 0 }],
    rooms: [room('0'), room('1'), room('2'), room('3')],
    furniture: [
      { id: '0', mapId: 'm1', type: 4, outline: [], center: [-1353, -2470] },
    ],
    queue: [
      task(1, { roomId: '0', status: TASK.cleaned, start: 1000, end: 61_000 }),
      task(2, { roomId: '1', status: TASK.skippedWhileCleaning }),
      task(3, { roomId: '2', status: TASK.cleaning, start: 61_000 }),
      task(4, { center: [-1353, -2470] }),
      task(5, { center: [9000, 9000] }),
    ],
    progress: 25,
  });

  it('follows the clean queue, room by room', () => {
    expect(queueProgress(s)).toEqual([
      { areaId: 1000, status: PROGRESS.completed, totalOperationalTime: 60 },
      { areaId: 1001, status: PROGRESS.skipped, totalOperationalTime: null },
      { areaId: 1002, status: PROGRESS.operating, totalOperationalTime: null },
      { areaId: 1500, status: PROGRESS.pending, totalOperationalTime: null },
    ]);
  });

  it('estimates the end from how long the part done took', () => {
    // 100 s for 25%, so 300 s more, rounded to the minute
    const now = 101_000;
    const end = Math.round((101 + 300) / 60) * 60 - 946_684_800;

    expect(estimatedEndTime(s, now)).toBe(end);
    expect(countdownTime(s, now)).toBe(end + 946_684_800 - 101);
    expect(estimatedEndTime({ ...s, progress: 2 }, now)).toBeNull();
    expect(estimatedEndTime({ ...s, activity: 'paused' }, now)).toBeNull();
  });
});

describe('power source', () => {
  it('reports the battery in half percents, its level and charging', () => {
    expect(powerSource(state({ battery: 15, charging: true }))).toEqual({
      batPercentRemaining: 30,
      batChargeLevel: 1,
      batChargeState: 1,
    });
    expect(powerSource(state({ battery: 100, docked: true }))).toMatchObject({
      batChargeState: 2,
    });
    expect(powerSource(state())).toMatchObject({ batPercentRemaining: null });
  });
});
