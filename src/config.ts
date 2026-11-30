import type { PlatformConfig } from 'homebridge';

/** A robot's settings, matched by its Ecovacs device ID */
export interface DeviceConfig {
  deviceId?: string;
  /** Keep the robot out of HomeKit */
  ignoreDevice?: boolean;
}

/** The plugin's settings. The keys are those of earlier versions */
export interface EcovacsConfig extends PlatformConfig {
  /** A yeedi account instead of an Ecovacs one */
  useYeedi?: boolean;
  /** Two-letter code of the account's country */
  countryCode?: string;
  username?: string;
  password?: string;
  /** The code Ecovacs emailed, to finish a held sign-in */
  verificationCode?: string;
  devices?: DeviceConfig[];
  /** Log the plugin's detail (cloud calls, pushes, Matter commands) at info */
  debug?: boolean;
}
