<p align="center">
   <a href="https://github.com/homebridge-plugins/homebridge-ecovacs"><img alt="homebridge-ecovacs" src="https://raw.githubusercontent.com/homebridge-plugins/homebridge-ecovacs/latest/branding/Homebridge_x_Ecovacs.png" width="600px"></a>
</p>
<span align="center">

## homebridge-ecovacs-next

Homebridge plugin to integrate Ecovacs Deebot or Yeedi devices into HomeKit, with full Matter robot
vacuum support

[![npm](https://img.shields.io/npm/v/homebridge-ecovacs-next/latest?label=latest)](https://www.npmjs.com/package/homebridge-ecovacs-next)
[![npm](https://img.shields.io/npm/dt/homebridge-ecovacs-next)](https://www.npmjs.com/package/homebridge-ecovacs-next)
[![Discord](https://img.shields.io/discord/432663330281226270?color=728ED5&logo=discord&label=hb-discord)](https://discord.com/channels/432663330281226270/742733745743855627)

</span>

### About this fork

`homebridge-ecovacs-next` is a fork of
[`@homebridge-plugins/homebridge-ecovacs`](https://github.com/homebridge-plugins/homebridge-ecovacs)
that fills in the Matter robot vacuum features the original leaves out (mop / vacuum-and-mop clean
modes, Matter error states, station states, current room and progress, identify). It keeps the
`Deebot` platform name, so an existing config works unchanged.

Install it in place of the original - both register the `Deebot` platform, so only one can be
installed at a time:

```sh
npm uninstall -g @homebridge-plugins/homebridge-ecovacs   # or remove it in the Homebridge UI
npm install -g homebridge-ecovacs-next
```

Changing plugin package means Homebridge treats the robots as new accessories, so pair them again in
the Home app.

### Plugin Information

- This plugin allows you to view and control your Ecovacs or Yeedi devices within HomeKit. The
  plugin:
    - requires your Ecovacs or Yeedi credentials to function
    - uses a cloud-based connection (i.e. requires the internet)
    - supports Matter: on Homebridge v2 with Matter enabled, each vacuum is added as a Matter robot
      vacuum instead, with run and clean modes, room cleaning, pause, resume, go home and battery
      level - the HomeKit-only extras (the Eve buttons and extra sensors) are not created

### Prerequisites

- To use this plugin, you will need to already have:
    - [Node](https://nodejs.org): latest version of `v22`, `v24` or `v26` - any other major version
      is not supported.
    - [Homebridge](https://homebridge.io): `v2.0` or above - refer to link for more information and
      installation instructions.

### Setup

- [Installation](https://github.com/homebridge-plugins/homebridge-ecovacs/wiki/Installation)
- [Configuration](https://github.com/homebridge-plugins/homebridge-ecovacs/wiki/Configuration)
- [Beta Version](https://github.com/homebridge-plugins/homebridge-ecovacs/wiki/Beta-Version)
- [Node Version](https://github.com/homebridge-plugins/homebridge-ecovacs/wiki/Node-Version)

### Features

- [Supported Devices](https://github.com/homebridge-plugins/homebridge-ecovacs/wiki/Supported-Devices)
- [Speed Control](https://github.com/homebridge-plugins/homebridge-ecovacs/wiki/Speed-Control)
- [Predefined Areas](https://github.com/homebridge-plugins/homebridge-ecovacs/wiki/Predefined-Areas)

### Help/About

- [Common Errors](https://github.com/homebridge-plugins/homebridge-ecovacs/wiki/Common-Errors)
- [Support Request](https://github.com/homebridge-plugins/homebridge-ecovacs/issues/new/choose)
- [Changelog](https://github.com/homebridge-plugins/homebridge-ecovacs/blob/latest/CHANGELOG.md)
- [About Me](https://github.com/sponsors/bwp91)

### Credits

- To the owner of [ecovacs-deebot.js](https://github.com/mrbungle64/ecovacs-deebot.js) client:
  [@mrbungle64](https://github.com/mrbungle64).
- To the owner of [homebridge-deebotEcovacs](https://github.com/nicoduj/homebridge-deebotEcovacs):
  [@nicoduj](https://github.com/nicoduj).
- To the creator of the awesome plugin header logo:
  [Keryan Belahcene](https://www.instagram.com/keryan.me).
- To the creators/contributors of [Homebridge](https://homebridge.io) who make this plugin possible.

### Disclaimer

- I am in no way affiliated with Ecovacs/Deebot/Yeedi and this plugin is a personal project that I
  maintain in my free time.
- Use this plugin entirely at your own risk - please see licence for more information.
