import { EventEmitter } from 'node:events';

import type { DeviceInfo, RobotReply } from '../ecovacs/cloud.js';
import type { Json } from '../ecovacs/http.js';
import { UNSUPPORTED } from '../ecovacs/cloud.js';

import type { Room, RobotState } from './state.js';
import { initialState, parseRooms, reduce } from './state.js';

/** Sends a command to a robot - the cloud, renewing its session as needed */
export interface Commands {
  command(
    device: DeviceInfo,
    name: string,
    data?: unknown,
  ): Promise<RobotReply>;
}

export interface Log {
  info(message: string): void;
  warn(message: string): void;
  debug(message: string): void;
}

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

/** Ecovacs suction levels, quietest first */
export const SUCTION = { quiet: 1000, standard: 0, max: 1, maxPlus: 2 };

/** What to clean, kept so a paused task can be started again */
type Task = { type: 'auto' } | { type: 'rooms'; rooms: Room[] };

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
];

const REFRESH_DELAY_MS = 2_000;

/**
 * One robot: its state, kept current from pushes and reads, and the commands
 * it takes. Differences between models are handled here, so callers see one
 * kind of robot:
 *
 * - the state dialect (WorkState or CleanInfo_V2) is picked once, by asking
 * - commands a robot does not know are remembered and not sent again
 * - room lists come from getMapSet_V2, or getMapSet on older robots
 * - rooms are cleaned with freeClean on newer robots, spotArea on older ones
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
  private dialectKnown = false;
  private roomsKey = '';
  private refreshTimer?: NodeJS.Timeout;

  constructor(
    public readonly device: DeviceInfo,
    private readonly cloud: Commands,
    private readonly log: Log,
  ) {
    super();
  }

  get name(): string {
    return this.device.name;
  }

  /** Whether the robot takes this command, as far as is known */
  supports(command: string): boolean {
    return !this.unsupported.has(command);
  }

  /** Read the robot's whole state, working out its dialect on the first answer */
  async refresh(): Promise<void> {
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
      this.emit('state', this.state);
    }

    await this.loadRooms();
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

  async clean(rooms: Room[] = []): Promise<void> {
    this.lastTask = rooms.length ? { type: 'rooms', rooms } : { type: 'auto' };
    await this.startTask(this.lastTask);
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
      // A robot that dropped its paused task starts it again from scratch
      this.log.debug(`Resume refused (${err}), starting the task again`);
      await this.startTask(this.lastTask);
    }
  }

  async stop(): Promise<void> {
    this.pausedByUs = false;
    await this.send('clean_V2', { act: 'stop' });
  }

  async goHome(): Promise<void> {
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

  async setWater(amount: number): Promise<void> {
    await this.send('setWaterInfo', { amount });
    this.apply('WaterInfo', { amount, enable: this.state.mopAttached ? 1 : 0 });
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
    const content = this.state.workState
      ? { type: 'freeClean', value: ids.map((id) => `1,${id};`).join('') }
      : { type: 'spotArea', value: ids.join(','), count: 1 };

    await this.send('clean_V2', { act: 'start', content });
  }

  /** Send a command; throws if the robot answers with an error */
  private async send(command: string, data: Json): Promise<Json> {
    this.log.debug(`${command} ${JSON.stringify(data)}`);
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
        // simply offline is caught by refresh() getting no answers at all
        if (this.answered && this.state.online && command !== 'getWorkState') {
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

    this.state = next;
    this.emit('state', next);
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

    this.roomsKey = key;
    const rooms: Room[] = [];

    for (const id of ids) {
      rooms.push(...(await this.readRooms(id)));
    }

    this.state = { ...this.state, rooms };
    this.emit('state', this.state);
  }

  private async readRooms(mapId: string): Promise<Room[]> {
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
    }

    return [];
  }

  /** Read the state again shortly, for robots that do not push every change */
  private refreshSoon(): void {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      const dialect = this.state.workState ? 'getWorkState' : 'getCleanInfo_V2';

      for (const command of [dialect, 'getChargeState', 'getSpeed']) {
        if (this.supports(command)) {
          void this.read(command);
        }
      }
    }, REFRESH_DELAY_MS);
  }

  dispose(): void {
    clearTimeout(this.refreshTimer);
    this.removeAllListeners();
  }
}
