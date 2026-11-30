import type { CleanTask, Furniture, Room, RobotState } from '../robot/state.js';
import { SUCTION } from '../robot/robot.js';
import { TASK } from '../robot/state.js';

/**
 * How a robot's state reads in Matter's RVC clusters, as plain functions of
 * the state. Matter numbers are the spec's (Matter 1.4, chapter 7).
 */

// ── Run mode ─────────────────────────────────────────────────────────────

const RUN_TAG = { idle: 16384, cleaning: 16385, mapping: 16386 };

export const RUN_MODE = { idle: 0, cleaning: 1, mapping: 2 };

export const runModes = [
  { label: 'Idle', mode: RUN_MODE.idle, modeTags: [{ value: RUN_TAG.idle }] },
  {
    label: 'Cleaning',
    mode: RUN_MODE.cleaning,
    modeTags: [{ value: RUN_TAG.cleaning }],
  },
  {
    // Ecovacs robots build their map as they clean, so mapping is a clean of
    // the whole home
    label: 'Mapping',
    mode: RUN_MODE.mapping,
    modeTags: [{ value: RUN_TAG.mapping }],
  },
];

/** The run mode the state is in; `mapping` while a mapping run goes on */
export function runMode(state: RobotState, mapping: boolean): number {
  if (state.activity !== 'cleaning' && state.activity !== 'paused') {
    return RUN_MODE.idle;
  }

  return mapping ? RUN_MODE.mapping : RUN_MODE.cleaning;
}

// ── Refusals ─────────────────────────────────────────────────────────────

/** ChangeToMode statuses (Mode Base, 1.10.7.2.1) */
const MODE_CHANGE = { genericFailure: 2, invalidInMode: 3, stuck: 65 };

/** SelectAreas and SkipArea statuses (Service Area, 1.17.7) */
export const AREA_STATUS = {
  invalidInMode: 2,
  invalidSkippedArea: 3,
};

export interface ModeChangeAnswer {
  status: number;
  statusText: string;
}

/**
 * Why the run mode can not change to `mode` now, or nothing when it can: a
 * clean does not start over one under way, nor while the robot has a fault
 */
export function runModeRefusal(
  state: RobotState,
  mode: number,
): ModeChangeAnswer | undefined {
  if (mode === RUN_MODE.idle) {
    return undefined;
  }

  if (state.activity === 'cleaning') {
    return {
      status: MODE_CHANGE.invalidInMode,
      statusText: 'Already cleaning',
    };
  }

  const { errorStateId, errorStateDetails = '' } = operationalError(
    state.errors,
  );

  if (errorStateId === ERROR.none) {
    return undefined;
  }

  // The run mode statuses 65 to 72 are the operational errors of the same
  // numbers; a jammed wheel or brush is the robot being stuck
  if (
    errorStateId === ERROR.wheelsJammed ||
    errorStateId === ERROR.brushJammed
  ) {
    return { status: MODE_CHANGE.stuck, statusText: errorStateDetails };
  }

  return {
    status:
      errorStateId >= ERROR.stuck && errorStateId <= ERROR.lowBattery
        ? errorStateId
        : MODE_CHANGE.genericFailure,
    statusText: errorStateDetails,
  };
}

export interface OperationalAnswer {
  commandResponseState: { errorStateId: number; errorStateDetails?: string };
}

/** Why the robot can not resume now, or nothing when it can */
export function resumeRefusal(
  state: RobotState,
): OperationalAnswer | undefined {
  const fault = operationalError(state.errors);

  if (fault.errorStateId !== ERROR.none) {
    return { commandResponseState: fault };
  }

  if (state.activity !== 'paused') {
    return {
      commandResponseState: {
        errorStateId: ERROR.commandInvalidInState,
        errorStateDetails: 'Not paused',
      },
    };
  }

  return undefined;
}

// ── Clean mode ───────────────────────────────────────────────────────────
//
// Home ignores mode labels: it builds its own controls from the tags, a type
// (Vacuum, Mop, or both) and one intensity (Quiet, Auto, Max, Deep Clean).
// So every mode carries its type, the current mode always tells the robot's
// real one, and each type has a plain mode plus one per level. Choosing a
// plain mode changes only the type, as the app's work mode picker does

const TAG = {
  auto: 0,
  quiet: 2,
  min: 6,
  max: 7,
  deepClean: 16384,
  vacuum: 16385,
  mop: 16386,
  vacuumThenMop: 16387,
};

/** Ecovacs work modes, which say what one clean does */
export const WORK_MODE = {
  vacuumAndMop: 0,
  vacuum: 1,
  mop: 2,
  vacuumThenMop: 3,
};

/**
 * The work modes the app offers on every robot that has them. Mop only it
 * offers on robots that can mop without vacuuming, which we see only when
 * the robot is in it
 */
const COMMON_WORK_MODES = [
  WORK_MODE.vacuum,
  WORK_MODE.vacuumAndMop,
  WORK_MODE.vacuumThenMop,
];

/**
 * A work mode as one of the four the app lists: the rarer ones it shows only
 * when the robot reports them are variants of these (5 and 7 mop after
 * vacuuming, 6 dry mopping, 8 jet mopping)
 */
export function workModeKind(mode: number | undefined): number | undefined {
  switch (mode) {
    case 5:
    case 7:
      return WORK_MODE.vacuumThenMop;
    case 6:
    case 8:
      return WORK_MODE.mop;
    default:
      return mode;
  }
}

/** What choosing a clean mode sets; what it leaves out stays as it is */
export interface CleanSetting {
  workMode?: number;
  suction?: number;
  /** Water level 1-4 */
  water?: number;
  /** Water flow 1-50, on robots that set it finely */
  customWater?: number;
  /** On robots without work modes the mop pad decides whether they mop */
  mop?: boolean;
}

export interface CleanMode {
  label: string;
  mode: number;
  modeTags: { value: number }[];
  setting: CleanSetting;
}

interface Level {
  tag: number;
  label: string;
  setting: CleanSetting;
}

/** Suction, as the app names it */
const SUCTION_LEVELS: Level[] = [
  { tag: TAG.quiet, label: 'Quiet', setting: { suction: SUCTION.quiet } },
  { tag: TAG.auto, label: 'Standard', setting: { suction: SUCTION.standard } },
  { tag: TAG.max, label: 'Strong', setting: { suction: SUCTION.max } },
  { tag: TAG.deepClean, label: 'Max', setting: { suction: SUCTION.maxPlus } },
];

/** Water in four steps (T8, T9, N8 ...) */
const WATER_LEVELS: Level[] = [
  { tag: TAG.min, label: 'Low', setting: { water: 1 } },
  { tag: TAG.auto, label: 'Medium', setting: { water: 2 } },
  { tag: TAG.max, label: 'High', setting: { water: 3 } },
  { tag: TAG.deepClean, label: 'Ultra High', setting: { water: 4 } },
];

/** Water on the app's 1-50 slider (X12, X1 ...); 30 is its default */
const CUSTOM_WATER_LEVELS: Level[] = [
  { tag: TAG.min, label: 'Low', setting: { customWater: 20 } },
  { tag: TAG.auto, label: 'Medium', setting: { customWater: 30 } },
  { tag: TAG.max, label: 'High', setting: { customWater: 40 } },
  { tag: TAG.deepClean, label: 'Highest', setting: { customWater: 50 } },
];

export interface Capabilities {
  /** The work modes to offer; none on robots without them */
  workModes: number[];
  /** How the robot sets water, if it does */
  water?: 'levels' | 'custom';
}

interface CleanType {
  id: number;
  label: string;
  tags: number[];
  setting: CleanSetting;
  levels: Level[];
}

function cleanTypes({ workModes, water }: Capabilities): CleanType[] {
  const waterLevels =
    water === 'custom'
      ? CUSTOM_WATER_LEVELS
      : water === 'levels'
        ? WATER_LEVELS
        : [];

  if (!workModes.length) {
    const vacuum = {
      id: 10,
      label: 'Vacuum',
      tags: [TAG.vacuum],
      setting: {},
      levels: SUCTION_LEVELS,
    };

    // With water, the robot mops whenever its mop pad is on
    return water
      ? [
          { ...vacuum, setting: { mop: false } },
          {
            id: 20,
            label: 'Vacuum & Mop',
            tags: [TAG.vacuum, TAG.mop],
            setting: { mop: true },
            levels: waterLevels,
          },
        ]
      : [vacuum];
  }

  const types: Record<number, Omit<CleanType, 'setting'>> = {
    [WORK_MODE.vacuum]: {
      id: 10,
      label: 'Vacuum',
      tags: [TAG.vacuum],
      levels: SUCTION_LEVELS,
    },
    [WORK_MODE.vacuumAndMop]: {
      id: 20,
      label: 'Vacuum & Mop',
      tags: [TAG.vacuum, TAG.mop],
      levels: SUCTION_LEVELS,
    },
    // The app greys out suction when mopping only, and water when not mopping
    [WORK_MODE.mop]: {
      id: 30,
      label: 'Mop',
      tags: [TAG.mop],
      levels: waterLevels,
    },
    [WORK_MODE.vacuumThenMop]: {
      id: 40,
      label: 'Vacuum then Mop',
      tags: [TAG.vacuum, TAG.mop, TAG.vacuumThenMop],
      levels: SUCTION_LEVELS,
    },
  };

  return Object.entries(types)
    .filter(([workMode]) => workModes.includes(Number(workMode)))
    .map(([workMode, type]) => ({
      ...type,
      setting: { workMode: Number(workMode) },
    }))
    .sort((a, b) => a.id - b.id);
}

/** The clean modes for a robot: each type, then that type at each level */
export function cleanModes(capabilities: Capabilities): CleanMode[] {
  return cleanTypes(capabilities).flatMap((type) => [
    {
      label: type.label,
      mode: type.id,
      modeTags: type.tags.map((value) => ({ value })),
      setting: type.setting,
    },
    ...type.levels.map((level, index) => ({
      label: `${type.label} · ${level.label}`,
      mode: type.id + index + 1,
      modeTags: [...type.tags, level.tag].map((value) => ({ value })),
      setting: { ...type.setting, ...level.setting },
    })),
  ]);
}

/** The work modes a robot has, from its state; none when it has none */
export function workModesOf(workMode: number | undefined): number[] {
  const kind = workModeKind(workMode);

  if (kind === undefined) {
    return [];
  }

  return kind === WORK_MODE.mop
    ? [...COMMON_WORK_MODES, WORK_MODE.mop]
    : COMMON_WORK_MODES;
}

/** The app's slider value as the level closest above it */
const customWaterLevel = (value: number): number =>
  CUSTOM_WATER_LEVELS.map((level) => level.setting.customWater ?? 0).find(
    (step) => value <= step,
  ) ?? 50;

/** Whether the robot is as a clean mode would leave it */
export function fits(setting: CleanSetting, state: RobotState): boolean {
  return (
    (setting.workMode === undefined ||
      setting.workMode === workModeKind(state.workMode)) &&
    (setting.mop === undefined || setting.mop === state.mopAttached) &&
    (setting.suction === undefined || setting.suction === state.suction) &&
    (setting.water === undefined || setting.water === state.water) &&
    (setting.customWater === undefined ||
      (state.customWater !== undefined &&
        setting.customWater === customWaterLevel(state.customWater)))
  );
}

/**
 * The clean mode to show: the one last chosen while the robot still is as it
 * left it, else the robot's type at its level, else its type alone
 */
export function currentCleanMode(
  modes: CleanMode[],
  state: RobotState,
  chosen?: number,
): number {
  const last = modes.find(({ mode }) => mode === chosen);

  if (last && fits(last.setting, state)) {
    return last.mode;
  }

  const fitting = modes.filter(({ setting }) => fits(setting, state));

  return (
    fitting.find(({ mode }) => mode % 10 !== 0)?.mode ??
    fitting[0]?.mode ??
    modes[0].mode
  );
}

/**
 * Why a clean mode can not be chosen, or nothing when it can: a robot
 * without work modes mops exactly when its mop pad is on
 */
export function cleanModeRefusal(
  setting: CleanSetting,
  state: RobotState,
): ModeChangeAnswer | undefined {
  if (setting.mop === undefined || setting.mop === state.mopAttached) {
    return undefined;
  }

  return {
    status: MODE_CHANGE.invalidInMode,
    statusText: setting.mop
      ? 'Attach the mop pad to mop'
      : 'Take off the mop pad to vacuum only',
  };
}

// ── Operational state ────────────────────────────────────────────────────

export const OPERATIONAL = {
  stopped: 0,
  running: 1,
  paused: 2,
  error: 3,
  seekingCharger: 64,
  charging: 65,
  docked: 66,
  emptyingDustBin: 67,
  cleaningMop: 68,
};

export const operationalStates = Object.values(OPERATIONAL).map(
  (operationalStateId) => ({ operationalStateId }),
);

const ERROR = {
  none: 0,
  unableToComplete: 2,
  commandInvalidInState: 3,
  dockNotFound: 64,
  stuck: 65,
  dustBinMissing: 66,
  dustBinFull: 67,
  waterTankEmpty: 68,
  waterTankMissing: 69,
  waterTankLidOpen: 70,
  mopPadMissing: 71,
  lowBattery: 72,
  dirtyWaterTankFull: 74,
  dirtyWaterTankMissing: 75,
  wheelsJammed: 76,
  brushJammed: 77,
  sensorObscured: 78,
};

/** Ecovacs error codes: the Matter error each is, and what it says */
const ERRORS: Record<number, [number, string]> = {
  101: [ERROR.lowBattery, 'Battery low'],
  102: [ERROR.stuck, 'Lifted off the floor'],
  103: [ERROR.wheelsJammed, 'Wheel blocked'],
  104: [ERROR.sensorObscured, 'Cliff sensor dirty or blocked'],
  105: [ERROR.stuck, 'Stuck'],
  108: [ERROR.brushJammed, 'Side brush tangled'],
  109: [ERROR.brushJammed, 'Main brush tangled'],
  110: [ERROR.dustBinMissing, 'Dust bin not installed'],
  111: [ERROR.sensorObscured, 'Bumper stuck'],
  112: [ERROR.sensorObscured, 'Laser distance sensor blocked'],
  114: [ERROR.dustBinFull, 'Dust bin full'],
  116: [ERROR.sensorObscured, 'Sensor dirty'],
  126: [ERROR.waterTankMissing, 'Water tank not installed'],
  128: [ERROR.mopPadMissing, 'Mop pads not installed'],
  129: [ERROR.brushJammed, 'Mop plate tangled'],
  301: [ERROR.waterTankEmpty, 'Clean water tank empty'],
  302: [ERROR.dirtyWaterTankFull, 'Dirty water tank full'],
  303: [ERROR.waterTankMissing, 'Clean water tank not installed'],
  304: [ERROR.dirtyWaterTankMissing, 'Dirty water tank not installed'],
  305: [ERROR.dirtyWaterTankFull, 'Dirty water tank full'],
  310: [ERROR.waterTankLidOpen, 'Water tank lid open'],
  311: [ERROR.dustBinFull, 'Replace the dust bag'],
  318: [ERROR.dirtyWaterTankFull, 'Dirty water tank full'],
  1027: [ERROR.dockNotFound, 'Cannot find the charging dock'],
  1068: [ERROR.dockNotFound, 'Cannot find the charging dock'],
};

/**
 * Notices that are not faults: a finished clean, returning to charge, worn
 * parts, and station notes such as a missing water module, which some
 * stations report all the time
 */
const NOT_FAULTS = new Set([
  106, 107, 113, 314, 1021, 1024, 1025, 1026, 1028, 1031,
]);

export function operationalError(errors: number[]): {
  errorStateId: number;
  errorStateDetails?: string;
} {
  const code = errors.find((error) => !NOT_FAULTS.has(error));

  if (code === undefined) {
    return { errorStateId: ERROR.none };
  }

  const [errorStateId, details] = ERRORS[code] ?? [
    ERROR.unableToComplete,
    `Robot error ${code}`,
  ];

  return { errorStateId, errorStateDetails: details };
}

export function operationalState(state: RobotState): number {
  if (operationalError(state.errors).errorStateId !== ERROR.none) {
    return OPERATIONAL.error;
  }

  // A mid-clean wash comes first: the robot reports the clean as paused
  // while its station washes the mop, though nobody paused it. Drying is
  // not Cleaning Mop: it takes hours, and Home offers no Start while a robot
  // cleans its mop, though the robot would start (as from the app)
  if (state.station === 'washing') {
    return OPERATIONAL.cleaningMop;
  }

  switch (state.activity) {
    case 'returning':
      return OPERATIONAL.seekingCharger;
    case 'cleaning':
      return OPERATIONAL.running;
    case 'paused':
      return OPERATIONAL.paused;
    default:
  }

  if (state.station === 'emptying') {
    return OPERATIONAL.emptyingDustBin;
  }

  if (state.charging) {
    return OPERATIONAL.charging;
  }

  return state.docked ? OPERATIONAL.docked : OPERATIONAL.stopped;
}

// ── Service area ─────────────────────────────────────────────────────────

/** Ecovacs room types, and the Matter common area each is */
const AREA_TYPE: Record<number, number> = {
  1: 52, // living room
  2: 21, // dining room
  3: 7, // bedroom
  4: 88, // study
  5: 47, // kitchen
  6: 6, // bathroom
  7: 49, // laundry
  8: 53, // lounge
  9: 86, // storeroom
  10: 45, // kids' room
  11: 89, // sunroom
  12: 16, // corridor
  13: 4, // balcony
  14: 42, // gym
};

/**
 * Ecovacs furniture types: the English name the app gives each, and the
 * Matter landmark it is, where Matter has one
 */
const FURNITURE: Record<number, [string, number | null]> = {
  2: ['Sofa', 43],
  4: ['Dining Table', 18],
  5: ['Coffee Table', 11],
  6: ['TV Cabinet', null],
  8: ['Bed', 6],
  10: ['Toilet', 46],
  1001: ['Sideboard', null],
  1002: ['Wardrobe', null],
  1003: ['Shoe Cabinet', 39],
  1004: ['Nightstand', 32],
  1005: ['Refrigerator', 37],
  1006: ['Pet House', 34],
  1007: ['Washing Machine', 48],
  1008: ['Plant', null],
  1009: ['Bookshelf', 7],
  1010: ['Kitchen Appliances', null],
  1011: ['Cupboard', null],
  1012: ['Desk', 17],
  1013: ['Air Conditioner', 0],
  1014: ['Litter Box', 30],
  1015: ['Pet Feeder', 35],
  1016: ['Mirror', 31],
  1018: ['Piano', null],
  1019: ['Fireplace', 24],
};

/** Matter relative position: the robot cleans around a landmark */
const AROUND = 2;

/**
 * Matter IDs for maps and areas: map n is its slot + 1, its rooms
 * n * 1000 + room ID, and its furniture n * 1000 + 500 + furniture ID
 */
export const mapIdOf = (slot: number): number => slot + 1;

const FURNITURE_BASE = 500;

const slotOf = (state: RobotState, mapId: string): number =>
  state.maps.find((map) => map.id === mapId)?.slot ?? 0;

export const areaIdOf = (state: RobotState, room: Room): number =>
  mapIdOf(slotOf(state, room.mapId)) * 1000 + Number(room.id);

export const furnitureAreaIdOf = (state: RobotState, item: Furniture): number =>
  mapIdOf(slotOf(state, item.mapId)) * 1000 + FURNITURE_BASE + Number(item.id);

/** The name the Ecovacs app shows for a room: its own, or Room, Room 1 ... */
export function roomName(room: Room): string {
  if (room.name.trim()) {
    return room.name.trim();
  }

  return room.id === '0' ? 'Room' : `Room ${room.id}`;
}

/** The room a piece of furniture stands in */
const roomOf = (state: RobotState, item: Furniture): Room | undefined =>
  roomAt(
    state.rooms.filter((room) => room.mapId === item.mapId),
    item.center,
  );

interface Area {
  areaId: number;
  mapId: number | null;
  areaInfo: {
    locationInfo: {
      locationName: string;
      floorNumber: null;
      areaType: number | null;
    };
    landmarkInfo: {
      landmarkTag: number;
      relativePositionTag: number;
    } | null;
  };
}

export function serviceArea(state: RobotState): {
  supportedMaps: { mapId: number; name: string }[];
  supportedAreas: Area[];
} {
  // With no map listed (one still being built), areas carry no map
  const withMaps = state.maps.length > 0;
  const onMap = (mapId: string): boolean =>
    !withMaps || state.maps.some((m) => m.id === mapId);
  const mapOf = (mapId: string): number | null =>
    withMaps ? mapIdOf(slotOf(state, mapId)) : null;

  const rooms = state.rooms.filter((room) => onMap(room.mapId));
  const furniture = state.furniture.filter(
    (item) => onMap(item.mapId) && FURNITURE[item.type],
  );

  return {
    supportedMaps: state.maps.map((map) => ({
      mapId: mapIdOf(map.slot),
      name: map.name.trim() || `Map ${mapIdOf(map.slot)}`,
    })),
    supportedAreas: [
      ...rooms.map((room) => ({
        areaId: areaIdOf(state, room),
        mapId: mapOf(room.mapId),
        areaInfo: {
          locationInfo: {
            locationName: roomName(room),
            floorNumber: null,
            areaType: AREA_TYPE[room.type] ?? null,
          },
          landmarkInfo: null,
        },
      })),
      // Furniture is an area of its own, cleaned around, as in the app
      ...furniture.map((item) => {
        const [name, landmarkTag] = FURNITURE[item.type];
        const room = roomOf(state, item);

        return {
          areaId: furnitureAreaIdOf(state, item),
          mapId: mapOf(item.mapId),
          areaInfo: {
            locationInfo: {
              locationName: room ? `${name}, ${roomName(room)}` : name,
              floorNumber: null,
              areaType: room ? (AREA_TYPE[room.type] ?? null) : null,
            },
            landmarkInfo:
              landmarkTag === null
                ? null
                : {
                    landmarkTag,
                    relativePositionTag: AROUND,
                  },
          },
        };
      }),
    ],
  };
}

// ── Progress ─────────────────────────────────────────────────────────────

/** Matter's progress statuses */
export const PROGRESS = { pending: 0, operating: 1, skipped: 2, completed: 3 };

const TASK_PROGRESS: Record<number, number> = {
  [TASK.queued]: PROGRESS.pending,
  [TASK.pending]: PROGRESS.pending,
  [TASK.goingTo]: PROGRESS.pending,
  [TASK.cleaning]: PROGRESS.operating,
  [TASK.paused]: PROGRESS.operating,
  [TASK.cleaned]: PROGRESS.completed,
};

/** How far from a furniture outline's middle a zone task may be and still be it */
const SAME_PLACE_MM = 300;

/** The Matter area a task in the clean queue cleans, if it is one */
export function areaOfTask(
  state: RobotState,
  task: CleanTask,
): number | undefined {
  if (task.roomId !== undefined) {
    const room = state.rooms.find(
      (r) => r.id === task.roomId && r.mapId === task.mapId,
    );

    return room && areaIdOf(state, room);
  }

  const { center } = task;
  const item =
    center &&
    state.furniture.find(
      (f) =>
        f.mapId === task.mapId &&
        Math.hypot(f.center[0] - center[0], f.center[1] - center[1]) <=
          SAME_PLACE_MM,
    );

  return item ? furnitureAreaIdOf(state, item) : undefined;
}

export interface AreaProgress {
  areaId: number;
  status: number;
  totalOperationalTime: number | null;
}

/** Each area of the clean queue and how far it is, in queue order */
export function queueProgress(state: RobotState): AreaProgress[] {
  const progress: AreaProgress[] = [];

  for (const task of state.queue) {
    const areaId = areaOfTask(state, task);

    if (areaId === undefined || progress.some((p) => p.areaId === areaId)) {
      continue;
    }

    const status = TASK_PROGRESS[task.status] ?? PROGRESS.skipped;
    const finished =
      status === PROGRESS.completed || status === PROGRESS.skipped;

    progress.push({
      areaId,
      status,
      // Matter gives the time taken only for areas that are done
      totalOperationalTime:
        finished && task.start && task.end && task.end >= task.start
          ? Math.round((task.end - task.start) / 1000)
          : null,
    });
  }

  return progress;
}

/** Seconds from 1970 to 2000, where Matter's epoch-s starts */
const MATTER_EPOCH_S = 946_684_800;

/**
 * When the clean should end, in s since 1970, or undefined when unknown.
 * Ecovacs says only how far a clean is, as a percentage, so the rest is
 * estimated from how long the part done took. Rounded to the minute, so it
 * does not change on every report
 */
function endOf(state: RobotState, nowMs: number): number | undefined {
  const starts = state.queue
    .map((task) => task.start)
    .filter((start): start is number => start !== undefined);
  const { progress } = state;

  if (
    state.activity !== 'cleaning' ||
    !starts.length ||
    progress === undefined ||
    progress < 5 ||
    progress >= 100
  ) {
    return undefined;
  }

  const elapsed = (nowMs - Math.min(...starts)) / 1000;
  const remaining = (elapsed * (100 - progress)) / progress;

  return Math.round((nowMs / 1000 + remaining) / 60) * 60;
}

/** When the clean should end, in Matter epoch-s, or null when unknown */
export function estimatedEndTime(
  state: RobotState,
  nowMs: number,
): number | null {
  const end = endOf(state, nowMs);

  return end === undefined ? null : end - MATTER_EPOCH_S;
}

/** Seconds until the clean should end, or null when unknown */
export function countdownTime(state: RobotState, nowMs: number): number | null {
  const end = endOf(state, nowMs);

  return end === undefined ? null : Math.max(0, Math.round(end - nowMs / 1000));
}

/** The rooms on the map in use */
export const currentRooms = (state: RobotState): Room[] =>
  state.rooms.filter((room) => !state.mapId || room.mapId === state.mapId);

/** The room the robot is in, going by the nearest room label */
export function roomAt(
  rooms: Room[],
  position: [number, number] | undefined,
): Room | undefined {
  if (!position) {
    return undefined;
  }

  let nearest: Room | undefined;
  let best = Infinity;

  for (const room of rooms) {
    if (room.center) {
      const distance = Math.hypot(
        room.center[0] - position[0],
        room.center[1] - position[1],
      );

      if (distance < best) {
        best = distance;
        nearest = room;
      }
    }
  }

  return nearest;
}

// ── Power source ─────────────────────────────────────────────────────────

const CHARGE_STATE = { charging: 1, full: 2, notCharging: 3 };
const CHARGE_LEVEL = { ok: 0, warning: 1, critical: 2 };

export function powerSource(state: RobotState): {
  batPercentRemaining: number | null;
  batChargeLevel: number;
  batChargeState: number;
} {
  const battery = state.battery;
  let batChargeState = CHARGE_STATE.notCharging;

  if (state.docked && battery !== undefined && battery >= 100) {
    batChargeState = CHARGE_STATE.full;
  } else if (state.charging) {
    batChargeState = CHARGE_STATE.charging;
  }

  let batChargeLevel = CHARGE_LEVEL.ok;

  if (battery !== undefined && battery <= 5) {
    batChargeLevel = CHARGE_LEVEL.critical;
  } else if (state.batteryLow || (battery !== undefined && battery <= 20)) {
    batChargeLevel = CHARGE_LEVEL.warning;
  }

  return {
    // Matter counts in half percents
    batPercentRemaining: battery === undefined ? null : battery * 2,
    batChargeLevel,
    batChargeState,
  };
}
