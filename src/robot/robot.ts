import { EventEmitter } from 'node:events';

import type { DeviceInfo, RobotReply } from '../ecovacs/cloud.js';
import type { Json } from '../ecovacs/http.js';
import type { Log } from '../log.js';
import { UNSUPPORTED } from '../ecovacs/cloud.js';
import { changes } from '../log.js';

import type { CleanTask, Furniture, Room, RobotState } from './state.js';
import {
  initialState,
  parseFurniture,
  parseRooms,
  reduce,
  TASK,
} from './state.js';

/** Sends a command to a robot - the cloud, renewing its session as needed */
export interface Commands {
  command(
    device: DeviceInfo,
    name: string,
    data?: unknown,
  ): Promise<RobotReply>;
}

/** Reads a robot leaves unanswered in a row before it counts as not knowing them */
const SILENCES_FOR_UNSUPPORTED = 3;

/** The robot answered a command with an error code */
export class RobotCommandError extends Error {
  constructor(
    command: string,
    public readonly code: number,
    reason = '',
  ) {
    super(`${command} failed: ${reason || 'error'} (code ${code})`);
    this.name = 'RobotCommandError';
  }
}

/** What was learnt about a robot, kept so the next start need not ask again */
export interface RobotProfile {
  workState: boolean;
  /** Commands the robot does not answer */
  unsupported: string[];
  /** Absent on profiles learnt when one slow reply marked a command unknown */
  version?: number;
}

const PROFILE_VERSION = 2;

/** Ecovacs suction levels, quietest first */
export const SUCTION = { quiet: 1000, standard: 0, max: 1, maxPlus: 2 };

/** What to clean, kept so a paused task can be started again */
type Task =
  { type: 'auto' } | { type: 'areas'; rooms: Room[]; furniture: Furniture[] };

/** The reads that make up the robot's state, apart from the one the dialect picks */
const READS: [string, Json?][] = [
  ['getBattery'],
  ['getChargeState'],
  ['getError'],
  ['getSpeed'],
  ['getWaterInfo'],
  ['getWorkMode'],
  ['getAutoEmpty'],
  ['getCachedMapInfo'],
  ['getPos', ['chargePos', 'deebotPos']],
  ['getCleanTaskQueue'],
  ['getWorkProgressReport'],
];

/** Read again while cleaning, as the robot does not push these */
const CLEANING_READS = ['getCleanTaskQueue', 'getWorkProgressReport', 'getPos'];

const REFRESH_DELAY_MS = 2_000;
const CLEANING_POLL_MS = 20_000;

/** Area types in a clean queue task */
const AREA = { room: 0, furniture: 2 };

/** Queue tasks still to finish */
const UNFINISHED = new Set([
  TASK.queued,
  TASK.pending,
  TASK.cleaning,
  TASK.paused,
  TASK.goingTo,
]);

export const isUnfinished = (task: CleanTask): boolean =>
  UNFINISHED.has(task.status);

/**
 * One robot: its state, kept current from pushes and reads, and the commands
 * it takes. Differences between models are handled here, so callers see one
 * kind of robot:
 *
 * - the state dialect (WorkState or CleanInfo_V2) is picked once, by asking
 * - commands a robot does not know are remembered and not sent again
 * - room lists come from getMapSet_V2, or getMapSet on older robots
 * - rooms are cleaned with freeClean on newer robots, spotArea on older ones;
 *   furniture only on the newer ones
 * - newer robots keep a clean queue, which says how far each room is and lets
 *   one be dropped mid-clean; older ones have none
 * - an older robot that reports idle after a pause is still shown paused, and
 *   a resume it refuses starts the paused task again
 *
 * Events: 'state' (RobotState)
 */
export class Robot extends EventEmitter<{ state: [RobotState] }> {
  public state: RobotState = initialState(false);
  private readonly unsupported = new Set<string>();
  private lastTask: Task = { type: 'auto' };
  private pausedByUs = false;
  /** Whether the robot has answered anything yet - until then, silence proves nothing */
  private answered = false;

  /** Reads unanswered in a row, by command: one slow reply proves nothing */
  private readonly silences = new Map<string, number>();
  private dialectKnown = false;
  private roomsKey = '';
  private refreshTimer?: NodeJS.Timeout;
  private cleaningPoll?: NodeJS.Timeout;
  private refreshing?: Promise<void>;
  private markReady!: () => void;
  /** Settles once the robot's whole state has been read the first time */
  public readonly ready = new Promise<void>((resolve) => {
    this.markReady = resolve;
  });

  constructor(
    public readonly device: DeviceInfo,
    private readonly cloud: Commands,
    /** Logs with the robot's name, for the accessories built on it */
    public readonly log: Log,
    profile?: RobotProfile,
  ) {
    super();

    if (profile) {
      this.dialectKnown = true;
      this.state = initialState(profile.workState);
      // An older profile may hold commands that only once answered late, so
      // ask again; only the dialect it learnt is sure
      profile.unsupported
        .filter(
          (command) =>
            profile.version === PROFILE_VERSION || command === 'getWorkState',
        )
        .forEach((command) => this.unsupported.add(command));
    }
  }

  /** What was learnt about the robot; undefined until it has answered */
  get profile(): RobotProfile | undefined {
    return this.dialectKnown
      ? {
          workState: this.state.workState,
          unsupported: [...this.unsupported],
          version: PROFILE_VERSION,
        }
      : undefined;
  }

  get name(): string {
    return this.device.name;
  }

  /** Whether the robot takes this command, as far as is known */
  supports(command: string): boolean {
    return !this.unsupported.has(command);
  }

  /**
   * Read the robot's whole state, working out its dialect on the first
   * answer. Calls while one is under way share it
   */
  refresh(): Promise<void> {
    this.refreshing ??= this.readAll().finally(() => {
      this.refreshing = undefined;
    });

    return this.refreshing;
  }

  private async readAll(): Promise<void> {
    if (!this.dialectKnown) {
      await this.probeDialect();
    }

    const dialect = this.state.workState ? 'getWorkState' : 'getCleanInfo_V2';
    const results = await Promise.all(
      [[dialect] as [string, Json?], ...READS]
        .filter(([command]) => this.supports(command))
        .map(([command, data]) => this.read(command, data)),
    );
    const online = results.some((result) => result !== undefined);

    if (online !== this.state.online) {
      this.state = { ...this.state, online };
      this.log.warn(online ? 'Back online' : 'Not answering - offline?');
      this.pollWhileCleaning();
      this.emit('state', this.state);
    }

    // Forced, as a robot does not push a room renamed in the app
    await this.loadRooms(true);

    if (this.dialectKnown) {
      this.markReady();
    }
  }

  /**
   * Newer robots answer getWorkState; older ones never do. Asked alongside
   * getBattery, which every robot answers, so an offline robot is not taken
   * for an older one
   */
  private async probeDialect(): Promise<void> {
    const [workState, battery] = await Promise.all([
      this.read('getWorkState'),
      this.read('getBattery'),
    ]);

    if (workState === undefined && battery === undefined) {
      return;
    }

    this.dialectKnown = true;
    this.state = { ...this.state, workState: workState !== undefined };

    if (workState === undefined) {
      this.unsupported.add('getWorkState');
    }
  }

  /** A message the robot pushed over MQTT */
  onPush(event: string, data: Json): void {
    this.apply(event, data);

    if (/^on(CachedMapInfo|MapSet|MapState)/.test(event)) {
      void this.loadRooms(event !== 'onCachedMapInfo');
    }
  }

  // ── Commands ─────────────────────────────────────────────────────────────

  /** Clean the whole home, or only these rooms and furniture */
  async clean(rooms: Room[] = [], furniture: Furniture[] = []): Promise<void> {
    this.lastTask =
      rooms.length || furniture.length
        ? { type: 'areas', rooms, furniture }
        : { type: 'auto' };
    await this.startTask(this.lastTask);
  }

  /**
   * Drop a task from the clean under way, as the app's Skip does. Skipping
   * the last one ends the clean. False when the robot keeps no queue, so it
   * cannot skip
   */
  async skip(task: CleanTask): Promise<boolean> {
    if (!this.supports('cleanTaskAction')) {
      return false;
    }

    const left = this.state.queue.filter(isUnfinished);

    if (left.length === 1 && left[0].id === task.id) {
      await this.endClean();

      return true;
    }

    return this.dropFromClean(task);
  }

  /** Drop a task from the clean queue, even the last one */
  async dropFromClean(task: CleanTask): Promise<boolean> {
    return this.changeQueue({ operation_type: 'delete', task_id: task.id });
  }

  /**
   * Add rooms and furniture to the end of the clean under way, as the app
   * adds a zone. False when the robot keeps no queue
   */
  async addToClean(rooms: Room[], furniture: Furniture[]): Promise<boolean> {
    const last = this.state.queue[this.state.queue.length - 1];

    if (!last || !this.supports('cleanTaskAction')) {
      return false;
    }

    const area = (
      mapId: string,
      areaType: number,
      id: string,
      contour: [number, number][] = [],
    ) => ({
      task_area: {
        map_id: Number(mapId),
        area_type: areaType,
        id: Number(id),
        contour: contour.map(([x, y]) => ({ x, y, z: 0 })),
        area_name: '',
        fur_type: 255,
        fur_room_id: 255,
      },
      // 255: the clean's own settings
      parameter: {
        clean_para: {
          mode: 255,
          water_volume: 255,
          suction: 255,
          efficiency: 255,
          cycle: 255,
        },
        station_para: {
          need_dry: 0,
          need_washMop: 0,
          need_dustCollect: 0,
          dry_time: 255,
          mop_mode: 0,
          is_deepWash: 0,
        },
      },
      task_id: Math.floor(Math.random() * 65536),
      task_status: {
        failure_reason: 255,
        source: 0,
        status: TASK.queued,
        start_time: '',
        end_time: '',
        inser_time: '',
      },
      ...last.kind,
      order: 0,
    });
    const content = [
      ...rooms.map((room) => area(room.mapId, AREA.room, room.id)),
      ...furniture.map((item) =>
        area(item.mapId, AREA.furniture, item.id, item.outline),
      ),
    ];

    return this.changeQueue({
      operation_type: 'insert',
      task_id: last.id,
      // After that task
      insert_position: 1,
      content,
    });
  }

  /**
   * End the clean and send the robot home, as the app's End button does: a
   * robot already on its way home only needs the clean ended
   */
  async endClean(): Promise<void> {
    this.pausedByUs = false;

    if (this.state.workState) {
      const act =
        this.state.activity === 'returning' ? 'stop' : 'stop_and_return';

      await this.send('clean_V2', { act });

      return;
    }

    await this.send('clean_V2', { act: 'stop' });
    await this.send('charge', { act: 'go' });
  }

  /** Change the clean queue; false when the robot keeps none */
  private async changeQueue(
    operation: Record<string, unknown>,
  ): Promise<boolean> {
    try {
      await this.send('cleanTaskAction', {
        params: [{ intent: 'update', agent: [operation] }],
      });
    } catch (err) {
      if (err instanceof RobotCommandError && err.code === UNSUPPORTED) {
        this.unsupported.add('cleanTaskAction');

        return false;
      }

      throw err;
    }

    void this.read('getCleanTaskQueue');

    return true;
  }

  async pause(): Promise<void> {
    await this.send('clean_V2', { act: 'pause' });
    this.pausedByUs = true;
  }

  async resume(): Promise<void> {
    this.pausedByUs = false;

    try {
      await this.send('clean_V2', { act: 'resume' });
    } catch (err) {
      // Only a robot that answered no, having dropped its paused task, starts
      // it again; after a timeout it may well have resumed
      if (!(err instanceof RobotCommandError)) {
        throw err;
      }

      this.log.debug(`Resume refused (${err}), starting the task again`);
      await this.startTask(this.lastTask);
    }
  }

  async stop(): Promise<void> {
    this.pausedByUs = false;
    await this.send('clean_V2', { act: 'stop' });
  }

  /**
   * Send the robot home. During a clean this ends it: `charge` alone only
   * parks the robot at the station with the clean left open
   */
  async goHome(): Promise<void> {
    if (this.state.inClean) {
      return this.endClean();
    }

    this.pausedByUs = false;
    await this.send('charge', { act: 'go' });
  }

  async setSuction(speed: number): Promise<void> {
    await this.send('setSpeed', { speed });
    this.apply('Speed', { speed });
  }

  async setWorkMode(mode: number): Promise<void> {
    await this.send('setWorkMode', { mode });
    this.apply('WorkMode', { mode });
  }

  /** Set the water as a level 1-4, or as the app's 1-50 flow */
  async setWater(
    water: { amount: number } | { customAmount: number },
  ): Promise<void> {
    await this.send('setWaterInfo', water);
    this.apply('WaterInfo', {
      ...water,
      enable: this.state.mopAttached ? 1 : 0,
    });
  }

  /** Play the robot's 'I am here' sound */
  async locate(): Promise<void> {
    await this.send('playSound', { sid: 30 });
  }

  /** Have the station empty the dust bin now */
  async emptyDustBin(): Promise<void> {
    await this.send('setAutoEmpty', { act: 'start' });
  }

  // ── Internals ────────────────────────────────────────────────────────────

  private async startTask(task: Task): Promise<void> {
    this.pausedByUs = false;

    if (task.type === 'auto') {
      await this.send('clean_V2', { act: 'start', content: { type: 'auto' } });

      return;
    }

    const ids = task.rooms.map((room) => room.id);
    // freeClean takes "1,<room>;" for rooms and "2,<furniture>;" for furniture
    const content = this.state.workState
      ? {
          type: 'freeClean',
          value: [
            ...ids.map((id) => `1,${id};`),
            ...task.furniture.map((item) => `2,${item.id};`),
          ].join(''),
        }
      : { type: 'spotArea', value: ids.join(','), count: 1 };

    await this.send('clean_V2', { act: 'start', content });
  }

  /** Send a command; throws if the robot answers with an error */
  private async send(command: string, data: Json): Promise<Json> {
    const reply = await this.cloud.command(this.device, command, data);

    if (reply.code !== 0) {
      throw new RobotCommandError(command, reply.code, reply.msg);
    }

    this.refreshSoon();

    return reply.data;
  }

  /**
   * Ask the robot something and fold the answer into the state. Gives
   * undefined when there is no answer - a robot that does not know the
   * command says so, or (older models) never answers at all
   */
  private async read(command: string, data: Json = {}): Promise<Json> {
    try {
      const reply = await this.cloud.command(this.device, command, data);

      this.answered = true;
      this.silences.delete(command);

      if (reply.code === UNSUPPORTED) {
        this.unsupported.add(command);

        return undefined;
      }

      if (reply.code !== 0) {
        return undefined;
      }

      this.apply(command, reply.data);

      return reply.data ?? {};
    } catch (err) {
      if (err instanceof Error && err.name === 'TimeoutError') {
        // Older robots stay silent on commands they do not know. One that is
        // simply offline is caught by refresh() getting no answers at all,
        // and one slow to answer by asking again
        const silences = (this.silences.get(command) ?? 0) + 1;

        this.silences.set(command, silences);

        if (
          silences >= SILENCES_FOR_UNSUPPORTED &&
          this.answered &&
          this.state.online &&
          command !== 'getWorkState'
        ) {
          this.unsupported.add(command);
        }
      } else {
        this.log.debug(`${command}: ${err}`);
      }

      return undefined;
    }
  }

  private apply(command: string, data: Json): void {
    // A push means the robot is there, even before any read is answered
    this.answered = true;
    const next = reduce(this.state, command, data);

    if (next === this.state) {
      return;
    }

    // Older robots report idle once paused; it is still a paused task
    if (this.pausedByUs) {
      if (next.activity === 'idle' && !next.docked) {
        next.activity = 'paused';
      } else if (next.activity !== 'paused') {
        this.pausedByUs = false;
      }
    }

    const changed = changes(this.state, next);

    if (changed) {
      this.log.debug(`${command}: ${changed}`);
    }

    this.state = next;
    this.pollWhileCleaning();
    this.emit('state', next);
  }

  /** Keep the queue and progress current while a clean goes on */
  private pollWhileCleaning(): void {
    const { activity, online } = this.state;
    const cleaning = activity === 'cleaning' || activity === 'paused';

    if (!cleaning || !online) {
      clearInterval(this.cleaningPoll);
      this.cleaningPoll = undefined;

      return;
    }

    this.cleaningPoll ??= setInterval(() => {
      for (const command of CLEANING_READS) {
        if (this.supports(command)) {
          void this.read(
            command,
            command === 'getPos' ? ['chargePos', 'deebotPos'] : {},
          );
        }
      }
    }, CLEANING_POLL_MS);
  }

  /** Read the rooms of every map, when the maps have changed or `force` */
  private async loadRooms(force = false): Promise<void> {
    const { maps, mapId } = this.state;
    const mapIds = maps.length ? maps.map((map) => map.id) : [mapId];
    const ids = mapIds.filter((id): id is string => Boolean(id));
    const key = ids.join(',');

    if (!ids.length || (key === this.roomsKey && !force)) {
      return;
    }

    const rooms: Room[] = [];
    const furniture: Furniture[] = [];

    for (const id of ids) {
      const mapRooms = await this.readRooms(id);
      const mapFurniture = await this.readFurniture(id);

      // Keep what Home shows rather than drop rooms over one lost reply
      if (!mapRooms || !mapFurniture) {
        return;
      }

      rooms.push(...mapRooms);
      furniture.push(...mapFurniture);
    }

    this.roomsKey = key;

    if (
      JSON.stringify([rooms, furniture]) ===
      JSON.stringify([this.state.rooms, this.state.furniture])
    ) {
      return;
    }

    this.state = { ...this.state, rooms, furniture };
    this.emit('state', this.state);
  }

  /** A map's rooms; undefined when the robot did not answer */
  private async readRooms(mapId: string): Promise<Room[] | undefined> {
    for (const command of ['getMapSet_V2', 'getMapSet']) {
      if (!this.supports(command)) {
        continue;
      }

      const data = await this.read(command, { mid: mapId, type: 'ar' });

      if (data !== undefined) {
        try {
          return parseRooms(mapId, data);
        } catch (err) {
          this.log.warn(`Could not read the rooms: ${err}`);

          return [];
        }
      }

      // Still supported after asking: the robot did not answer
      if (this.supports(command)) {
        return undefined;
      }
    }

    return [];
  }

  /** A map's furniture; undefined when the robot did not answer */
  private async readFurniture(mapId: string): Promise<Furniture[] | undefined> {
    if (!this.supports('getFurnitureInfo_V2')) {
      return [];
    }

    const data = await this.read('getFurnitureInfo_V2', { mid: mapId });

    if (data === undefined) {
      return this.supports('getFurnitureInfo_V2') ? undefined : [];
    }

    try {
      return parseFurniture(mapId, data);
    } catch (err) {
      this.log.warn(`Could not read the furniture: ${err}`);

      return [];
    }
  }

  /** Read the state again shortly, for robots that do not push every change */
  private refreshSoon(): void {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      const dialect = this.state.workState ? 'getWorkState' : 'getCleanInfo_V2';

      for (const command of [
        dialect,
        'getChargeState',
        'getSpeed',
        'getWorkMode',
        'getWaterInfo',
      ]) {
        if (this.supports(command)) {
          void this.read(command);
        }
      }
    }, REFRESH_DELAY_MS);
  }

  dispose(): void {
    clearTimeout(this.refreshTimer);
    clearInterval(this.cleaningPoll);
    this.removeAllListeners();
  }
}
