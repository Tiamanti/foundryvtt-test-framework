# foundryvtt-test-framework

End-to-end test framework for Foundry VTT modules and systems. Describe the world your tests need; the framework downloads Foundry, the system and the modules, builds the world, and runs your tests against the real server and client. Dice rolls can be forced, so tests are reproducible.

All you need is Node.js 24.15+, a Foundry licence key, and either a local copy of Foundry or its API key.

> Not affiliated with Foundry Gaming LLC. The installer uses the same web service as Foundry's own updater, which is not a documented API and may change.

## Quick start

```sh
npm install --save-dev foundryvtt-test-framework vitest
```

**1. Describe the world**, e.g. in `tests/e2e/test-config.mjs`:

```js
import { defineWorld } from "foundryvtt-test-framework/world"
import { character, npc } from "foundryvtt-test-framework/wfrp4e"

export default defineWorld(import.meta.url, {
    foundry: "14.371",
    world: "my-test-world",
    system: "wfrp4e@10.2.1",
    modules: [
        "warhammer-lib@3.5.2",
        "wfrp4e-core@8.0.2",
        // Your module, built from source on every run.
        { id: "my-module", path: "../..", build: "npm run release" },
    ],
    users: ["Player"],
    actors: [
        character("Hero", { owner: "Player", characteristics: { ws: 40 }, items: ["Hand Weapon"] }),
        npc("Bandit"),
    ],
})
```

Each supported system has its own helpers for actors. See [Supported systems](#supported-systems).

The build command must write the module to the folder in `$FOUNDRY_MODULE_OUT`. Leave `build` out to copy `path` as it is.

**2. Provide the licence** through environment variables or an `.env` file in your project. Add `.env` and `.foundry-test/` to `.gitignore`.

```sh
FOUNDRY_LICENSE_KEY=XXXX-XXXX-XXXX-XXXX-XXXX-XXXX
FOUNDRY_ACCEPT_EULA=yes   # accepts https://foundryvtt.com/article/license/
FOUNDRY_NODE_PATH=C:/Program Files/Foundry Virtual Tabletop/resources/app
```

Downloads need the API key of Foundry's own updater, which this package does not include. It is read from the copy of Foundry at `FOUNDRY_NODE_PATH`, whatever its version. Where there is none, as on GitHub, set `FOUNDRY_API_KEY` to the value of `LICENSE_API_KEY` in Foundry's `dist/core/license.mjs`.

**3. Start it** from Vitest's `globalSetup`:

```js
import { startHeadlessServer } from "foundryvtt-test-framework/headless"
import { prepareWorld } from "foundryvtt-test-framework/world"
import world from "./test-config.mjs"

export default async ({ provide }) => {
    const config = await prepareWorld(world)
    const server = await startHeadlessServer(config)
    provide("foundry", { ...config, baseUrl: server.baseUrl })
    return server.stop
}
```

and connect from the tests with `await new HeadlessFoundry(inject("foundry")).start()`. [wfrp4e-pursuits](https://github.com/Tiamanti/wfrp4e-pursuits) is a complete example, including browser mode.

## Supported systems

| System | Import | Documentation |
|--------|--------|---------------|
| Warhammer Fantasy Roleplay 4e (`wfrp4e`) | `foundryvtt-test-framework/wfrp4e` | [docs/wfrp4e.md](docs/wfrp4e.md) |
| Imperium Maledictum (`impmal`) | `foundryvtt-test-framework/impmal` | [docs/impmal.md](docs/impmal.md) |

## World definition

| Field | Required | Description |
|-------|----------|-------------|
| `foundry` | Yes | Foundry version, e.g. `"14.371"` |
| `world` | Yes | World id |
| `system` | Yes | `"id@version"` of a [supported system](#supported-systems) |
| `modules` | No | `"id@version"`, or `{ id, path, build }` for a local module. Dependencies must be listed. |
| `manifests` | No | `{ id: url }` for packages or versions that are not found automatically |
| `users` | No | Player names. `Gamemaster` always exists. |
| `actors` | No | Made with the system's helpers. Each gets a linked token on the active scene. |
| `settings` | No | World settings by full key |
| `initialiseModules` | No | Import the content of premium modules (default `true`) |
| `projectDir` | No | Holds `.env` and `.foundry-test/` (default: working directory) |

- **Versions are pinned.** When newer ones exist, a notice is printed at the start of the run.
- **Premium modules** are downloaded with your licence, so its account must own them.
- **The world is built once** and restored before every run. It is rebuilt when the definition changes.
- **Downloads are cached** in `~/.cache/foundryvtt-test-framework`.

| Environment variable | Description |
|----------------------|-------------|
| `FOUNDRY_LICENSE_KEY` | Licence key |
| `FOUNDRY_ACCEPT_EULA` | `yes` to accept the Foundry licence agreement |
| `FOUNDRY_NODE_PATH` | Local copy of Foundry: the folder with `main.js`. Provides the API key, and is used instead of a download if its version matches. |
| `FOUNDRY_API_KEY` | API key for downloads, if there is no local copy |
| `FOUNDRY_TEST_CACHE` | Another folder for downloads |

**Keep Foundry and paid content private.** Never commit or upload the cache or `.foundry-test/`; that includes GitHub Actions caches and artifacts of public repositories. A licence also covers one running instance at a time, so close your own Foundry while tests run.

## Two modes, one API

| | Headless (`foundryvtt-test-framework/headless`) | Browser (`foundryvtt-test-framework`) |
|---|---|---|
| Runs | Foundry's real client inside Node, on a simulated DOM (jsdom) | Foundry in Chromium, driven by Playwright |
| Server | Real Foundry server, free port, world restored every run | Real Foundry server on `foundryServerPort` |
| Use for | Documents, rolls, chat cards, dialogs, sheets, permissions, sockets | Canvas, layout, CSS, drag and drop |

Both expose the same `fw` helpers, so a test can run in either mode. Prefer headless: it is several times faster.

## Headless mode

`config` is what `prepareWorld` returns.

```js
import { HeadlessFoundry, startHeadlessServer } from "foundryvtt-test-framework/headless"
import { prepareWorld } from "foundryvtt-test-framework/world"
import world from "./test-config.mjs"

const config = await prepareWorld(world)
const server = await startHeadlessServer(config)
const fw = await new HeadlessFoundry({ ...config, baseUrl: server.baseUrl }).start()

// Tests share a process with Foundry, so its globals are available directly.
const actor = game.actors.getName("Hero")
await actor.sheet.render({ force: true })
await fw.settle()
await fw.user.click(actor.sheet.element.querySelector('[data-action="rollTest"]'))

await fw.stop()
await server.stop()
```

Additions to the shared API:

| Member | Description |
|--------|-------------|
| `user` | A [`@testing-library/user-event`](https://testing-library.com/docs/user-event/intro) session for realistic clicks and typing. |
| `settle()` | Waits until no server request is in flight and the DOM stops changing. Use instead of sleeping. |
| `waitForElement(selector)` | Waits for an element and returns it. |
| `openAsUser(name)` | Logs in a second user in a separate process. Functions passed to its helpers run there, so they cannot use variables from your test. |
| `screenshot(filename)` | Saves the page HTML, as there is nothing to photograph. |

Good to know:

- **One client per process.** Foundry is a singleton and takes over the global scope. With Vitest, use `pool: "forks"`, `singleFork: true`, `isolate: false`, and list this package in `server.deps.external`.
- **No canvas.** Foundry runs in its own `noCanvas` mode. `canvas.tokens` offers stand-ins that support control and targeting only.
- **No layout.** A click succeeds even if the element is covered or off screen.
- **Worlds are restored** from `<testDataPath>/pristine-worlds`, taken on the first run. Running setup refreshes it.
- **Logs** go to `<testDataPath>/Logs/headless-*.log`. Deprecation warnings appear only there.

## Browser mode

Works with a prepared world too: start the server with `startHeadlessServer`, then pass `{ ...config, foundryServerPort, serverAlreadyRunning: true }` to `FoundryTestFramework`. It needs Chromium: `npx playwright install chromium`.

The rest of this document describes browser mode with a hand-made world, copied from an existing Foundry data folder.

## How it works

1. Spawns the Foundry Node.js server against an isolated test data folder
2. Launches a Chromium browser with the `dice-override` extension loaded
3. Your test code calls helper methods to navigate Foundry, queue forced dice results, and assert outcomes

## Prerequisites

- Node.js 24.15+ (required by Foundry 14 and jsdom)
- A Foundry VTT license key
- An existing Foundry data folder (to copy modules/worlds from)
- Foundry's Node.js build, unpacked anywhere

To start the Foundry server manually:
```sh
node <foundryNodePath>/main.js --dataPath=<path>
```

## Usage as a library

Install in your package:
```sh
npm install --save-dev foundryvtt-test-framework
```

**1. Create your config** in your package (copy from `config.example.mjs` in this repo, or write from scratch):
```js
// tests/e2e/config.mjs
import { fileURLToPath } from "node:url"

export default {
    // license.json is copied automatically from sourceDataPath/Config/
    sourceDataPath:            "C:\\Users\\YourName\\AppData\\Local\\FoundryVTT",
    systemsToCopy:             ["wfrp4e"],
    modulesToCopy:             ["your-module-id"],
    worldsToCopy:              ["your-test-world"],
    testDataPath:              fileURLToPath(new URL("../../test-data", import.meta.url)),
    foundryNodePath:           fileURLToPath(new URL("../../../foundryvtt-test-framework/FoundryVTT-Node", import.meta.url)),
    diceOverrideExtensionPath: fileURLToPath(new URL("../../../foundryvtt-test-framework/dice-override", import.meta.url)),
    foundryServerPort:         30000,
    headless:                  false,
}
```

**2. Create a setup script** in your package:
```js
// tests/e2e/setup.mjs
import { runSetup } from "foundryvtt-test-framework/setup"
import config from "./config.mjs"

await runSetup(config)
```

Add to your `package.json` scripts:
```json
"setup:e2e": "node tests/e2e/setup.mjs",
"test:e2e":  "node tests/e2e/your-test.mjs"
```

**3. Run setup** (creates the test data folder and copies assets):
```sh
npm run setup:e2e
```

## Writing tests

Import `FoundryTestFramework` and your local `config.mjs`, then call `start()` / `stop()` around your test suite.

```js
import { FoundryTestFramework } from "foundryvtt-test-framework"
import config from "./config.mjs"
import assert from "node:assert/strict"

const fw = new FoundryTestFramework(config)
await fw.start()  // spawns server, launches browser, logs in, waits for game.ready

// send a chat command, interact with the resulting card
await fw.sendChatCommand("/my-module start")
await fw.selectTokensByName(["Hero"])
await fw.clickInLastChatMessage('[data-action="joinGroup"]')
await fw.clickInLastChatMessage('[data-action="start"]')

// queue a forced d100 result, click Roll in the card, submit the dialog
await fw.queueDiceOverride(100, 1, 25)
await fw.clickInLastChatMessage('[data-action="rollSkill"]')
await fw.submitDialog()

// poll for the expected state (return plain objects, not Foundry Documents)
const state = await fw.waitFor(() => {
    const flags = game.messages.contents.at(-1)?.flags?.["my-module"]
    return flags?.state === "complete" ? { result: flags.result } : null
})
assert.strictEqual(state.result, "success")

await fw.stop()
```

### API reference

| Method | Description |
|--------|-------------|
| `start()` | Spawns Foundry server, launches browser, waits for `game.ready`. Returns `this`. |
| `stop()` | Closes browser and kills the server process. |
| `executeInFoundry(fn, ...args)` | Evaluates `fn` in the live Foundry page context via `page.evaluate()`. |
| `queueDiceOverride(faces, count, value)` | Forces the next matching roll to return `value`. Uses FIFO matching on die type and count. Pass `null` for `count` to match any count. |
| `waitForChatMessage(matcher, timeout?)` | Polls `game.messages` until `matcher(message)` returns truthy. Resolves (returns `undefined`) when found. Default timeout 10 s. |
| `waitFor(fn, timeout?)` | Polls a browser-side predicate until it returns truthy, then returns that value. Return plain serializable objects, not Foundry Documents. |
| `waitForFoundryReady(timeout?)` | Waits for `game.ready === true`. Called automatically by `start()`. |
| `screenshot(filename)` | Saves a debug screenshot to `<testDataPath>/screenshots/<filename>`. |
| `sendChatCommand(text)` | Opens the Chat tab, types `text` into the editor, and submits with Enter. |
| `clearChat()` | Clicks "Clear Chat Log" and confirms the dialog. |
| `submitDialog()` | Waits for a Foundry application dialog and clicks its submit button. |
| `waitForTextInLastChatMessage(text, timeout?)` | Polls until an element with matching trimmed text appears in the most recent chat message. Default timeout 10 s. |
| `waitForTextInLastChatMessageContaining(cardSelector, text, timeout?)` | Polls until text appears inside the last chat message that contains a matching card element. Default timeout 10 s. |
| `clickInLastChatMessage(selector)` | Clicks the element matching `selector` inside the most recent chat message. |
| `writeInLastChatMessageContaining(cardSelector, inputSelector, value)` | Sets the value of an input inside the last chat message containing `cardSelector` and dispatches a `change` event. |
| `clickInLastChatMessageContaining(cardSelector, selector)` | Clicks `selector` inside the last chat message that contains `cardSelector`. |
| `clickInLastChatMessageByText(text)` | Clicks the element whose trimmed text content equals `text` inside the most recent chat message. |
| `rightClickLastChatMessage(itemText)` | Right-clicks the last chat message to open its context menu, then clicks the item whose span text equals `itemText`. |
| `selectTokensByName(names)` | Targets tokens on the active scene by display name (clears previous targets). Throws if any name is not found. |
| `getActorFromTokenByName(name)` | Finds a token by display name on the active scene and returns the actor's plain data object (`actor.toObject()`) with `tokenUuid` merged in. |

### Exported entry points

| Import path | Exports |
|-------------|---------|
| `foundryvtt-test-framework` | `FoundryTestFramework` class |
| `foundryvtt-test-framework/headless` | `HeadlessFoundry` class, `startHeadlessServer(config)` async function |
| `foundryvtt-test-framework/world` | `defineWorld(import.meta.url, spec)`, `prepareWorld(spec)` |
| `foundryvtt-test-framework/wfrp4e` | [Actor helpers for wfrp4e](docs/wfrp4e.md) |
| `foundryvtt-test-framework/impmal` | [Actor helpers for impmal](docs/impmal.md) |
| `foundryvtt-test-framework/setup` | `runSetup(config)` async function |

## Configuration

| Field | Required | Default | Description |
|-------|----------|---------|-------------|
| `sourceDataPath` | Yes | — | Existing Foundry data folder. `Config/license.json` is copied from here automatically. |
| `testDataPath` | Yes | — | Isolated data folder used during tests |
| `foundryNodePath` | Yes | — | Path to the unpacked Foundry Node.js server |
| `diceOverrideExtensionPath` | Yes | — | Path to the bundled Chrome extension |
| `systemsToCopy` | No | `[]` | System IDs to copy from `sourceDataPath` into `testDataPath` |
| `modulesToCopy` | No | `[]` | Module IDs to copy from `sourceDataPath` into `testDataPath` |
| `worldsToCopy` | No | `[]` | World IDs to copy from `sourceDataPath` into `testDataPath` |
| `foundryServerPort` | No | `30000` | Port the Foundry server listens on |
| `world` | No | — | World ID to auto-load on startup (`--world=` flag passed to Foundry) |
| `loginUser` | No | `"Gamemaster"` | Display name of the Foundry user to log in as on the join screen |
| `headless` | No | `false` | Run Chromium without a window. |
| `serverReadyTimeout` | No | `30000` | Ms to wait for the HTTP server to respond |
| `foundryReadyTimeout` | No | `60000` | Ms to wait for `game.ready` after page load |

## Dice override extension

The `dice-override/` directory is a Manifest V3 Chrome extension that patches `Roll.prototype._evaluateASTAsync` before Foundry processes results. It exposes `window.__diceOverrideQueue` — a plain array that `queueDiceOverride()` pushes entries onto via `page.evaluate()`. The extension only activates on `http://localhost/*`.

## Releasing

1. Run `npm version <patch|minor|major>` and push the commit with its tag.
2. The `Publish to npm` workflow publishes it through npm trusted publishing.

## License

GPL-3.0-or-later — see [LICENSE](LICENSE).
