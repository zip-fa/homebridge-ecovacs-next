import { Buffer } from 'node:buffer';
import zlib from 'node:zlib';

import type { Json } from '../ecovacs/http.js';

/**
 * What a robot is doing, built up from its replies and pushes. Ecovacs robots
 * speak one of two dialects:
 *
 * - newer ones (X1, X2, T20, X12 ...) report WorkState: the robot's state and
 *   the station's (washing, drying) in one message, with `paused` as a flag.
 *   Their CleanInfo_V2 always says idle, so it is ignored for them.
 * - older ones (T8, T9, N8 ...) report CleanInfo_V2: idle / clean /
 *   goCharging, with the motion state saying whether it is paused.
 */

export type Activity = 'idle' | 'cleaning' | 'paused' | 'returning';
export type StationActivity = 'idle' | 'emptying' | 'washing' | 'drying';

export interface MapInfo {
  /** The Ecovacs map ID */
  id: string;
  name: string;
  /** The map slot, 0-3. Stays the same while the map exists */
  slot: number;
}

export interface Room {
  /** The Ecovacs room ID within its map */
  id: string;
  mapId: string;
  /** The name given in the app; empty when unnamed */
  name: string;
  /** The room type from the app, 0 when not set */
  type: number;
  /** Where the app puts the room's label - roughly its middle */
  center?: [number, number];
}

/** A piece of furniture marked on a map, which the robot can clean around */
export interface Furniture {
  /** The Ecovacs furniture ID within its map */
  id: string;
  mapId: string;
  /** The Ecovacs furniture type: 2 sofa, 4 dining table, 8 bed ... */
  type: number;
  /** Its outline, as the robot takes it in a clean queue */
  outline: [number, number][];
  /** The middle of its outline */
  center: [number, number];
}

/** Where a task in the clean queue stands, as Ecovacs numbers it */
export const TASK = {
  queued: 0,
  pending: 1,
  cleaning: 2,
  cleaned: 3,
  paused: 4,
  cancelled: 5,
  failed: 6,
  skippedWhileCleaning: 7,
  skipped: 8,
  notCleaned: 9,
  goingTo: 10,
};

/** One room or zone in the clean under way */
export interface CleanTask {
  /** The task ID, which cleanTaskAction takes */
  id: number;
  mapId: string;
  /** The room, for a room task */
  roomId?: string;
  /** The middle of the zone, for a zone or furniture task */
  center?: [number, number];
  status: number;
  /**
   * The task's kind as the robot set it. An inserted task must carry the
   * same, or the robot acks the insert but drops it
   */
  kind: { type: number; sub_type_deebot: number; sub_type_omni: number };
  /** When the robot began and finished it, in ms since 1970 */
  start?: number;
  end?: number;
}

export interface RobotState {
  online: boolean;
  /** Whether the robot reports WorkState, as newer models do */
  workState: boolean;
  battery?: number;
  batteryLow: boolean;
  charging: boolean;
  /** On the charging dock, charging or not */
  docked: boolean;
  activity: Activity;
  /**
   * A clean is open, even while the robot is away at the station mid-clean
   * (to wash its mop or recharge); it then waits there to carry on
   */
  inClean: boolean;
  /** The kind of clean under way: auto, freeClean, spotArea ... */
  cleanType?: string;
  station: StationActivity;
  /** Active error codes, without the 'no error' ones */
  errors: number[];
  /** Ecovacs suction level: 1000 quiet, 0 standard, 1 max, 2 max+ */
  suction?: number;
  /** 0 vacuum and mop, 1 vacuum, 2 mop, 3 vacuum then mop */
  workMode?: number;
  /** Water level 1-4, on robots that set it that way */
  water?: number;
  /** Water flow 1-50, on robots that set it finely (X12, X1 ...) */
  customWater?: number;
  mopAttached: boolean;
  mapId?: string;
  maps: MapInfo[];
  rooms: Room[];
  furniture: Furniture[];
  position?: [number, number];
  /** The rooms and zones of the clean under way, in order; empty when idle */
  queue: CleanTask[];
  /** How far the clean under way is, 0-100, on robots that say */
  progress?: number;
}

export const initialState = (workState: boolean): RobotState => ({
  online: true,
  workState,
  batteryLow: false,
  charging: false,
  docked: false,
  activity: 'idle',
  inClean: false,
  station: 'idle',
  errors: [],
  mopAttached: false,
  maps: [],
  rooms: [],
  furniture: [],
  queue: [],
});

/** The event a reply or push is about: getBattery, onBattery and reportBattery are all 'Battery' */
export function eventName(command: string): string {
  return command.replace(/^(get|on|report)/, '').replace(/_V\d$/, '');
}

const NO_ERROR = new Set([0, 100]);

const STATION: Record<string, StationActivity> = {
  washing: 'washing',
  spinDrying: 'drying',
  drying: 'drying',
  airDrying: 'drying',
};

type Reducer = (state: RobotState, data: Json) => Partial<RobotState>;

const REDUCERS: Record<string, Reducer> = {
  Battery: (_, data) => ({
    battery: Number(data.value),
    batteryLow: Boolean(data.isLow),
  }),

  ChargeState: (_, data) => ({
    charging: data.isCharging === 1,
    docked: data.isCharging === 1 || data.mode === 'slot',
  }),

  WorkState: (state, data) => {
    const robot = data.robotState ?? {};
    const station = data.stationState?.state;
    let activity: Activity = 'idle';

    if (robot.state === 'goCharging' || station === 'goCharging') {
      activity = 'returning';
    } else if (robot.state === 'cleaning') {
      activity = data.paused ? 'paused' : 'cleaning';
    }

    return {
      activity,
      inClean: robot.state === 'cleaning',
      cleanType: robot.cleanState?.type ?? state.cleanType,
      station:
        STATION[station] ??
        (state.station === 'emptying' ? 'emptying' : 'idle'),
    };
  },

  CleanInfo: (state, data) => {
    if (state.workState) {
      return {};
    }

    const clean = data.cleanState ?? {};
    let activity: Activity = 'idle';

    if (data.state === 'goCharging') {
      activity = 'returning';
    } else if (data.state === 'clean') {
      activity = clean.motionState === 'pause' ? 'paused' : 'cleaning';
    }

    return {
      activity,
      inClean: activity === 'cleaning' || activity === 'paused',
      cleanType: clean.content?.type ?? clean.type,
    };
  },

  Error: (_, data) => ({
    errors: (Array.isArray(data.code) ? data.code : [data.code])
      .map(Number)
      .filter((code: number) => !NO_ERROR.has(code)),
  }),

  Speed: (_, data) => ({ suction: Number(data.speed) }),

  WorkMode: (_, data) => ({ workMode: Number(data.mode) }),

  WaterInfo: (_, data) => ({
    mopAttached: data.enable === 1,
    ...(data.amount !== undefined && { water: Number(data.amount) }),
    ...(data.customAmount !== undefined && {
      customWater: Number(data.customAmount),
    }),
  }),

  AutoEmpty: (state, data) => {
    if (data.status === 1) {
      return { station: 'emptying' };
    }

    return state.station === 'emptying' ? { station: 'idle' } : {};
  },

  CachedMapInfo: (state, data) => {
    const built = (data.info ?? []).filter(
      (map: Json) => map.built === 1 && map.mid !== '0',
    );
    const using = built.find((map: Json) => map.using === 1);

    return {
      maps: built
        .map((map: Json) => ({
          id: String(map.mid),
          name: String(map.name ?? ''),
          slot: Number(map.index),
        }))
        .sort((a: MapInfo, b: MapInfo) => a.slot - b.slot),
      mapId: using ? String(using.mid) : state.mapId,
    };
  },

  CleanTaskQueue: (_, data) => ({ queue: parseQueue(data) }),

  WorkProgressReport: (_, data) =>
    data.clean === undefined
      ? {}
      : { progress: Math.max(0, Math.min(100, Number(data.clean))) },

  Pos: (state, data) => {
    const robot = data.deebotPos;

    return {
      ...(robot &&
        !robot.invalid && { position: [Number(robot.x), Number(robot.y)] }),
      mapId: state.mapId ?? (data.mid ? String(data.mid) : undefined),
    };
  },
};

/** The state after a reply or push. Unknown events leave it as it was */
export function reduce(
  state: RobotState,
  command: string,
  data: Json,
): RobotState {
  const reducer = REDUCERS[eventName(command)];

  if (!reducer || data === undefined || data === null) {
    return state;
  }

  return { ...state, ...reducer(state, data), online: true };
}

/** Base64 zstd JSON, as newer robots pack lists */
const unpack = (packed: string): Json =>
  JSON.parse(
    zlib.zstdDecompressSync(Buffer.from(packed, 'base64')).toString('utf8'),
  );

/** A time in a queue task: ms since 1970 as a string, '0' or '' when unset */
const time = (value: Json): number | undefined => Number(value) || undefined;

/** The middle of an outline */
function middle(points: [number, number][]): [number, number] | undefined {
  if (!points.length) {
    return undefined;
  }

  const sum = points.reduce(([x, y], [px, py]) => [x + px, y + py], [0, 0]);

  return [
    Math.round(sum[0] / points.length),
    Math.round(sum[1] / points.length),
  ];
}

/**
 * The clean queue in a getCleanTaskQueue reply or push: base64 zstd JSON, a
 * list of queues each holding its tasks. A room task has area type 0 or 1
 * and the room's ID; a zone or furniture task has an outline instead
 */
export function parseQueue(data: Json): CleanTask[] {
  if (!data?.info || Number(data.infoSize) <= 2) {
    return [];
  }

  const queues: Json[] = unpack(data.info);
  const queue =
    queues.find((q) => q.queue_state === 1) ?? queues[queues.length - 1];

  return [...(queue?.content ?? [])]
    .sort((a: Json, b: Json) => a.order - b.order)
    .map((task: Json): CleanTask => {
      const area = task.task_area ?? {};
      const isRoom = area.area_type === 0 || area.area_type === 1;
      const points = (area.contour ?? []).map((p: Json): [number, number] => [
        Number(p.x),
        Number(p.y),
      ]);

      return {
        id: Number(task.task_id),
        mapId: String(area.map_id ?? ''),
        ...(isRoom ? { roomId: String(area.id) } : { center: middle(points) }),
        status: Number(task.task_status?.status ?? TASK.queued),
        kind: {
          type: Number(task.type ?? 1),
          sub_type_deebot: Number(task.sub_type_deebot ?? 255),
          sub_type_omni: Number(task.sub_type_omni ?? 255),
        },
        start: time(task.task_status?.start_time),
        end: time(task.task_status?.end_time),
      };
    });
}

/** Ecovacs furniture type for a carpet, which the app does not list as furniture */
const CARPET = 20;

/**
 * The furniture in a getFurnitureInfo_V2 reply. Each outline is
 * "x,y;x,y;...;n", the last part not being a point
 */
export function parseFurniture(mapId: string, data: Json): Furniture[] {
  return (data?.info ?? [])
    .filter((item: Json) => Number(item.type) !== CARPET)
    .flatMap((item: Json): Furniture[] => {
      const points = String(item.content ?? '')
        .split(';')
        .map((pair) => pair.split(',').map(Number))
        .filter((xy): xy is [number, number] => xy.length === 2)
        .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
      const center = middle(points);

      return center
        ? [
            {
              id: String(item.fid),
              mapId,
              type: Number(item.type),
              outline: points,
              center,
            },
          ]
        : [];
    });
}

/**
 * The rooms in a getMapSet / getMapSet_V2 reply. V2 packs them as base64
 * zstd JSON, one array per room: [id, name, ?, neighbours, ?, x, y, ...].
 * V1 lists them as objects.
 */
export function parseRooms(mapId: string, data: Json): Room[] {
  let subsets = data?.subsets ?? [];

  if (typeof subsets === 'string') {
    if (!subsets) {
      return [];
    }

    subsets = unpack(subsets);
  }

  if (!Array.isArray(subsets)) {
    return [];
  }

  return subsets.map((subset: Json) => {
    if (Array.isArray(subset)) {
      const [id, name, , , , x, y] = subset;
      const center: [number, number] | undefined =
        x !== undefined && y !== undefined ? [Number(x), Number(y)] : undefined;

      return { id: String(id), mapId, name: name ?? '', type: 0, center };
    }

    return {
      id: String(subset.mssid),
      mapId,
      name: subset.name ?? '',
      type: Number(subset.subtype ?? 0) || 0,
    };
  });
}
