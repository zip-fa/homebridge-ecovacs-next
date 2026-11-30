import type { API, MatterAccessory } from 'homebridge';

import type { Log } from '../log.js';
import type { Robot } from '../robot/robot.js';
import type { Furniture, Room, RobotState } from '../robot/state.js';
import { robotUuid } from '../account/account.js';
import { brief } from '../log.js';
import { isUnfinished } from '../robot/robot.js';

import { answersCommands, answerWithin } from './answer.js';
import type { ModeChangeAnswer } from './matter-model.js';
import {
  AREA_STATUS,
  areaIdOf,
  areaOfTask,
  cleanModeRefusal,
  cleanModes,
  countdownTime,
  currentCleanMode,
  currentRooms,
  estimatedEndTime,
  fits,
  furnitureAreaIdOf,
  operationalError,
  operationalState,
  operationalStates,
  powerSource,
  PROGRESS,
  queueProgress,
  resumeRefusal,
  RUN_MODE,
  roomAt,
  runMode,
  runModeRefusal,
  runModes,
  serviceArea,
  workModeKind,
  workModesOf,
} from './matter-model.js';

type Clusters = Record<string, Record<string, unknown>>;
type Handler = (...args: unknown[]) => unknown;

/**
 * A robot as a Matter Robotic Vacuum Cleaner (Matter 1.4, 12.1):
 *
 * - rvcRunMode: Idle, Cleaning, and Mapping (a clean of the whole home, which
 *   is how Ecovacs robots build a map)
 * - rvcCleanMode: the type of clean (vacuum, vacuum and mop, mop, vacuum
 *   then mop: the robot's work mode, or on robots without one whether the
 *   mop pad is on), alone or at a level: suction, or water when mopping
 *   only or on robots that mop by their pad. The current mode is the
 *   robot's own, so a type changed in the app shows. Changeable mid-clean,
 *   as in the app
 * - rvcOperationalState: pause, resume, go home; station work (emptying, mop
 *   washing; drying shows as docked or charging, so Home still offers Start)
 *   and charging, and every fault the robot reports
 *   (matter.js raises the OperationalError event for it). While cleaning,
 *   the countdown to the estimated end
 * - serviceArea: the rooms of each saved map, and its furniture as areas of
 *   their own with a landmark (Dining Table, Sofa ...), cleaned around as in
 *   the app. Each map is one floor, named as in the app. While cleaning: the
 *   current area, the progress and time taken per area, and an estimated end
 *   time. On robots with a clean queue (X1, X2, X12, T20 ...) these come from
 *   the queue, and skipping an area drops it from the queue as the app does.
 *   On older robots (T8, T9 ...) progress follows the robot's position, and
 *   skipping starts the clean again with the areas still to do. Picking
 *   other areas mid-clean changes the clean under way the same way: queue
 *   robots get tasks added and dropped, older ones start again
 *
 * Every command is answered within a few seconds even when the cloud is
 * slow, so Home does not time out; a late failure is logged. A command the
 * robot can not take now is refused with Matter's reason (dust bin full,
 * stuck, not cleaning ...) on Homebridge 2.5.1 and later, which pass it on
 * - powerSource: the battery and its charging
 * - identify: the robot says where it is
 */
export class MatterRobot {
  public readonly uuid: string;
  private registered = false;
  /** What was last sent per cluster, so only changes go out */
  private readonly sent = new Map<string, string>();
  private selectedAreas: number[] = [];
  /** Areas finished or skipped in this clean, on robots without a queue */
  private readonly done = new Set<number>();
  private readonly skipped = new Set<number>();
  private currentArea: number | null = null;
  private mapping = false;
  /** The clean mode last chosen, shown while the robot stays as it left it */
  private chosenCleanMode?: number;
  /** Whether Homebridge passes a handler's answer on to the controller */
  private readonly answers: boolean;

  constructor(
    private readonly api: API,
    private readonly robot: Robot,
    private readonly log: Log,
  ) {
    this.uuid = robotUuid(robot.device.did);
    this.answers = answersCommands(api.serverVersion);
    robot.on('state', (state) => this.onState(state));
  }

  /** The accessory to register, starting from the robot's current state */
  accessory(): MatterAccessory {
    const { device, state } = this.robot;
    const matter = this.matter;
    const live = this.clusters(state);

    return {
      UUID: this.uuid,
      displayName: device.name,
      deviceType: matter.deviceTypes.RoboticVacuumCleaner,
      features: { rvcCleanMode: { directModeChange: true } },
      serialNumber: device.did.replace(/-/g, '').slice(0, 32),
      manufacturer: 'Ecovacs',
      // Controllers reject a model that repeats the manufacturer
      model: device.model.replace(/^ecovacs\s*/i, '') || device.class,
      context: {},
      clusters: {
        ...live,
        rvcRunMode: {
          ...live.rvcRunMode,
          supportedModes: runModes,
        },
        rvcOperationalState: {
          ...live.rvcOperationalState,
          operationalStateList: operationalStates,
          phaseList: null,
          currentPhase: null,
        },
        powerSource: {
          ...live.powerSource,
          status: 1,
          order: 0,
          description: 'Battery',
          batReplacementNeeded: false,
          batReplaceability: 1,
          batPresent: true,
        },
      },
      handlers: this.logged({
        rvcRunMode: {
          changeToMode: ({ newMode }) =>
            this.refuseOr(
              runModeRefusal(this.robot.state, newMode),
              (answer: ModeChangeAnswer) => answer.statusText,
              () =>
                this.run('change the run mode', () =>
                  this.changeRunMode(newMode),
                ),
            ),
        },
        rvcCleanMode: {
          changeToMode: ({ newMode }) =>
            this.refuseOr(
              this.cleanModeRefusal(newMode),
              (answer: ModeChangeAnswer) => answer.statusText,
              () =>
                this.run('change the clean mode', () =>
                  this.changeCleanMode(newMode),
                ),
            ),
        },
        rvcOperationalState: {
          pause: () => this.run('pause', () => this.robot.pause()),
          resume: () =>
            this.refuseOr(
              resumeRefusal(this.robot.state),
              (answer) =>
                answer.commandResponseState.errorStateDetails ?? 'Not paused',
              () => this.run('resume', () => this.robot.resume()),
            ),
          goHome: () => this.run('send home', () => this.robot.goHome()),
        },
        serviceArea: {
          selectAreas: ({ newAreas }) =>
            this.refuseOr(
              this.selectRefusal(newAreas),
              (answer) => answer.statusText,
              () =>
                this.run('change the areas', () => this.selectAreas(newAreas)),
            ),
          skipArea: ({ skippedArea }) =>
            this.refuseOr(
              this.skipRefusal(skippedArea),
              (answer) => answer.statusText,
              () => this.run('skip the area', () => this.skipArea(skippedArea)),
            ),
        },
        identify: {
          identify: ({ identifyTime }) =>
            identifyTime > 0
              ? this.run('locate', () => this.robot.locate())
              : undefined,
        },
      }),
    };
  }

  /** Each command a controller sends, as it comes in, for the debug log */
  private logged<T extends object>(handlers: T): T {
    const wrap =
      (cluster: string, name: string, handler: Handler) =>
      (...args: unknown[]) => {
        this.log.debug(`Matter ${cluster}.${name} ${brief(args[0] ?? {})}`);

        return handler(...args);
      };

    return Object.fromEntries(
      Object.entries(handlers as Record<string, Record<string, Handler>>).map(
        ([cluster, commands]) => [
          cluster,
          Object.fromEntries(
            Object.entries(commands).map(([name, handler]) => [
              name,
              wrap(cluster, name, handler),
            ]),
          ),
        ],
      ),
    ) as T;
  }

  /**
   * The accessory is registered: send the whole current state, since a
   * restored accessory starts from what was cached
   */
  markRegistered(): void {
    this.registered = true;
    this.sent.clear();
    this.onState(this.robot.state);
  }

  private get matter(): NonNullable<API['matter']> {
    return this.api.matter as NonNullable<API['matter']>;
  }

  // ── Commands ───────────────────────────────────────────────────────────

  private async changeRunMode(mode: number): Promise<void> {
    const busy = isRunning(this.robot.state);

    if (mode === RUN_MODE.idle) {
      this.mapping = false;

      // As the app's End button: the clean ends and the robot goes home,
      // rather than sitting where it stopped
      return this.robot.state.inClean ? this.robot.endClean() : undefined;
    }

    if (busy) {
      return this.robot.resume();
    }

    this.mapping = mode === RUN_MODE.mapping;

    if (this.mapping) {
      return this.robot.clean();
    }

    const { rooms, furniture } = this.targets(this.selectedAreas);

    return this.robot.clean(rooms, furniture);
  }

  /**
   * Drop an area from the clean under way. The robot skips it itself when it
   * keeps a clean queue; otherwise the clean starts again without it
   */
  private async skipArea(areaId: number): Promise<void> {
    const task = this.unfinishedTaskOf(areaId);

    if (task && (await this.robot.skip(task))) {
      return;
    }

    // No queue: clean again what is left of the selected areas
    this.skipped.add(areaId);
    const left = this.selectedAreas.filter(
      (area) => !this.done.has(area) && !this.skipped.has(area),
    );

    return this.cleanOnly(left);
  }

  /** Clean these areas from now on, or end the clean when there are none */
  private async cleanOnly(areas: number[]): Promise<void> {
    if (!areas.length) {
      return this.robot.endClean();
    }

    const { rooms, furniture } = this.targets(areas);

    return this.robot.clean(rooms, furniture);
  }

  private cleanModeRefusal(mode: number): ModeChangeAnswer | undefined {
    const setting = this.modes().find((m) => m.mode === mode)?.setting;

    return setting && cleanModeRefusal(setting, this.robot.state);
  }

  /**
   * Set what the clean mode names, each with its own command as the app
   * does, and only what differs: a plain type leaves the level as it is
   */
  private async changeCleanMode(mode: number): Promise<void> {
    const setting = this.modes().find((m) => m.mode === mode)?.setting;

    if (!setting) {
      throw new this.matter.status.ConstraintError(`No clean mode ${mode}`);
    }

    const { robot } = this;

    this.chosenCleanMode = mode;

    if (
      setting.workMode !== undefined &&
      setting.workMode !== workModeKind(robot.state.workMode)
    ) {
      await robot.setWorkMode(setting.workMode);
    }

    if (
      setting.suction !== undefined &&
      setting.suction !== robot.state.suction
    ) {
      await robot.setSuction(setting.suction);
    }

    if (setting.water !== undefined && setting.water !== robot.state.water) {
      await robot.setWater({ amount: setting.water });
    }

    if (
      setting.customWater !== undefined &&
      !fits({ customWater: setting.customWater }, robot.state)
    ) {
      await robot.setWater({ customAmount: setting.customWater });
    }
  }

  /**
   * Keep the areas to clean next. Mid-clean, change the clean under way to
   * them: on robots with a clean queue by adding and dropping tasks, as the
   * app does; on others by starting again with the areas not yet done.
   * Unknown or repeated areas are left to Matter, which refuses them
   */
  private async selectAreas(areas: number[]): Promise<void> {
    const { state } = this.robot;
    const known = new Set(
      serviceArea(state).supportedAreas.map((a) => a.areaId),
    );

    if (
      !areas.every((area) => known.has(area)) ||
      new Set(areas).size !== areas.length
    ) {
      return;
    }

    if (isRunning(state)) {
      await this.changeRunningAreas(areas);
    }

    this.selectedAreas = areas;
    this.push();
  }

  private async changeRunningAreas(areas: number[]): Promise<void> {
    const { state } = this.robot;
    const unfinished = state.queue
      .filter(isUnfinished)
      .map((task) => ({ task, area: areaOfTask(state, task) }));

    if (unfinished.length) {
      const queued = new Set(unfinished.map((u) => u.area));
      const { rooms, furniture } = this.targets(
        areas.filter((area) => !queued.has(area)),
      );

      // Add first, so the queue never runs empty on the way
      if (
        (rooms.length || furniture.length) &&
        !(await this.robot.addToClean(rooms, furniture))
      ) {
        return this.cleanOnly(areas.filter((a) => !this.done.has(a)));
      }

      const dropped = unfinished.filter(
        ({ area }) => area !== undefined && !areas.includes(area),
      );

      // What is left always holds the areas picked, so none of this ends
      // the clean
      await Promise.all(
        dropped.map(({ task }) => this.robot.dropFromClean(task)),
      );

      return;
    }

    return this.cleanOnly(areas.filter((area) => !this.done.has(area)));
  }

  /** The rooms and furniture of some areas */
  private targets(areas: number[]): { rooms: Room[]; furniture: Furniture[] } {
    const { state } = this.robot;

    return {
      rooms: state.rooms.filter((room) =>
        areas.includes(areaIdOf(state, room)),
      ),
      furniture: state.furniture.filter((item) =>
        areas.includes(furnitureAreaIdOf(state, item)),
      ),
    };
  }

  // ── Refusals ───────────────────────────────────────────────────────────

  /** A mid-clean change of areas needs some areas, and no mapping run */
  private selectRefusal(areas: number[]): ModeChangeAnswer | undefined {
    if (isRunning(this.robot.state) && (this.mapping || !areas.length)) {
      return {
        status: AREA_STATUS.invalidInMode,
        statusText: 'Pick the areas before the clean starts',
      };
    }

    return undefined;
  }

  /** Only an area still to clean, in a clean under way, can be skipped */
  private skipRefusal(areaId: number): ModeChangeAnswer | undefined {
    const { state } = this.robot;

    if (!isRunning(state)) {
      return { status: AREA_STATUS.invalidInMode, statusText: 'Not cleaning' };
    }

    if (state.queue.length && !this.unfinishedTaskOf(areaId)) {
      return {
        status: AREA_STATUS.invalidSkippedArea,
        statusText: 'That area is done',
      };
    }

    return undefined;
  }

  private unfinishedTaskOf(areaId: number) {
    const { state } = this.robot;

    return state.queue.find(
      (t) => isUnfinished(t) && areaOfTask(state, t) === areaId,
    );
  }

  /**
   * Refuse a command with Matter's answer when there is one, else run it.
   * Homebridge before 2.5.1 ignores a handler's answer and would take the
   * command as done, so there it fails with the reason as a status error
   */
  private refuseOr<T>(
    refusal: T | undefined,
    reason: (answer: T) => string,
    command: () => Promise<void>,
  ): T | Promise<void> {
    if (refusal === undefined) {
      return command();
    }

    this.log.debug(`Refused: ${reason(refusal)} ${brief(refusal)}`);

    if (this.answers) {
      return refusal;
    }

    throw new this.matter.status.InvalidInState(reason(refusal));
  }

  /** Run a command, reporting a failure to the controller as one */
  private async run(
    what: string,
    command: () => Promise<void> | void,
  ): Promise<void> {
    try {
      await answerWithin(command, (err) =>
        this.log.warn(`Could not ${what}: ${err.message}`),
      );
    } catch (err) {
      if (this.isMatterStatus(err)) {
        throw err;
      }

      this.log.warn(`Could not ${what}: ${err.message}`);
      throw new this.matter.status.Failure(`Could not ${what}`);
    } finally {
      // Matter takes the requested state at once; send the robot's own state
      // again so a command that did nothing does not stay shown
      this.sent.clear();
    }
  }

  private isMatterStatus(err: unknown): boolean {
    return Object.values(this.matter.status).some(
      (status) => typeof status === 'function' && err instanceof status,
    );
  }

  // ── State ──────────────────────────────────────────────────────────────

  private onState(state: RobotState): void {
    if (isRunning(state)) {
      this.trackArea(state);
    } else {
      this.mapping = false;
      this.currentArea = null;
      this.done.clear();
      this.skipped.clear();
    }

    // A map that changed makes old area IDs meaningless
    const known = serviceArea(state).supportedAreas.map((a) => a.areaId);

    this.selectedAreas = this.selectedAreas.filter((a) => known.includes(a));
    this.push();
  }

  private push(): void {
    if (!this.registered) {
      return;
    }

    for (const [cluster, attributes] of Object.entries(
      this.clusters(this.robot.state),
    )) {
      const json = JSON.stringify(attributes);

      if (this.sent.get(cluster) !== json) {
        this.sent.set(cluster, json);
        this.log.debug(`Matter ${cluster} ← ${brief(attributes)}`);
        this.matter
          .updateAccessoryState(this.uuid, cluster, attributes)
          .catch((err) => {
            this.sent.delete(cluster);
            this.log.warn(`Matter ${cluster} update failed: ${err.message}`);
          });
      }
    }
  }

  private modes() {
    const { state } = this.robot;

    return cleanModes({
      workModes: this.robot.supports('getWorkMode')
        ? workModesOf(state.workMode)
        : [],
      water:
        state.customWater !== undefined
          ? 'custom'
          : state.water !== undefined
            ? 'levels'
            : undefined,
    });
  }

  /** Every cluster's live attributes for a state */
  private clusters(state: RobotState): Clusters {
    const modes = this.modes();
    const running = isRunning(state);
    const queued = running ? queueProgress(state) : [];

    return {
      rvcRunMode: { currentMode: runMode(state, this.mapping) },
      rvcCleanMode: {
        supportedModes: modes.map(({ label, mode, modeTags }) => ({
          label,
          mode,
          modeTags,
        })),
        currentMode: currentCleanMode(modes, state, this.chosenCleanMode),
      },
      rvcOperationalState: {
        operationalState: operationalState(state),
        operationalError: operationalError(state.errors),
        countdownTime: countdownTime(state, Date.now()),
      },
      serviceArea: {
        ...serviceArea(state),
        // A clean started in the app shows the areas it cleans
        selectedAreas: queued.length
          ? queued.map((p) => p.areaId)
          : this.selectedAreas,
        currentArea: queued.length
          ? (queued.find((p) => p.status === PROGRESS.operating)?.areaId ??
            null)
          : this.currentArea,
        progress: queued.length
          ? queued
          : running
            ? this.selectedAreas.map((areaId) => ({
                areaId,
                status: this.progressOf(areaId),
                totalOperationalTime: null,
              }))
            : [],
        estimatedEndTime: estimatedEndTime(state, Date.now()),
      },
      powerSource: powerSource(state),
    };
  }

  /** The room the robot cleans, noting the ones it has left */
  private trackArea(state: RobotState): void {
    const room = roomAt(currentRooms(state), state.position);
    const area = room ? areaIdOf(state, room) : null;

    if (this.currentArea !== null && area !== this.currentArea) {
      this.done.add(this.currentArea);
    }

    this.currentArea = area;
  }

  private progressOf(areaId: number): number {
    if (this.skipped.has(areaId)) {
      return PROGRESS.skipped;
    }

    if (areaId === this.currentArea) {
      return PROGRESS.operating;
    }

    return this.done.has(areaId) ? PROGRESS.completed : PROGRESS.pending;
  }
}

const isRunning = (state: RobotState): boolean =>
  state.activity === 'cleaning' || state.activity === 'paused';
