<p align="center">
   <img alt="homebridge-ecovacs-next" src="https://raw.githubusercontent.com/zip-fa/homebridge-ecovacs-next/latest/branding/Homebridge_x_Ecovacs.png" width="600px">
</p>
<span align="center">

## homebridge-ecovacs-next

Ecovacs Deebot and Yeedi robot vacuums in Apple Home, as native Matter robot vacuums

[![npm](https://img.shields.io/npm/v/homebridge-ecovacs-next/latest?label=latest)](https://www.npmjs.com/package/homebridge-ecovacs-next)
[![npm](https://img.shields.io/npm/dt/homebridge-ecovacs-next)](https://www.npmjs.com/package/homebridge-ecovacs-next)

</span>

### What you get

On Homebridge 2 with Matter turned on, each robot joins Apple Home (or any Matter controller) as a
**robot vacuum**:

| In Home              | From the robot                                                                        |
| -------------------- | ------------------------------------------------------------------------------------- |
| Start, stop, go home | Clean the whole home, or only the rooms you pick; stop; return to the dock            |
| Pause and resume     | Mid-clean                                                                             |
| Rooms                | Every room of every saved map, named as in the app, with the room it is in now        |
| Floors               | Each saved map is a floor, named as in the app                                        |
| Furniture            | Furniture marked on the map (dining table, sofa, bed…) to clean around                |
| Progress             | Which areas are done, being cleaned, skipped or still to come, and how long each took |
| Time left            | When the clean should end, and the minutes left                                       |
| Skip                 | Skip the room being cleaned, or one still to come, and carry on with the rest         |
| Change rooms         | Add or remove rooms and furniture mid-clean, without starting over                    |
| Clean modes          | Quiet, Standard, Max, Max+ suction; Vacuum / Mop / Vacuum & mop where supported       |
| Mopping              | Four water levels on robots without the newer clean modes                             |
| Mapping              | A whole-home clean that builds a map, for a robot without one                         |
| Status               | Cleaning, returning, charging, docked, emptying the dust bin, washing the mop         |
| Faults               | Stuck, brush or wheel jammed, bin or tank missing or full, and the rest, by name      |
| Refusals             | A clean the robot can not start is refused with the reason, such as a full dust bin\* |
| Battery              | Level, low, charging and full                                                         |
| Identify             | The robot says where it is                                                            |

\* On Homebridge 2.5.1 and later; earlier versions report only that the command failed. Whether the
reason shows depends on the Home app.

Without Matter, each robot is a HomeKit accessory with a **Clean** switch (on to clean or resume,
off to pause), a **Go Charge** switch and its **battery**.

Robots that speak Ecovacs' JSON protocol over MQTT are supported, which is most X, T and N series
robots from about 2019 on. It is tested with an X12 OmniCyclone and a T8+. Robots that only speak
the older XMPP protocol are not supported.

### Install

Requires [Node](https://nodejs.org) 24 or 26, and [Homebridge](https://homebridge.io) 2.0 or later.
Search for **homebridge-ecovacs-next** in the Homebridge UI, or:

```sh
npm install -g homebridge-ecovacs-next
```

It replaces `@homebridge-plugins/homebridge-ecovacs`: both register the `Deebot` platform, so remove
that one first. The settings keep working, but each robot must be paired in Home again.

### Set up

1. Open the plugin's settings in the Homebridge UI and sign in with the email, password and country
   of your Ecovacs Home (or Yeedi) app account.
2. The first time, Ecovacs emails a sign-in code. Enter it in the settings page. It is needed once,
   not on every restart.
3. Restart Homebridge. Each robot shows up in the settings page with its Matter pairing code: in the
   Home app, tap **+**, **Add Accessory**, and scan it. Each robot pairs on its own, not through the
   Homebridge bridge.

The settings page can also hide a robot from Home and reset a robot's pairing.

<details>
<summary>Config without the settings page</summary>

```json
{
    "platform": "Deebot",
    "name": "Ecovacs",
    "countryCode": "GB",
    "username": "you@example.com",
    "password": "…",
    "verificationCode": "123456",
    "useYeedi": false,
    "devices": [{ "deviceId": "…", "ignoreDevice": true }]
}
```

`verificationCode` is the emailed code, needed only when Ecovacs asks for one. Set `useYeedi` for a
Yeedi account. `devices` hides robots by their ID.

</details>

### Good to know

- **Rooms come from the robot's saved map.** A robot whose map was reset lists no rooms until it
  builds a new one: start **Mapping** from Home, or a full clean from the app.
- **Newer robots (X1, X2, X12, T20 and later) report each room's progress and skip a room
  themselves**, as the app does. Older ones (T8, T9, N8) report no progress, so it follows where the
  robot is; skipping a room or changing the rooms mid-clean there starts the clean again with the
  rooms still to do. Furniture cleaning is only on the newer ones.
- **The end time is an estimate** from how far the clean is and how long that took. It shows once
  the clean is about 5% done, on robots that report progress.
- **To find a problem**, turn on **Detailed logging** in the plugin's settings: every cloud call,
  robot push and Matter command goes to the log. For Matter pairing problems, also turn on **Debug
  Mode** in the plugin's child bridge settings, which shows Homebridge's Matter traffic.
- **The plugin uses the Ecovacs cloud**, like the app does, so it needs the internet. The sign-in is
  kept in Homebridge's storage, readable only by the Homebridge user.

### Credits

- Forked from
  [`@homebridge-plugins/homebridge-ecovacs`](https://github.com/homebridge-plugins/homebridge-ecovacs)
  by [@bwp91](https://github.com/bwp91), and rewritten from the ground up with no runtime
  dependencies.
- The Ecovacs protocol work of [ecovacs-deebot.js](https://github.com/mrbungle64/ecovacs-deebot.js)
  by [@mrbungle64](https://github.com/mrbungle64).
- The header logo by [Keryan Belahcene](https://www.instagram.com/keryan.me).

### Disclaimer

Not affiliated with Ecovacs or Yeedi. Use at your own risk; see the licence.
