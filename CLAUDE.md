# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this
repository.

## Commands

- `npm run build`: `rimraf ./dist && tsc && npm run plugin-ui`. The `plugin-ui` step copies
  `src/homebridge-ui/` (plain JS and HTML, not compiled) into `dist/`. If you run only `tsc`, the
  settings page is missing from `dist`.
- `npm test`: vitest. Tests sit next to their sources as `*.test.ts`.
- `npm run lint`: ESLint with `--max-warnings=0`, so any warning fails CI. `npm run lint:fix`
  autofixes.
- `npm run format` / `npm run format:check`: Prettier over the repo.
- `npm start`: `homebridge -U ./test/hbConfig -D`. `./test/hbConfig` is gitignored, so create it
  with a `config.json` that holds your credentials.
- `npm run watch`: `npm link` and nodemon, which rebuilds and restarts Homebridge on changes in
  `src`.
- `npm run prepublishOnly`: format check, lint, build. It runs automatically on publish. The
  published files come from the `files` allowlist in `package.json` (there is no `.npmignore`).

## Architecture

A Homebridge 2 dynamic platform plugin (`platform: "Deebot"`, package `homebridge-ecovacs-next`). It
shows Ecovacs and yeedi robot vacuums as Matter robot vacuums, or as HomeKit switches when Matter is
off. It has **no runtime dependencies** apart from `@homebridge/plugin-ui-utils` for the settings
page. The Ecovacs cloud client, MQTT, QR codes and all the rest are written here on Node built-ins.
Only robots that speak the JSON protocol over MQTT are supported, not XMPP ones.

The layers depend downward only:

1. **`src/ecovacs/`**: the cloud protocol, with no Homebridge in it.
    - `brand.ts`: Ecovacs and yeedi app constants, and the regional hosts for each country.
    - `signing.ts`: the request signatures (md5 over sorted params plus the app key/secret).
    - `auth.ts`: the 3.x app login. Password login, then an emailed risk-check code (`CodeNeeded`
      flow), then auth code, then the user session.
    - `cloud.ts`: the device list and `command()` through `iot/devmanager.do`. `UNSUPPORTED` marks
      "rcp not support" replies.
    - `mqtt.ts`: a minimal MQTT 3.1.1 client over TLS, which handles connect, subscribe, receive,
      keepalive and reconnect. A connect that stalls for 30 s, or silence for 1.5 × keepalive, drops
      the socket so the reconnect starts. Backoff resets only after a connection held 60 s.
    - `http.ts`: fetch wrapper plus `Json`. One 15 s deadline covers a call and its 502 retries. Use
      `Json` for untyped cloud replies, never `any`.
    - `installation.ts`: `uuidFrom(text)`, which gives the same UUIDs as HAP's `uuid.generate`.
    - `errors.ts`: typed cloud errors (bad password, bad code, and so on).
2. **`src/account/`**: one signed-in account.
    - `sign-in.ts`: `signIn()` reuses the stored session, or logs in and stores it. It throws
      `CodeNeeded` when Ecovacs emails a code, and rate-limits re-asking so a restart loop does not
      flood the inbox. The settings UI server calls it too.
    - `store.ts`: `Store` keeps `<storage>/ecovacs-next/account.json` (`STORE_DIR` in
      `settings.ts`), written mode 0600 and serialised. It holds the session, the pending risk
      check, each robot's learnt `RobotProfile`, and a `DeviceSnapshot` list for the UI.
    - `account.ts`: `Account.connect()` signs in, lists devices, opens MQTT, and builds a `Robot`
      for each device. It routes pushes to robots, does a full refresh every 5 minutes, renews the
      session a day before it expires (after a failed renewal, commands fail fast for 15 minutes
      instead of each signing in with the password), and writes the UI snapshots. `robotUuid(did)`
      is the Matter accessory UUID.
3. **`src/robot/`**: one robot, with no Homebridge in it.
    - `state.ts`: `RobotState` plus a pure `reduce(state, event, data)`. It covers both dialects:
      **WorkState** robots (X1/X2/X12/T20+, where the robot and station state arrive in one message)
      and **CleanInfo_V2** robots (T8/T9/N8, where activity comes from cleanInfo and pause from
      motion state). `parseRooms` decodes the map room lists, `parseFurniture` the furniture
      outlines, and `parseQueue` the clean queue (base64 zstd JSON; task status in `TASK`). Only
      WorkState robots have the queue, progress and furniture.
    - `robot.ts`: `Robot` is an EventEmitter (`'state'`) with typed commands: clean (all, or rooms
      and furniture: freeClean `1,<room>;` / `2,<fid>;`), skip (`cleanTaskAction` delete; the last
      task ends the clean via `endClean`), `addToClean` / `dropFromClean` (queue insert / delete
      mid-clean; an insert must copy the running task's `kind` — `type` and `sub_type_*` — or the
      robot acks and drops it), pause, resume, stop, charge, suction, work mode, water level,
      locate. It polls the queue, progress and position every 20 s while cleaning, as these are not
      pushed. It learns a `RobotProfile` (`workState` dialect, unsupported commands) on first
      contact and persists it through the account, so later starts skip the probing. `ready`
      resolves once the first full state is in. Concurrent `refresh()` calls share one read.
4. **`src/accessories/`**: the Homebridge faces of a `Robot`.
    - `matter-model.ts`: pure functions from `RobotState` to the Matter RVC cluster values (run
      modes, clean modes, operational state and errors, service areas with furniture landmarks,
      queue progress, the estimated end time and `countdownTime`, power source, and the refusals
      `runModeRefusal` / `resumeRefusal` with Matter's status codes). Area IDs: map × 1000 + room,
      and map × 1000 + 500 + furniture. These are unit-tested. Change Matter behaviour here first.
    - `matter.ts`: `MatterRobot` builds the `RoboticVacuumCleaner` accessory, handles cluster
      commands, and pushes only changed cluster values. Updates before `markRegistered()` are held
      back, because robot events arrive before `registerPlatformAccessories` resolves. The header
      comment is the canonical cluster ↔ Ecovacs mapping. `selectAreas` mid-clean changes the clean
      under way. `refuseOr` refuses a command before any cloud call: it returns Matter's answer
      (status and reason) on Homebridge 2.5.1+, which passes it to the controller, and throws
      `InvalidInState` on older versions, which ignore a handler's return value and would take the
      command as done.
    - `answer.ts`: `answerWithin` answers a Matter or HAP command within 8 s, as controllers time
      out near 10 s and one cloud call may take 15 s. A later failure is only logged.
      `answersCommands(version)` tells whether Homebridge passes a handler's answer on.
    - `hap.ts`: `HapRobot` adds a Clean switch, a Go Charge switch and a battery. Its accessory UUID
      is `uuid.generate(did)`, as before the rewrite.

- **`src/log.ts`**: the `Log` interface every layer logs through, `detailed()` (debug lines at info,
  for the `debug` setting), and `brief` / `changes` for short log lines. Debug lines cover each
  cloud call and reply (in `Account.command`), push, state change, Matter command and pushed cluster
  value.

5. **`src/platform.ts`**: reads config, builds the `Account`, and filters robots hidden with
   `devices[].ignoreDevice`. If `api.matter` exists it waits up to 20 s for each robot's `ready`,
   registers them all as Matter accessories, and unregisters cached HAP ones. Otherwise it goes the
   HAP route. A failed sign-in retries after 5 minutes. `CodeNeeded` only logs, because the user
   must enter the code.

### Settings UI (`src/homebridge-ui/`)

- `server.js` is plain ESM, not compiled. It imports the compiled `../account/*.js` and
  `../settings.js` from `dist`, so those paths must stay put. Its endpoints:
    - `/status {email}`: returns `signedIn`, `codePending`, and the snapshot devices, each with
      `matter: {qrCode, manualPairingCode, commissioned} | null`.
    - `/sign-in {useYeedi, countryCode, username, password, code?}`: returns `{signedIn}` or
      `{codeNeeded: true}`.
    - `/sign-out`: deletes `account.json`.
    - `/reset-pairing {uuid}`: deletes the robot's Matter storage directory.
- The pairing data is read from `<storage>/matter/<ID>/commissioning.json`. `ID` is the first 12 hex
  characters of `sha1(uuid)`, uppercased, which is Homebridge's `ExternalMatterAccessoryPublisher`
  naming. If `robotUuid` ever changes, this must still match, or reset removes the wrong directory.
- `public/index.html` is the whole page: shadcn/zinc-style CSS scoped under `#ec`, with light and
  dark themes from `homebridge.userCurrentLightingMode()`. It has three tabs (Robots, Account,
  Settings), and Settings shows the schema form. The tabs are hidden while signed out.
- `public/qr.js` is a dependency-free QR encoder (byte mode, level M, versions 1–10). It renders the
  Matter `MT:` payload as SVG. It was checked against segno module-for-module.

### Config

`src/config.ts` types the platform block: `username`, `password`, `countryCode`, `useYeedi`,
`verificationCode`, and `devices[]` (`deviceId`, `ignoreDevice`). `config.schema.json` is the UI
form and must stay in sync with it.

## Conventions

- TypeScript ESM (`module: "nodenext"`). Relative imports use `.js` extensions.
- ESLint 9 flat config with type-aware typescript-eslint, `import/order` (builtin → external →
  internal → parent/sibling, with blank lines between groups), separate `import type` lines,
  explicit `public`/`private` on properties but not on methods, blank lines around `return`/`if` and
  blocks, and `no-else-return`. Prettier owns formatting: single quotes, trailing commas, 80
  columns.
- Keep it simple and DRY. Protocol knowledge belongs in `ecovacs/` or `robot/state.ts`, Matter
  numbers belong in `matter-model.ts`, and Homebridge glue stays thin.
- Comments say _why_ in plain words. Each module opens with a doc comment on what it is.
- Do not add runtime dependencies.
- Supported Node: `^24.0.0 || ^26.0.0` (zstd map data needs zlib.zstdDecompressSync). Homebridge
  peer: `^2.0.0`.
