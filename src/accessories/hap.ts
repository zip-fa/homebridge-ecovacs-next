import type {
  API,
  CharacteristicValue,
  PlatformAccessory,
  Service,
} from 'homebridge';

import type { Log } from '../log.js';
import type { Robot } from '../robot/robot.js';
import type { RobotState } from '../robot/state.js';

import { answerWithin } from './answer.js';

/**
 * A robot for HomeKit without Matter: a Clean switch, a Go Charge switch and
 * a battery. The accessory UUID is the robot's DID, as earlier versions had
 * it, so existing automations keep working.
 */
export class HapRobot {
  private readonly clean: Service;
  private readonly charge: Service;
  private readonly battery: Service;

  constructor(
    private readonly api: API,
    public readonly accessory: PlatformAccessory,
    private readonly robot: Robot,
    private readonly log: Log,
  ) {
    const { Characteristic, Service } = api.hap;
    const { device } = robot;

    accessory
      .getService(Service.AccessoryInformation)
      ?.setCharacteristic(Characteristic.Manufacturer, 'Ecovacs')
      .setCharacteristic(Characteristic.Model, device.model)
      .setCharacteristic(Characteristic.SerialNumber, device.did);

    this.clean =
      accessory.getServiceById(Service.Switch, 'clean') ??
      accessory.addService(Service.Switch, 'Clean', 'clean');
    this.charge =
      accessory.getServiceById(Service.Switch, 'charge') ??
      accessory.addService(Service.Switch, 'Go Charge', 'charge');
    this.battery =
      accessory.getService(Service.Battery) ??
      accessory.addService(Service.Battery, 'Battery');

    this.clean
      .getCharacteristic(Characteristic.On)
      .onSet((on) => this.run('clean', () => this.setCleaning(on)));
    this.charge
      .getCharacteristic(Characteristic.On)
      .onSet((on) =>
        this.run('send home', () => (on ? robot.goHome() : undefined)),
      );

    robot.on('state', (state) => this.show(state));
    this.show(robot.state);
  }

  private setCleaning(on: CharacteristicValue): Promise<void> {
    const { activity } = this.robot.state;

    if (!on) {
      return this.robot.pause();
    }

    return activity === 'paused' ? this.robot.resume() : this.robot.clean();
  }

  private show(state: RobotState): void {
    const { Characteristic } = this.api.hap;
    const { BatteryLevel, ChargingState, On, StatusLowBattery } =
      Characteristic;

    this.clean.updateCharacteristic(On, state.activity === 'cleaning');
    this.charge.updateCharacteristic(
      On,
      state.activity === 'returning' || state.charging,
    );

    if (state.battery !== undefined) {
      this.battery.updateCharacteristic(BatteryLevel, state.battery);
    }

    this.battery.updateCharacteristic(
      ChargingState,
      state.charging ? ChargingState.CHARGING : ChargingState.NOT_CHARGING,
    );
    this.battery.updateCharacteristic(
      StatusLowBattery,
      state.batteryLow
        ? StatusLowBattery.BATTERY_LEVEL_LOW
        : StatusLowBattery.BATTERY_LEVEL_NORMAL,
    );
  }

  /** Run a command, showing the robot's state again if it fails */
  private async run(
    what: string,
    command: () => Promise<void> | undefined,
  ): Promise<void> {
    this.log.debug(`HomeKit: ${what}`);

    try {
      await answerWithin(command, (err) => {
        this.log.warn(`Could not ${what}: ${err.message}`);
        this.show(this.robot.state);
      });
    } catch (err) {
      this.log.warn(`Could not ${what}: ${err.message}`);
      setTimeout(() => this.show(this.robot.state), 500);
      throw new this.api.hap.HapStatusError(
        this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE,
      );
    }
  }
}
