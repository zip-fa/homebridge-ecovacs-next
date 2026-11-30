import { describe, expect, it } from 'vitest';

import type { CleanTask, RobotState } from '../robot/state.js';
import { initialState, TASK } from '../robot/state.js';
import { SUCTION } from '../robot/robot.js';

import {
  OPERATIONAL,
  PROGRESS,
  RUN_MODE,
  areaIdOf,
  cleanModeOf,
  cleanModes,
  countdownTime,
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
  it('offers suction always, and work modes or water levels where the robot has them', () => {
    const ids = (modes: { mode: number }[]) => modes.map(({ mode }) => mode);

    expect(ids(cleanModes({ workModes: false, waterLevels: false }))).toEqual([
      0, 1, 3, 4,
    ]);
    expect(ids(cleanModes({ workModes: true, waterLevels: false }))).toContain(
      13,
    );
    expect(ids(cleanModes({ workModes: false, waterLevels: true }))).toContain(
      23,
    );
  });

  it('finds the mode showing a setting', () => {
    const modes = cleanModes({ workModes: true, waterLevels: true });

    expect(cleanModeOf(modes, 'suction', SUCTION.quiet)).toBe(1);
    expect(cleanModeOf(modes, 'workMode', 2)).toBe(12);
    expect(cleanModeOf(modes, 'water', 3)).toBe(22);
    expect(cleanModeOf(modes, 'water', 9)).toBeUndefined();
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
