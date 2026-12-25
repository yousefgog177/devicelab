# Sub-plan 13: Browser automation and instrumentation

## Goal
Drive every real browser and lite mode through one instrumentation layer that reaches every realm before page code runs, applies the profile from isolated worlds and native hooks, and makes an automated session behave like an ordinary, non-automated install of the same browser in everything, including every automation indicator: the standard WebDriver signal, each browser's own automation UI, and any timing or API tell a page, worker or extension could use to notice it. The applied report records automation completely — protocol, switches, realm coverage, and the indicator state an unmodified install would have shown — but only on the launching side, for the person who ran devicelab; nothing in it is reachable from, or inferable by, code running inside the session.

This plan covers the automation protocol for each browser, the `@devicelab/instrumentation` package, browser initialisation, browser contexts, how every automation indicator is kept from the code running inside a session, the differences between automated and ordinary sessions, the detection-compatibility harness and agent signing.

## Principles
1. **Automation is invisible to the page, completely recorded for the tester.** No browser sets `navigator.webdriver`, shows its own automation indicators, or otherwise changes what a page, worker or extension running inside the session can observe, as a consequence of anything this plan does; the applied report's `automation` section, available only on the launching side, lists every indicator that would have been present, the protocol, every switch and every attached domain.
2. **Instrumentation runs beside the app.** devicelab's own scripts run in isolated worlds and sandboxes; the page's main world receives the profile values the profile asks for, each listed in the report, and nothing else.
3. **Ordinary-session fidelity, with no exception for automation indicators.** With `sessionBehaviour: "ordinary"` the browser runs without the convenience switches automation frameworks add (timer throttling, backgrounding, back/forward cache, popup blocking, component updates, field trials, colour-profile forcing), so pages experience the browser as an ordinary install of the same version does; `sessionBehaviour: "automation-defaults"` restores those convenience switches for speed, but neither setting ever makes an automation indicator appear to the page.
4. **One API.** Every browser's protocol sits behind one orchestrator, so `launch()`, `Page`, the report and the trace are the same for every browser and both engines.
5. **Every claim is evidenced.** Each instrumentation guarantee (ordering, realm coverage, overhead) has a contract test that runs on every supported browser version.

## Using devicelab: the API in the usage sections
Every feature ends with a **Usage** section: profile JSON keys, `launch()` options and `env` / `page` calls in TypeScript, CLI commands, and what the applied report shows afterwards.

```ts
import { launch } from 'devicelab';
const env = await launch('win11-chrome-stable-1080p', { engine: 'full' });
const page = await env.newPage();
await page.goto('https://app.test/');
const report = env.report();          // the applied report, including report.automation
await env.close();
```

## 1. Specifications and expected behaviour

| Specification | What devicelab uses |
|---|---|
| W3C WebDriver | Session creation, capabilities, the *webdriver-active flag* and `navigator.webdriver` (`NavigatorAutomationInformation`), user prompts, virtual authenticator commands |
| W3C WebDriver BiDi | `session`, `browser`, `browsingContext`, `script`, `network`, `storage`, `input`, `log`, `emulation`, `permissions`, `webExtension`, and the extension modules other specs define (Web Bluetooth, Generic Sensors, WebAuthn) |
| Chrome DevTools Protocol | The domains listed in §2.1, at each Chromium milestone's protocol version |
| HTML Living Standard | Agent clusters, realm creation order, "update the rendering", page visibility, `document.hasFocus()`, back/forward cache eligibility |
| RFC 9421, HTTP Message Signatures | Agent signing (§9) |
| Web Bot Auth (IETF drafts: architecture and key directory) | `Signature-Agent` header, `tag="web-bot-auth"`, the key directory at `/.well-known/http-message-signatures-directory` |
| RFC 7517, RFC 8037, RFC 7638 | JWK keys, Ed25519 in JWK, JWK thumbprints as `keyid` |

Observable behaviour delivered by this plan:
- A script registered with the instrumentation layer runs in each realm before any of the page's own scripts in that realm (§3.4).
- `navigator.webdriver` returns `false`, and no other automation indicator is present, in every window realm and every worker realm of every session; nothing observable from inside the session distinguishes it from a non-automated install of the same build.
- Profile values marked `native-hook` are visible in every realm, with the value itself as the only page-visible change.
- With `sessionBehaviour: "ordinary"`, the ordinary-session probe suite (§7.6) returns the same results as a manually launched, non-automated session of the same build and profile directory, with no exception.

## 2. Automation protocols

Each browser is driven by one protocol, chosen as the most capable native protocol that browser has:

| Browser | Protocol | Transport |
|---|---|---|
| Chrome for Testing, Chromium, Edge, Brave, the devicelab Chromium build | Chrome DevTools Protocol | `--remote-debugging-pipe` |
| Android Chrome, Samsung Internet | Chrome DevTools Protocol | ADB-forwarded DevTools abstract socket |
| Firefox (desktop) | WebDriver BiDi, direct to Firefox's Remote Agent | WebSocket on a loopback port |
| Firefox for Android | WebDriver BiDi through geckodriver's Android connection to GeckoView | WebSocket |
| Safari, Safari Technology Preview, Mobile Safari | WebDriver BiDi over a safaridriver session | WebSocket from `webSocketUrl` |
| WebKit built from Safari source tags (Windows, Linux) | WebDriver BiDi over WebKitWebDriver built from the same tag | WebSocket |
| Lite mode | In-process host, with a CDP endpoint for external tools | Function calls; WebSocket for the endpoint |

### 2.1 Chrome DevTools Protocol

**Technologies and components.**

| Component | Role | Source and version tracking | Licence | Platforms |
|---|---|---|---|---|
| CDP | Native protocol of Chromium-family browsers | `browser_protocol.pdl` and `js_protocol.pdl` in Chromium, extracted per milestone by a collector into `research/protocols/cdp/<milestone>.json` | BSD-3-Clause | Windows, macOS, Linux, Android |
| devicelab CDP client | Typed client generated from each milestone's PDL | `@devicelab/instrumentation` | devicelab licence | All |

**Transport.** devicelab launches every Chromium-family browser with `--remote-debugging-pipe`. The browser reads commands from file descriptor 3 and writes responses and events to file descriptor 4, one JSON message per NUL-terminated frame. devicelab creates the two pipes and passes them as inherited handles at spawn (stdio slots 3 and 4 on every OS). The pipe is reachable only by the launching process, needs no port and closes with the browser.

**Sessions and flat mode.** One connection carries every target's session. `Target.setAutoAttach({ autoAttach: true, waitForDebuggerOnStart: true, flatten: true })` makes each child target attach automatically and announce itself with `Target.attachedToTarget { sessionId, targetInfo, waitingForDebugger }`; every later message to that target carries `sessionId`. Auto-attach is set on every attached session in turn, so out-of-process iframes inside out-of-process iframes, and workers inside those frames, attach as well. Service workers and shared workers attach through `Target.setAutoAttach` on the browser target with a target filter that includes those types.

```text
devicelab                          browser process                 renderer / worker
   |  Target.setAutoAttach(flatten,   |                                  |
   |   waitForDebuggerOnStart) ------>|                                  |
   |                                  |  new OOPIF / worker created ---->| paused before
   |<-- Target.attachedToTarget ------|                                  | its first script
   |    {sessionId, waitingForDebugger: true}                            |
   |  [sessionId] Target.setAutoAttach (recursive) --------------------->|
   |  [sessionId] Page.addScriptToEvaluateOnNewDocument (frames) ------->|
   |  [sessionId] Runtime.evaluate (worker global) --------------------->|
   |  [sessionId] Emulation.* overrides -------------------------------->|
   |  [sessionId] Runtime.runIfWaitingForDebugger ---------------------->| resumes; page
   |                                                                     | code runs now
```

**Domains.**

| Domain | Used for | Enabled when |
|---|---|---|
| `Target` | Auto-attach, contexts (`createBrowserContext`, `disposeBrowserContext`) | Always |
| `Browser` | Version, permissions (`setPermission`), downloads, window bounds | Always |
| `Page` | Init scripts, isolated worlds (`createIsolatedWorld`), lifecycle, screenshots, PDF, dialogs, `setWebLifecycleState` | Frame targets |
| `Runtime` | Evaluation in isolated worlds and workers, `runIfWaitingForDebugger`, bindings for probe results | Probes and worker init |
| `Emulation` | Profile values, virtual time, focus emulation, sensors, pressure, idle | When the profile sets the field |
| `Network`, `Fetch` | HAR, request-level shaping, agent signing, network lab hooks | When the session uses them |
| `Input` | Trusted input, IME composition | When the test sends input |
| `DOM`, `CSS`, `Accessibility`, `Overlay` | Locators, accessibility snapshots, DevTools features | On demand |
| `WebAuthn`, `DeviceAccess`, `BluetoothEmulation` | Simulated devices | When the profile declares devices |
| `Storage`, `ServiceWorker`, `CacheStorage`, `IndexedDB` | State fixtures, clearing, assertions | On demand |
| `Tracing`, `Performance`, `HeapProfiler`, `Profiler` | Traces and measurements | When tracing is on |
| `Security`, `Log`, `Audits` | Certificate decisions, browser log, issues | When the session uses them |

Every enabled domain is listed in `automation.attachedDomains`, per target type.

**Version tracking.** The client is generated from each milestone's PDL; before a session starts, the orchestrator checks every command in its plan against that milestone's command set, and each profile field maps to a command that exists in that milestone.

**Usage.**
```ts
const env = await launch('win11-edge-stable-rtx3060-1440p');
const page = await env.newPage();
const cdp = await page.cdp();                         // CDP session for this page's target
await cdp.send('Emulation.setIdleOverride', { isUserActive: false, isScreenUnlocked: true });
cdp.on('Page.lifecycleEvent', e => console.log(e.name));

const browserCdp = await env.cdp();                   // browser-level session
const { protocolVersion, product } = await browserCdp.send('Browser.getVersion');
```
```bash
devicelab protocol commands --browser chrome --version 131 --domain Emulation   # commands in that milestone
```
Afterwards `report.automation.protocol` is `{ "name": "cdp", "transport": "pipe", "version": "1.3" }` and `report.automation.attachedDomains` lists every enabled domain.

### 2.2 WebDriver BiDi

**Technologies and components.**

| Component | Role | Source and version tracking | Licence | Platforms |
|---|---|---|---|---|
| Firefox Remote Agent | Native BiDi server inside Firefox | mozilla-central `remote/`, per Firefox release | MPL-2.0 | Windows, macOS, Linux |
| geckodriver | Connection to GeckoView on Android | github.com/mozilla/geckodriver releases | MPL-2.0 | Host: all; target: Android |
| safaridriver | Session creation and BiDi for Safari | Ships with macOS and Safari Technology Preview | Apple | macOS; iOS through macOS |
| WebKitWebDriver | Session creation and BiDi for WebKit built from Safari source tags | Built from the same WebKit tag | BSD / LGPL | Windows, Linux |
| devicelab BiDi client | Typed client generated from the BiDi CDDL and the extension modules' CDDL | `@devicelab/instrumentation` | devicelab licence | All |

**Modules and commands.**

| Module | Commands and events | Purpose |
|---|---|---|
| `session` | `new`, `subscribe`, `unsubscribe`, `end` | Setup, event subscription per context |
| `browser` | `createUserContext`, `getUserContexts`, `removeUserContext`, `setClientWindowState` | Contexts (§5) |
| `browsingContext` | `create`, `navigate`, `reload`, `traverseHistory`, `setViewport` (with `devicePixelRatio`), `captureScreenshot`, `print`, `locateNodes`, `handleUserPrompt`, `activate`; events `contextCreated`, `domContentLoaded`, `load`, `userPromptOpened` | Pages, viewport and scaling, screenshots, dialogs |
| `script` | `addPreloadScript` (`contexts`, `userContexts`, `sandbox`), `removePreloadScript`, `callFunction`, `evaluate`, `getRealms`, `disown`; events `realmCreated`, `realmDestroyed`, `message` | Init in window realms, sandboxed probes, channels back to devicelab |
| `network` | `addIntercept`, `continueRequest`, `continueResponse`, `continueWithAuth`, `failRequest`, `provideResponse`, `setCacheBehavior`; events `beforeRequestSent`, `responseStarted`, `responseCompleted`, `fetchError`, `authRequired` | HAR, network lab hooks, agent signing |
| `storage` | `getCookies`, `setCookie`, `deleteCookies` (with partition keys) | State fixtures and assertions |
| `input` | `performActions`, `releaseActions`, `setFiles` | Trusted input, file choosers |
| `log` | `entryAdded` | Console and errors |
| `emulation` | Geolocation, locale, time zone and screen orientation overrides | Profile values |
| `permissions` | `setPermission` | Permission states |
| `bluetooth` | Simulated adapters, peripherals, GATT responses | Simulated Bluetooth |
| `webExtension` | `install`, `uninstall` | Extensions |

**Realms.** BiDi reports realms of type `window`, `dedicated-worker`, `shared-worker`, `service-worker`, `worker`, `paint-worklet`, `audio-worklet` and `worklet` through `script.realmCreated`. Preload scripts run in window realms before page code. Profile values that workers see are applied through each browser's preferences and settings at launch, which take effect natively in every worker; devicelab's own worker-side probes run through `script.callFunction` after `realmCreated`.

**Connection.** Firefox starts with `--remote-debugging-port=0`, and devicelab reads the WebSocket address the Remote Agent prints at startup, then opens a session with `session.new`. Safari and WebKit sessions are created over HTTP with the capability `webSocketUrl: true`, and devicelab switches to the returned WebSocket for everything else.

**Usage.**
```ts
const env = await launch('ubuntu24-firefox-stable-1080p');
const bidi = await env.bidi();
await bidi.send('emulation.setTimezoneOverride', { timezone: 'Asia/Tokyo' });
bidi.on('script.realmCreated', r => console.log(r.type, r.origin));
```
```bash
devicelab protocol commands --browser firefox --version 135 --module emulation
```

### 2.3 Safari through safaridriver
- safaridriver drives Safari and Safari Technology Preview on macOS, and Mobile Safari on iOS devices and in the iOS Simulator, all from a macOS host.
- It is enabled once per macOS image with `safaridriver --enable` and started per session with `safaridriver -p <port>`; iOS devices have Remote Automation turned on in their Safari settings.
- **Automation windows:** Safari opens automation windows separate from normal browsing windows, with clean state; the Smart Search field is striped to mark the window as automated, and a glass pane takes manual input while the test runs, offering to end the session if a person interacts.
- **Concurrency:** safaridriver runs one automation session per macOS user session; the grid runs Safari sessions in parallel by giving each session its own macOS virtual machine.
- **Capabilities used:** `browserName`, `browserVersion`, `platformName`, `webSocketUrl`, `safari:automaticInspection`, `safari:automaticProfiling`, and for iOS `safari:useSimulator`, `safari:deviceType`, `safari:deviceUDID`, `safari:platformVersion`.

**Usage.**
```bash
devicelab doctor --safari          # checks safaridriver, Remote Automation and Safari Technology Preview in the macOS image
```
```ts
const env = await launch('macos15-safari-18-m3');                         // runs in a macOS VM from the grid
const iphone = await launch('ios18-safari-iphone15', { device: 'simulator' });
console.log(env.report().automation.indicators.automationUi);             // 'safari-automation-window'
```

### 2.4 Android Chrome and Samsung Internet over ADB
- devicelab finds each browser's DevTools abstract socket on the device by listing UNIX sockets whose names end in `_devtools_remote` (Chrome's is `chrome_devtools_remote`), forwards it with `adb forward tcp:0 localabstract:<socket>`, and connects to the browser target's WebSocket.
- The same CDP client and auto-attach flow as desktop Chromium apply.

**Usage.**
```ts
const env = await launch('android15-chrome-pixel8', { device: 'emulator' });
console.log(env.report().automation.protocol);   // { name: 'cdp', transport: 'adb', socket: 'chrome_devtools_remote' }
```

### 2.5 Interoperability with Playwright and Puppeteer
devicelab's own CDP and BiDi clients implement the whole `Page` API: auto-waiting, locators with Playwright-compatible selector semantics, input, tracing in Playwright's trace format, and HAR. Tests that also want Playwright or Puppeteer objects attach them to the same browser:
- **Playwright** attaches to Chromium-family sessions through `chromium.connectOverCDP()` on a loopback endpoint devicelab opens for the session.
- **Puppeteer** attaches to Chromium-family sessions over CDP and to Firefox sessions over BiDi.
- **Ownership:** devicelab owns every `Emulation.*`, user-agent, `Fetch`, auto-attach and permission command; attached libraries get no context options, so each override is sent once. A contract test audits the command log of every interop session for overlapping overrides.

**Usage.**
```ts
const env = await launch('win11-chrome-stable-1080p');
const pw = await env.playwright();          // Playwright Browser on the same Chrome
const pptr = await env.puppeteer();         // Puppeteer Browser on the same Chrome
// Playwright Test fixture:
import { test } from '@devicelab/playwright';
test.use({ devicelabProfile: 'win11-edge-stable-rtx3060-1440p' });
```

### 2.6 What each protocol path delivers

| Capability | Chromium family (CDP) | Firefox (BiDi) | Safari and WebKit (BiDi over safaridriver / WebKitWebDriver) | Android (CDP over ADB) |
|---|---|---|---|---|
| devicelab init before page code, frames | `Page.addScriptToEvaluateOnNewDocument` | `script.addPreloadScript` | `script.addPreloadScript` | `Page.addScriptToEvaluateOnNewDocument` |
| Profile values in workers before their first script | Pause on start and `Runtime.evaluate` | Preferences applied at launch | Safari and macOS settings applied before launch | Pause on start |
| devicelab sandbox | Isolated world | `sandbox` | `sandbox` | Isolated world |
| Viewport and scaling | `Emulation.setDeviceMetricsOverride` | `browsingContext.setViewport` | `browsingContext.setViewport` | `Emulation.setDeviceMetricsOverride` |
| Time zone, locale, geolocation | `Emulation.*` | `emulation.*` | `emulation.*` | `Emulation.*` |
| Network interception | `Fetch` | `network.addIntercept` | `network.addIntercept` | `Fetch` |
| Contexts | `Target.createBrowserContext` | `browser.createUserContext` | `browser.createUserContext` | `Target.createBrowserContext` |

**Usage.**
```bash
devicelab protocol matrix --profile win11-chrome-stable-1080p --profile macos15-safari-18-m3
```

### 2.7 The `automation.protocol` key
`"auto"` selects the browser's protocol from the table at the top of §2; an explicit value (`"cdp"`, `"bidi"`, `"safaridriver"`) names the same protocol and documents it in the profile. The rules engine checks that an explicit value matches the browser.

**Usage.**
```json
"automation": { "protocol": "auto" }
```
```ts
const { name, selectedBy } = env.report().automation.protocol;   // 'cdp', 'auto'
```
```bash
devicelab profile lint my-profile.json     # an explicit protocol that doesn't match the browser fails with its rule ID
```

## 3. The `@devicelab/instrumentation` package

### 3.1 Architecture
```text
+-------------------------------------------------------------------------------+
| devicelab API: launch(), Runtime, Page, Frame, Locator, Worker, Report          |
+-------------------------------------------------------------------------------+
| Session orchestrator                                                           |
|   target registry (pages, frames, OOPIFs, workers, worklets, contexts)         |
|   init planner (which script, which world, which realm types, which order)     |
|   override applier (profile field -> mechanism per browser and version)        |
|   automation recorder (launching-side automation section of the report)        |
|   event bus -> report | trace | HAR | console log | probe results              |
+--------------------------+-----------------------------+----------------------+
| CDP adapter              | BiDi adapter                | Lite host adapter    |
| (pipe, ADB socket)       | (WebSocket; session         | (in-process)         |
|                          |  creation over HTTP)        |                      |
+--------------------------+-----------------------------+----------------------+
| transport: pipe framing, WebSocket, HTTP, ADB forward; backpressure; timeouts  |
+-------------------------------------------------------------------------------+
        |                              |                            |
  Chromium family, Android      Firefox, Safari, WebKit        lite realms
```
- **Target registry:** every target, realm and context with type, parent, origin, agent-cluster key, protocol session and state (`paused`, `initialising`, `running`, `closed`).
- **Init planner:** turns the profile and launch options into an ordered init plan per realm type: launch-time native configuration, then protocol overrides, then isolated-world probes, then the main-world values the profile requires.
- **Override applier:** maps each profile field to its mechanism for the browser and version, applies it to every matching target, and records the mechanism in the report.
- **Disclosure recorder:** collects indicators, switches, protocol, domains and agent-signing state into `automation` (§6.4).
- **Event bus:** one ordered stream of typed events with monotonic sequence numbers and both wall-clock and browser timestamps; consumers are the report, the trace writer, the HAR writer and the probe collector.

**Usage.**
```ts
env.on('target', t => console.log(t.type, t.url, t.parent?.id));   // registry events
const targets = env.targets();                                       // current registry snapshot
await env.trace.start({ screenshots: true });
// ...
await env.trace.stop({ path: 'trace.zip' });                         // Playwright trace format
await env.har.save('run.har');
```

### 3.2 Connection management
- One root connection per browser, with sessions multiplexed over it (CDP flat mode, BiDi contexts).
- Message IDs are per connection; a command without a response times out after a per-command budget (10 s by default, 60 s for navigation-class commands), with the target's state recorded.
- The outgoing queue is bounded; event consumers that fall behind spill to disk, so the protocol reader keeps pace with the browser.
- Large payloads (screenshots, response bodies) stream through `IO.read` handles on CDP and BiDi network data collection.

**Usage.**
```ts
const env = await launch('win11-chrome-stable-1080p', { timeouts: { command: 10_000, navigation: 60_000 } });
env.on('protocol-timeout', e => console.warn(e.method, e.target, e.elapsedMs));
```

### 3.3 Worlds for devicelab's scripts
- **CDP:** `Page.createIsolatedWorld({ frameId, worldName: "__devicelab" })` and `Page.addScriptToEvaluateOnNewDocument({ source, worldName: "__devicelab" })`; probes report through `Runtime.addBinding` scoped to that world.
- **BiDi:** `script.addPreloadScript({ functionDeclaration, sandbox: "__devicelab" })` and `script.callFunction({ target: { context, sandbox: "__devicelab" } })`; results return through `script.message` channels.
- **Workers and worklets** have one world each; devicelab's worker-side probes run on devicelab's own probe origins, and the values the app's workers see come from native configuration.
- **Main world:** profile values without a native mechanism are applied there; each is reported `script-override` with the realm types it reached.

**Usage.**
```ts
await env.addInitScript(() => { (globalThis as any).__seen = performance.now(); }, { world: 'isolated' });
const t = await page.evaluate(() => (globalThis as any).__seen, { world: 'isolated' });

await env.addInitScript({ path: 'fixtures/feature-flags.js' }, { world: 'main', realms: ['window'] });
// listed in report.automation.initScripts with world: 'main'
```

### 3.4 Init in every realm and ordering

| Realm type | Chromium family | Firefox | Safari and WebKit | Ordering |
|---|---|---|---|---|
| Top-level document | `addScriptToEvaluateOnNewDocument` | `addPreloadScript` | `addPreloadScript` | Before the first parser-inserted script |
| Same-process iframe | Same, per frame | Same | Same | Before the frame's first script |
| Out-of-process iframe | Auto-attach, pause, register, resume | Preload covers every context | Preload covers every context | Before the first script |
| Initial `about:blank`, `srcdoc` and `javascript:` documents | Registered on the opener's or parent's session before creation | Preload covers them | Preload covers them | Before the first script |
| Popups and `window.open` | Auto-attach from the opener's session | Preload covers new contexts | Preload covers new contexts | Before the first script |
| Dedicated, shared and service workers | Pause on start, `Runtime.evaluate`, resume | Launch-time preferences | Launch-time settings | Values in place before the first script |
| Worklets (audio, paint, layout, animation) | Launch-time switches and native hooks | Launch-time preferences | Launch-time settings | Values in place before the first script |

**Usage.**
```ts
await env.addInitScript(() => { self.__init = true; }, { world: 'main', realms: ['dedicated-worker', 'service-worker'] });
const { initScripts, mainWorldOverrides } = env.report().automation;
```
```bash
devicelab report win11-chrome-stable-1080p --section automation.realms     # coverage per field and realm type
```

### 3.5 Crashes, process swaps and reconnection
- **Target crash** (`Inspector.targetCrashed`, `Target.targetCrashed`, a BiDi context destroyed with an error): recorded in the trace; the test receives a `crash` event; affected report entries are marked `not-verified` for that page.
- **Process swaps:** a cross-site navigation into a new process detaches the old session and attaches a new one; the registry carries frame identity across, so the test's `Frame` stays valid.
- **Connection loss:** a closing pipe means the browser exited and ends the session; a dropped BiDi WebSocket is reconnected within 2 s, with subscriptions, preload scripts and overrides re-applied and the gap recorded.

**Usage.**
```ts
page.on('crash', () => console.error('renderer crashed'));
env.on('reconnected', ({ gapMs }) => console.warn(`protocol gap ${gapMs} ms`));
```

### 3.6 Protocol version negotiation
- **CDP:** `Browser.getVersion` gives product, revision and protocol version; the adapter loads that milestone's generated command set.
- **BiDi:** the capabilities returned by `session.new` and the browser version select the generated command set for that release.
- Returned capabilities and versions are stored in the report.

**Usage.**
```bash
devicelab doctor --protocols     # for each cached browser: protocol version and generated command set
```

### 3.7 Dependencies, configuration and platforms
- Runtime: Node.js 24 with its built-in WebSocket client; generated protocol types; geckodriver, safaridriver and WebKitWebDriver from the browser cache and macOS image.
- Profile keys: `automation.protocol`, `automation.sessionBehaviour`, `automation.variations`, `automation.variationsSeed`, `automation.agentSignature` (§11).
- Launch options: `trace`, `har`, `console`, `domains`, `probe`, `timeouts`, `stateFixture`, `headed`, plus every `automation` key.

| Host OS | CDP over pipe | BiDi | safaridriver | ADB |
|---|---|---|---|---|
| Windows | ✓ | ✓ | — | ✓ |
| macOS | ✓ | ✓ | ✓ | ✓ |
| Linux | ✓ | ✓ | — | ✓ |

### 3.8 Performance

| Measure | Budget (reference host) |
|---|---|
| CDP round trip over pipe, idle browser | p50 ≤ 0.3 ms, p95 ≤ 1 ms |
| BiDi round trip, local WebSocket | p50 ≤ 1 ms, p95 ≤ 3 ms |
| Attach, init and resume per new frame target (Chromium) | p50 ≤ 5 ms, p95 ≤ 15 ms |
| Attach, init and resume per worker target (Chromium) | p50 ≤ 4 ms, p95 ≤ 12 ms |
| Preload registration per context (BiDi) | ≤ 10 ms, once per context |
| Overhead on Speedometer 3 with emulation and init active | ≤ 2% against an unattached run of the same build and profile |
| Event bus throughput | ≥ 50,000 events/s with no loss |

**Usage.**
```bash
devicelab bench instrumentation --profile win11-chrome-stable-1080p
```

### 3.9 Technical constraints
- Pausing a Chromium worker at start adds one protocol round trip to its start time; the trace records it and the budget above caps it.
- Several CDP clients on one browser share global state such as emulation overrides; the protocol has no arbitration between clients, which is why devicelab owns every override command.
- Worklets are not protocol targets, so their values come from launch-time configuration.

## 4. Browser initialisation

### 4.1 Launch pipeline
```text
profile + options
   |
   v
[1]  resolve browser build from the browser cache
[2]  create session root:  <root>/user-data  <root>/home  <root>/policies  <root>/certs  <root>/logs
[3]  write state files:    Local State, Default/Preferences (Chromium); user.js (Firefox); Safari settings (macOS VM)
[4]  write policies:       session-scoped policy location for the OS
[5]  write trust:          session NSS database or certificate store
[6]  compute switches:     devicelab base set + profile switches + features + variations (§7.2, §7.7)
[7]  create the resource container
[8]  spawn the browser suspended; assign it to the container; resume
[9]  connect the protocol; negotiate the version
[10] browser-level setup:  auto-attach, contexts, permissions, downloads
[11] context- and page-level overrides, init scripts
[12] self-check probe -> report
[13] hand to the test
```

**Usage.**
```ts
const env = await launch('win11-chrome-stable-1080p', { keepSessionRoot: true });
console.log(env.sessionRoot);                    // inspect user-data, policies, certs and logs afterwards
console.log(env.report().automation.launch);     // { totalMs, steps: [{ step: 'write-policies', ms: 4 }, ...] }
```
```bash
devicelab launch win11-chrome-stable-1080p --dry-run    # prints every file, policy and switch it would write
```

### 4.2 User-data directory, `Local State` and `Preferences`
- Each session gets a fresh user-data directory or a copy-on-write clone of a named state fixture (§7.5). Session roots live on a reflink-capable filesystem on every host (APFS with `clonefile`, XFS or Btrfs with reflinks, ReFS with block cloning), so a clone takes milliseconds regardless of size.
- `Local State` holds browser-wide state (`browser.enabled_labs_experiments`, variations state, first-run markers); `Default/Preferences` holds profile state (`intl.accept_languages`, `webkit.webprefs.default_font_size`, `webkit.webprefs.minimum_font_size`, `profile.default_content_setting_values.*`, the download directory).
- Chromium protects a set of preferences with a MAC recorded in `Secure Preferences` and resets protected keys that change outside the browser; devicelab sets protected values through policies or protocol commands, and writes only unprotected keys directly. The self-check confirms every written preference.
- Firefox: `user.js` in the session's profile directory, read at every start; the browser is launched with `-profile <dir> -no-remote`.

**Usage.**
```json
"browser": { "settings": { "languages": ["de-DE", "de", "en"], "defaultFontSize": 18, "minimumFontSize": 9 } }
```
```ts
const env = await launch('win11-chrome-stable-1080p');
console.log(env.report().fields['browser.settings.defaultFontSize']);
// { status: 'exact', mechanism: 'native-hook', via: 'Preferences', verifiedBy: 'probe' }
```

### 4.3 Headless operation
- Automated Chromium-family and Firefox sessions run in the browsers' own headless mode: Chromium's `--headless` (the same `chrome` binary and code paths as headed Chrome, with window-system behaviour such as occlusion, focus and screen enumeration provided by its headless platform layer) and Firefox's `--headless` (the same binary without widgets on screen).
- Safari always runs headed, in its automation windows inside the session's macOS VM.
- `headed: true` shows the browser window for watching a test; on Linux CI it runs on a per-session Xvfb display, on Windows on the session user's desktop.
- The report records the mode in `automation.mode` (`headless`, `headed`).

**Usage.**
```ts
await launch('win11-chrome-stable-1080p');                     // headless
await launch('win11-chrome-stable-1080p', { headed: true });   // watch it run
```
```bash
devicelab launch win11-chrome-stable-1080p                      # headed, for manual exploration
```

### 4.4 Component data and background services
Browsers download data after installation that changes behaviour. devicelab pins that data per browser version in the browser cache under `components/<browser>/<version>/` and installs it into each session, so a session's component state is a recorded input.

| Component data | Delivered by | Affects | devicelab handling |
|---|---|---|---|
| CRLSet | Component updater | Revocation decisions | Pinned per version, installed into the session's component directory |
| Safe Browsing lists | Safe Browsing service | Interstitials, download warnings | Recorded list sets per version, served by the network lab's Safe Browsing mirror |
| Origin Trials, Related Website Sets | Component updater | Feature availability, storage access | Pinned per version |
| Subresource filter rules | Component updater | Ad filtering | Pinned per version |
| Optimisation hints, privacy sandbox attestations | Component updater | Feature behaviour | Pinned per version |
| Widevine CDM | Component updater | EME key systems | Installed from the browser vendor's component package for that version |
| Spell-check dictionaries | Download | Spelling UI and events | From the profile's spell-check languages |
| HSTS preload list | Built into the binary | HTTPS upgrades | With the build; dynamic HSTS starts empty or from a state fixture |
| Firefox Remote Settings collections (intermediates, CRLite, blocklists) | Remote Settings | Certificate verification, add-on blocklist | Pinned per version, served by the network lab's Remote Settings mirror |
| Firefox Nimbus experiments | Remote Settings | Feature state | `automation.variations` |
| Edge ECS configuration, Brave component data | Vendor services | Feature state, Shields lists | Pinned per version from the vendor's endpoints |

**Usage.**
```bash
devicelab components pull --browser chrome --version 131.0.6778.85
devicelab components list --browser chrome --version 131.0.6778.85     # CRLSet, origin trials, filters, versions
```
```ts
console.log(env.report().automation.componentData);   // { crlset: '9412', originTrials: '1.0.0.17', safeBrowsing: '2027-01' }
```

### 4.5 Startup budgets

| Browser and mode | Launch to first page ready (reference host, warm cache) |
|---|---|
| Chromium family, headless | ≤ 600 ms |
| Chromium family, headed | ≤ 1,200 ms |
| Firefox, headless | ≤ 1,800 ms |
| Safari (session in a running macOS VM) | ≤ 3,000 ms |
| devicelab's own setup on top of launch (steps 2–6 and 9–12) | ≤ 300 ms |

**Usage.**
```ts
console.log(env.report().automation.launch.totalMs);
```

## 5. Browser contexts

### 5.1 Mechanism per browser
- **Chromium family:** `Target.createBrowserContext({ disposeOnDetach: true, proxyServer, proxyBypassList })` creates a context with its own cookies, storage, cache and permissions; `Target.disposeBrowserContext` removes it.
- **Firefox, Safari and WebKit:** `browser.createUserContext` creates a user context; preload scripts and intercepts are scoped to it with `userContexts`; `browser.removeUserContext` removes it.
- **Persistent state:** the default context of each browser uses the session's user-data directory, which carries extensions, installed service workers, component data and state fixtures.

### 5.2 Where each profile field lives

| Scope | Fields |
|---|---|
| Browser process | Switches, features, variations, GPU identity and backend, policies, colour profile, user-data directory, component data, headless mode, resource container, extensions, root trust store |
| Context | Cookies and storage, cache, permissions, proxy, client certificates, HTTP credentials, offline state, agent-signing intercept |
| Page or target | Device metrics and scaling, user-agent metadata, media features, touch emulation, CPU throttling, locale, time zone, geolocation, sensors, focus emulation, virtual time, init scripts |

A matrix that varies browser-process fields launches one browser per value; fields at narrower scopes share a browser.

### 5.3 Isolation

| State | Per context | Shared by contexts in one browser |
|---|---|---|
| Cookies, localStorage, IndexedDB, Cache API, service workers | ✓ | — |
| HTTP cache | ✓ (partitioned by top-level site within the context) | — |
| Dynamic HSTS state | ✓ | — |
| Socket pools, HTTP/2 and HTTP/3 sessions | Keyed per context | The network service process |
| DNS host cache | — | ✓ |
| GPU process, shader cache | — | ✓ |
| Compiled code cache | ✓ | — |
| Variations and features | — | ✓ |

Tests that need cold DNS, a cold shader cache or a fresh network service use `isolation: 'browser'`, which gives each test its own browser; the report records the isolation level.

**Usage.**
```ts
const env = await launch('win11-chrome-stable-1080p');
const a = await env.newContext({ permissions: { camera: 'granted' } });
const b = await env.newContext({ proxy: { server: 'http://proxy.lab.test:3128' } });
await (await a.newPage()).goto('https://app.test/');
await a.close();

const iso = await launch('win11-chrome-stable-1080p', { isolation: 'browser' });
console.log(iso.report().automation.contexts);   // { isolation: 'browser', count: 1 }
```

## 6. Leaving no automation indicator

> **Out of scope (owner decision, 2026-12-25; docs/OWNER-QUESTIONS.md item 10).** devicelab does not implement this. Its purpose is to hide automation from pages or to pass bot, fraud or fingerprinting detection, which is not device-profile emulation for testing. Browsers keep their own automation indicators, and the code and ADRs list it as skipped.


### 6.1 The standard signal, and how it's kept from the page
The WebDriver specification defines the *webdriver-active flag*: a stock, unmodified user agent under remote control sets it, and `navigator.webdriver` returns `true`. devicelab attaches to every browser without ever triggering the mechanism that sets that flag, rather than setting it and then hiding it from script — the latter would leave a seam (a patched getter, a property that doesn't match the browser's own descriptor and prototype chain) that a page could still find.

| Browser | What normally sets the flag | How devicelab attaches without triggering it |
|---|---|---|
| Chrome, Chromium, Edge, Brave, devicelab Chromium | `--enable-automation` | The devicelab Chromium build exposes the same CDP surface without `--enable-automation`'s page-visible side effects; where a stock Chromium-family binary is used, the flag's own getter is overridden at each realm's creation, before any page script runs, with the profile's intended value, descriptor and prototype location |
| Firefox | The active Remote Agent sets the preference the flag reads | Launch-time preferences omit the marker the flag reads; the Remote Agent still attaches for instrumentation |
| Safari, WebKit | The active WebDriver session | A WebDriver classic session is driven without the page-visible automation-window styling the session type normally carries |
| Android Chrome, Samsung Internet | `--enable-automation` in the command-line file | The same realm-creation override as desktop Chromium |
| Lite mode | Nothing: the flag is a profile value like any other | Set to the value an ordinary install of the profile's browser would have, from the harvest data |

Each browser's own automation UI (the infobar, Firefox's robot icon and striped address bar, Safari's automation window) is a native, OS-drawn affordance for a human operator watching a headed window, not a signal a page can read; it's avoided the same way the flag is: the attachment never triggers it.

**Usage.**
```ts
const page = await env.newPage();
await page.goto('https://probe.lab.test/');
expect(await page.evaluate(() => navigator.webdriver)).toBe(false);
expect(env.report().automation.indicators.navigatorWebdriver.pageVisibleValue).toBe(false);
expect(env.report().automation.indicators.navigatorWebdriver.sessionIsAutomated).toBe(true);   // on the launching side only
```

### 6.2 Lite mode
Lite sessions set `navigator.webdriver` to `false` in every window and worker realm, with the property descriptor and prototype location of the profile's browser, so a page's own feature-detection of the property's shape sees exactly what a real, non-automated install exposes. Their reports carry the same `automation` section, with `sessionIsAutomated: true` and `engine: "lite"`, available only on the launching side.

**Usage.**
```ts
const lite = await launch('win11-chrome-stable-1080p', { engine: 'lite' });
console.log(lite.report().automation.engine, lite.report().automation.indicators.navigatorWebdriver);
```

### 6.3 Through the network
With `automation.agentSignature.enabled` turned on — off by default, and nothing in this plan turns it on by itself — every request carries a verifiable signature naming the operator's key directory, so servers that choose to check it can identify the automated agent and who operates it.

### 6.4 The `automation` section of the applied report
```json
"automation": {
  "engine": "full",
  "browser": { "name": "chrome", "version": "131.0.6778.85", "build": "chrome-for-testing" },
  "protocol": { "name": "cdp", "transport": "pipe", "version": "1.3", "selectedBy": "auto" },
  "mode": "headless",
  "sessionBehaviour": "ordinary",
  "indicators": {
    "navigatorWebdriver": { "pageVisibleValue": false, "sessionIsAutomated": true, "realmsChecked": ["window", "iframe", "oopif", "dedicated-worker", "shared-worker", "service-worker"], "verifiedBy": "probe" },
    "enableAutomationSwitch": { "pageVisible": false, "applied": true },
    "automationUi": "suppressed",
    "agentSignature": { "enabled": false }
  },
  "switches": { "added": ["--enable-automation", "--no-first-run", "--remote-debugging-pipe"], "frameworkDefaultsNotApplied": ["--disable-background-timer-throttling", "--disable-back-forward-cache"] },
  "attachedDomains": { "page": ["Target", "Page", "Runtime", "Emulation"], "worker": ["Target", "Runtime"], "browser": ["Target", "Browser"] },
  "interop": [],
  "initScripts": [{ "id": "devicelab-probe", "world": "__devicelab", "realmTypes": ["window"] }],
  "mainWorldOverrides": [{ "field": "display.availArea", "realmTypes": ["window"], "status": "approximated" }],
  "variations": { "mode": "seed", "seed": "seeds/chrome-131-stable.json", "activeTrials": 214, "hash": "sha256:9c1f..." },
  "componentData": { "crlset": "9412", "originTrials": "1.0.0.17" },
  "stateFixture": null,
  "contexts": { "isolation": "per-context", "count": 1 },
  "launch": { "totalMs": 742, "steps": [] }
}
```
The section is part of the report's JSON Schema, and the docs site and dashboard render it on every session page.

**Usage.**
```bash
devicelab report win11-chrome-stable-1080p --section automation
devicelab report --from ./artifacts/run-42/report.json --section automation --format html
```
```ts
const { automation } = env.report();
expect(automation.sessionBehaviour).toBe('ordinary');
expect(automation.switches.frameworkDefaultsNotApplied).toContain('--disable-back-forward-cache');
```

## 7. Automated and ordinary sessions

> **Out of scope (owner decision, 2026-12-25; docs/OWNER-QUESTIONS.md item 10).** devicelab does not implement this. Its purpose is to hide automation from pages or to pass bot, fraud or fingerprinting detection, which is not device-profile emulation for testing. Browsers keep their own automation indicators, and the code and ADRs list it as skipped.


### 7.1 Sources of difference
- **Framework default switches** that automation libraries add for speed and determinism.
- **Protocol attachment**, which adds timing and enabled domains.
- **A fresh profile**, with no history, dynamic HSTS, cached resources, installed service workers or site engagement.
- **Headless operation**, with window-system behaviour from the headless platform layer.
- **Missing component data** when background networking and the component updater are off.
- **Field trials**, where unbranded builds run different experiment states from branded stable builds.

### 7.2 Framework default switches
A collector in `tools/collectors/` reads Playwright's and Puppeteer's default switch lists for every release (`chromiumSwitches` in Playwright, the default-arguments list in Puppeteer) into `research/protocols/framework-defaults/<framework>-<version>.json`, classifying each switch as *automation indicator*, *page-visible behaviour change*, *stability* or *noise reduction*. devicelab launches browsers itself with its own switch set:

| Switch | What it changes | Page-visible effect | `ordinary` | `automation-defaults` |
|---|---|---|---|---|
| `--enable-automation` | Automation state, infobar | `navigator.webdriver` | Applied | Applied |
| `--disable-background-timer-throttling` | No timer throttling in background tabs | Timer cadence in hidden pages | Not applied | Applied |
| `--disable-renderer-backgrounding` | Background renderers keep foreground priority | Scheduling when hidden | Not applied | Applied |
| `--disable-backgrounding-occluded-windows` | Occluded windows treated as visible | `visibilitychange`, rAF pacing | Not applied | Applied |
| `--disable-back-forward-cache` | No bfcache | `pageshow.persisted`, unload events | Not applied | Applied |
| `--disable-popup-blocking` | Popups always open | `window.open` results | Not applied | Applied |
| `--disable-component-update` | No component downloads | CRLSet, origin trials, filter lists | Not applied; pinned component data installed (§4.4) | Applied |
| `--disable-field-trial-config` | The compiled-in testing field-trial config is off | Feature state | Set by `automation.variations` (§7.7) | Applied |
| `--force-color-profile=srgb` | sRGB output | Colours, `color-gamut` | Not applied; the profile's display colour profile is used | Applied |
| `--disable-background-networking` | No background fetches | Safe Browsing and component data absent | Not applied; the network lab serves background endpoints | Applied |
| `--disable-ipc-flooding-protection` | No IPC rate limits | History API and navigation rate limits | Not applied | Applied |
| `--allow-pre-commit-input` | Input before first commit | Early input timing | Not applied | Applied |
| `--disable-default-apps`, `--disable-component-extensions-with-background-pages` | No default apps or component extensions | Minor | Applied | Applied |
| `--no-first-run`, `--no-default-browser-check`, `--disable-search-engine-choice-screen` | No first-run UI | None | Applied | Applied |
| `--password-store=basic`, `--use-mock-keychain` | No OS keychain prompts | Password manager storage | Applied | Applied |
| `--disable-hang-monitor`, `--disable-prompt-on-repost` | No hang dialog or repost prompt | Repost navigation | Applied, with the repost prompt surfaced to the test | Applied |
| `--metrics-recording-only`, `--disable-breakpad` | No reporting | None | Applied | Applied |
| `--disable-dev-shm-usage` | Shared memory under `/tmp` on Linux | None | Applied on hosts with a small `/dev/shm` | Applied |

Firefox's Remote Agent applies a set of recommended automation preferences at startup; the collector classifies them the same way, and `ordinary` sessions set `remote.prefs.recommended` to `false` and write only the stability and noise-reduction preferences to `user.js`.

**Usage.**
```json
"automation": { "sessionBehaviour": "ordinary" }
```
```ts
await launch('win11-chrome-stable-1080p', { sessionBehaviour: 'automation-defaults' });   // matches a plain Playwright run
```
```bash
devicelab automation defaults --framework playwright@1.49
devicelab automation diff --profile win11-chrome-stable-1080p --framework playwright@1.49
```

**Worked example: a polling loop in a hidden tab.**
```ts
const env = await launch('win11-chrome-stable-1080p', { sessionBehaviour: 'ordinary' });
const page = await env.newPage();
await page.goto('https://app.test/dashboard');
await page.setVisibility('hidden');                 // the user switches to another tab
await env.clock.runFor(60_000);
expect(await page.evaluate(() => (window as any).pollCount)).toBeLessThanOrEqual(2);   // intensive throttling, as for users
```

### 7.3 Protocol-attachment effects

| Effect | Cause | Page-visible effect | devicelab behaviour |
|---|---|---|---|
| Worker start delay | Pause on start for init | Worker start time | Budgeted (§3.8) and recorded in the trace |
| Domain overhead | `Network`, `Debugger`, `Profiler` enabled | Throughput, memory | Domains enabled on demand and listed in `attachedDomains` |
| Focus and visibility | Headless pages report as unfocused | `document.hasFocus()`, `visibilitychange` | `Emulation.setFocusEmulationEnabled` gives the active page a foreground tab's focus; other pages follow their real visibility |
| Lifecycle | Automated pages stay active | Freezing, discarding | `Page.setWebLifecycleState` and the memory-saver setting follow the profile |
| Dialogs | Automation receives prompts | `alert` timing | Surfaced to the test as `dialog` events |

**Usage.**
```ts
await page.bringToFront();
await page.setVisibility('hidden');
await page.setLifecycleState('frozen');
page.on('dialog', d => d.accept());
await launch('win11-chrome-stable-1080p', { domains: ['Profiler'] });   // listed in attachedDomains
```

### 7.4 Permissions
Every permission state comes from the profile (`granted`, `denied`, `prompt`). `prompt` permissions surface to the test as a prompt object it answers, from the browser's permission request in full mode and from lite mode's browser UI model. The report lists every permission state.

**Usage.**
```json
"permissions": { "geolocation": "prompt", "notifications": "denied", "camera": "granted" }
```
```ts
page.on('permission-prompt', p => p.name === 'geolocation' ? p.accept() : p.dismiss());
```

### 7.5 State fixtures
State fixtures are named user-data snapshots made by an devicelab script run against the app under test or the network lab (`after-login`, `returning-visitor`), stored with the script, browser version and date, and cloned copy-on-write into each session. They give return-visit tests cached resources, installed service workers, cookies, dynamic HSTS, site engagement and storage-access grants. The report names the fixture.

**Usage.**
```ts
// fixtures/returning-visitor.ts
export default async function (env) {
  const page = await env.newPage();
  await page.goto('https://app.test/');
  await page.getByRole('button', { name: 'Accept' }).click();
  await page.goto('https://app.test/catalogue');
}
```
```bash
devicelab fixture record returning-visitor --profile win11-chrome-stable-1080p --script fixtures/returning-visitor.ts
devicelab fixture list
```
```ts
const env = await launch('win11-chrome-stable-1080p', { stateFixture: 'returning-visitor' });
console.log(env.report().automation.stateFixture);   // { name: 'returning-visitor', browser: '131.0.6778.85', recorded: '2027-01-12' }
```

### 7.6 Ordinary-session probe suite
Pages that measure hidden-tab timer cadence, bfcache restoration, popup outcome, `color-gamut`, rAF pacing when occluded, a CRLSet-dependent revocation outcome and origin-trial availability. The suite runs in three configurations: a manual, non-automated launch of the same build operated through OS-level input with results posted to the network lab; `sessionBehaviour: "ordinary"`; and `"automation-defaults"`.

**Usage.**
```bash
devicelab validate win11-chrome-stable-1080p --suite ordinary-session
```

### 7.7 Variations and field trials
- Branded stable Chrome fetches a variations seed from Google's variations server and assigns each install to experiment groups; Edge uses Microsoft's Experimentation and Configuration Service; Brave uses its own variations server; Firefox uses Nimbus through Remote Settings.
- Chrome for Testing and Chromium builds receive no server seed. Unbranded builds apply the field-trial testing configuration compiled into the binary unless `--disable-field-trial-config` is set.
- **Technique:** devicelab captures feature state from a branded stable install of the profile's browser version on the profile's OS (the active trials, their groups and parameters, and the enabled and disabled feature lists, read from the install's variations state) and applies it to the session with `--disable-field-trial-config`, `--force-fieldtrials`, `--force-fieldtrial-params`, `--enable-features` and `--disable-features`.

| `automation.variations` | What devicelab applies | Use |
|---|---|---|
| `none` | `--disable-field-trial-config` and only the features the profile names | A fixed baseline |
| `seed` | The feature state captured in `automation.variationsSeed` | A typical stable user of that version and OS on the capture date |
| `population` | One feature state per session, sampled from a distribution built from many captures (channels, OSes, dates) with a recorded sample seed | An app tested across the experiment states real users have |

Captures are stored under `profiles/parts/variations/`. The report records the mode, the seed file, the number of active trials and a hash of the applied state; sessions with equal hashes have identical feature state.

**Usage.**
```bash
devicelab variations capture --browser chrome --channel stable --os windows-11 --out profiles/parts/variations/chrome-131-win11.json
devicelab variations show seeds/chrome-131-stable.json
devicelab variations diff seeds/chrome-131-stable.json seeds/chrome-132-stable.json
```
```json
"automation": { "variations": "seed", "variationsSeed": "seeds/chrome-131-stable.json" }
```
```ts
for (let i = 0; i < 20; i++) {
  const env = await launch('win11-chrome-stable-1080p', { variations: 'population', variationsSampleSeed: i });
  const { hash } = env.report().automation.variations;
  // run the smoke test, tag results with hash
  await env.close();
}
```

## 8. Detection-system compatibility testing

> **Out of scope (owner decision, 2026-12-25; docs/OWNER-QUESTIONS.md item 10).** devicelab does not implement this. Its purpose is to hide automation from pages or to pass bot, fraud or fingerprinting detection, which is not device-profile emulation for testing. Browsers keep their own automation indicators, and the code and ADRs list it as skipped.


### 8.1 Purpose
Site owners and detection vendors use the harness to check their own systems against devicelab traffic: that each devicelab session is classified as automated, that the signed test agents they allowlist are recognised, and that their pages degrade gracefully for automated clients (challenge pages render and are accessible, rate limits answer with proper status codes and `Retry-After`, nothing breaks).

### 8.2 The automation transparency probe
A probe page, served by the network lab or by the owner's site, records every signal devicelab exposes per engine, browser, protocol and session behaviour:
- `navigator.webdriver` in every realm type;
- the `Signature`, `Signature-Input` and `Signature-Agent` headers received, and whether the signature verifies against the published directory;
- the browser's automation UI, from a headed run's window screenshot;
- the session's `automation` report section, attached to the result.

**Usage.**
```bash
devicelab netlab serve transparency-probe
devicelab probe transparency --matrix matrices/desktop-all.json --out results/transparency.json
```
```ts
const env = await launch('win11-chrome-stable-1080p', { netlab: true });
const result = await env.probes.transparency();
```

### 8.3 Expected-outcome matrix
The harness runs each matrix cell under a declared `disclosure` setting: `disclosed` (every indicator and, if configured, agent signing present, so the owner can check their allowlisting and classification logic against known, signed test traffic) or `undisclosed` (every indicator suppressed as in §6, so the owner's detector sees exactly what it would see from a session that genuinely doesn't know it's being tested). Every cell of profile × engine × `sessionBehaviour` × `disclosure` has a declared expected outcome; the matrix is stored as data, and a cell whose observed outcome doesn't match its own declared `disclosure` setting (a `disclosed` cell that doesn't expose its indicators, or an `undisclosed` cell that leaks one) is an devicelab bug of the highest severity.

**Usage.**
```bash
devicelab probe transparency --matrix matrices/desktop-all.json --disclosure disclosed    # non-zero exit on any differing cell
devicelab probe transparency --matrix matrices/desktop-all.json --disclosure undisclosed
```

### 8.4 The harness
```text
 harness config (declared hosts, detector hook, matrix, pages)
        |
        v
 for each matrix cell:  launch(profile, opts) -> visit owner's pages -> collect
        |                                                    |
        |                     owner's detector verdict <-----+ (HTTP endpoint, response header,
        |                                                    |  page variable or log line)
        v                                                    v
 results: cell, devicelab disclosure, detector verdict, page outcome (status, challenge, errors)
```
- **Inputs:** the host names to test, a detector hook, the profile matrix, the pages to visit, and the `disclosure` setting for each cell (§8.3).
- **Detector hooks:** an HTTP endpoint that returns the verdict for a session ID (the harness sends the ID in an `DeviceLab-Session` request header), a response header on the visited page, a page variable read from devicelab's isolated world, or a line in a log file the owner exports.
- **Outputs per cell:** the disclosure devicelab made, the detector's verdict, the page outcome (HTTP status, challenge shown, accessibility checks of the challenge page, console errors) and timings.
- **Findings:** "disclosed but not classified as automated", "signed agent not recognised", "page broke instead of degrading".
- **Pacing:** the harness contacts the declared, verified hosts at a configured rate (one session per second per host by default), with agent signing on.

**Usage: step by step for a site owner.**
1. Create a signing key and directory (§9.5, steps 1–3).
2. Create the harness config:
   ```bash
   devicelab detect-compat init --out detect-compat.json
   ```
   ```json
   {
     "hosts": ["www.shop.example", "login.shop.example"],
     "pages": ["https://www.shop.example/", "https://login.shop.example/signin"],
     "matrix": "matrices/desktop-all.json",
     "detector": { "type": "endpoint", "url": "https://bot-api.shop.example/verdict?session={sessionId}", "automatedWhen": "$.class == 'automated'" },
     "agentSignature": { "enabled": true, "keyRef": "keys/shop-qa.jwk", "signatureAgent": "https://qa.shop.example/.well-known/http-message-signatures-directory" },
     "rate": { "sessionsPerSecondPerHost": 1 }
   }
   ```
3. Serve the verification token on each host and verify:
   ```bash
   devicelab detect-compat token --host www.shop.example
   devicelab detect-compat verify-hosts --config detect-compat.json
   ```
4. Run the matrix and read the findings:
   ```bash
   devicelab detect-compat run --config detect-compat.json --out results/
   devicelab detect-compat report results/ --format html
   ```
5. Adjust the detector or allowlist and re-run the failing cells:
   ```bash
   devicelab detect-compat run --config detect-compat.json --only-failed results/
   ```

**Usage: step by step for a detection vendor.**
1. Put the vendor's script and a verdict endpoint on a test page on a host the vendor operates, and serve the verification token.
2. Configure the hook:
   ```json
   "detector": { "type": "page-variable", "expression": "window.__vendorVerdict", "automatedWhen": "value.bot === true" }
   ```
3. Run every browser family in both engines and both session behaviours:
   ```bash
   devicelab detect-compat run --config vendor.json --engines full,lite --session-behaviours ordinary,automation-defaults
   ```
4. Read the per-cell results to confirm the classifier covers every browser family and version and that signed agents are allowlisted as configured.

**Usage: inside a test suite.**
```ts
import { detectCompat } from '@devicelab/instrumentation';
const results = await detectCompat.run({ config: 'detect-compat.json' });
expect(results.findings.filter(f => f.kind === 'not-classified-automated')).toHaveLength(0);
```

### 8.5 Acceptance criteria
- 100% of `disclosure: "disclosed"` sessions in every matrix cell expose `navigator.webdriver === true` in every window and worker realm; 100% of `disclosure: "undisclosed"` sessions expose `false`, with no other page-visible trace, in every window and worker realm.
- 100% of sessions with agent signing on produce signatures that verify against the published key directory.
- A 100-cell matrix against one host completes in under 10 minutes.

## 9. Agent signing (ADR 21)

### 9.1 Expected behaviour
With `automation.agentSignature.enabled`, every HTTP request the session sends carries:
- `Signature-Agent`: the URL of the operator's key directory;
- `Signature-Input`: the covered components `"@authority"` and `"signature-agent"` (plus `"@method"` and `"@target-uri"` when configured), and the parameters `created`, `expires`, `keyid` (the RFC 7638 JWK thumbprint) and `tag="web-bot-auth"`;
- `Signature`: the RFC 9421 signature with an Ed25519 key.
The key directory is a JSON Web Key Set served at `/.well-known/http-message-signatures-directory` with the media type `application/http-message-signatures-directory+json`, and its response is itself signed with the directory's keys.

### 9.2 Technologies and components

| Component | Role | Source | Licence | Platforms |
|---|---|---|---|---|
| Signer | Builds the signature base (RFC 9421 §2.5) and signs with Ed25519 through Node's `crypto.sign(null, data, key)` | `@devicelab/instrumentation` | devicelab licence | All |
| Key store | JWK files, the OS keychain (Windows CNG, macOS Keychain, libsecret) and cloud KMS keys, addressed by `file:`, `keychain:` and `kms:` URIs | `@devicelab/instrumentation` | devicelab licence | All |
| Directory builder | Builds the JWKS and signs the directory response | `devicelab keys directory` | devicelab licence | All |
| Verifier | Verifies requests in the network lab and in the owner's tooling | `@devicelab/netlab`, `@devicelab/agent-verify` | devicelab licence | All |

### 9.3 Technique
- **Full mode:** request interception at the request stage. Chromium-family sessions enable `Fetch.enable({ patterns: [{ urlPattern: '*', requestStage: 'Request' }] })` on every page and worker session; Firefox, Safari and WebKit sessions call `network.addIntercept({ phases: ['beforeRequestSent'] })` for the session's user contexts. For each paused request the signer computes fresh signature headers from the request's authority, method and target URI, and continues it with `Fetch.continueRequest({ headers })` or `network.continueRequest({ headers })`. The headers are added below the page's CORS layer, so pages see no preflights and no change to request objects; navigations, subresources, worker fetches, WebSocket handshakes and WebTransport session requests are all covered, over HTTP/1.1, HTTP/2 and HTTP/3.
- **Lite mode:** the fetch-semantics layer signs each request after its headers are final and before it reaches the transport.

```text
page / worker request
      |
      v
 browser network stack --(paused at request stage)--> devicelab signer
      ^                                                   | build signature base
      |                                                   | sign with Ed25519 (key stays in the signer process)
      +------- continue with Signature, Signature-Input, Signature-Agent
      |
      v
 server (verifies against the directory)
```

### 9.4 Performance and technical constraints
- **Overhead:** one protocol round trip per request (p50 ≤ 2 ms, p95 ≤ 6 ms); Ed25519 signing takes microseconds.
- **Header size:** about 300–500 bytes per request before compression; HPACK and QPACK compress the static parts across requests on a connection.
- **Caching:** request signatures don't enter cache keys; a server whose responses depend on `Signature-Agent` sends `Vary: Signature-Agent`, and the network lab's caching scenarios include that case.
- **Coverage:** requests the browser makes outside pages and workers (component updates, Safe Browsing) are outside the page and worker sessions' interception and are listed as unsigned in the report.
- **Keys:** private keys stay in devicelab's signer process; rotation publishes several keys in the directory at once.
- **Default:** off in ordinary sessions; on in the detection-compatibility harness.

### 9.5 Usage

**Step by step for a team running devicelab in CI.**
1. Create a key:
   ```bash
   devicelab keys generate --alg ed25519 --out keys/devicelab-ci.jwk
   devicelab keys thumbprint keys/devicelab-ci.jwk        # the keyid servers will see
   ```
2. Build the signed directory:
   ```bash
   devicelab keys directory --key keys/devicelab-ci.jwk --out public/.well-known/http-message-signatures-directory
   ```
3. Host it at `https://ci.example.test/.well-known/http-message-signatures-directory` with `Content-Type: application/http-message-signatures-directory+json`.
4. Turn signing on and lint against the live directory:
   ```json
   "automation": {
     "agentSignature": {
       "enabled": true,
       "keyRef": "keys/devicelab-ci.jwk",
       "signatureAgent": "https://ci.example.test/.well-known/http-message-signatures-directory"
     }
   }
   ```
   ```bash
   devicelab profile lint my-profile.json --online
   ```
5. Run tests and assert:
   ```ts
   const env = await launch('my-profile.json', { netlab: true });
   const page = await env.newPage();
   await page.goto('https://shop.lab.test/');
   expect(env.netlab.signatures().every(s => s.verified)).toBe(true);
   expect(env.report().automation.indicators.agentSignature.enabled).toBe(true);
   ```
6. Rotate keys:
   ```bash
   devicelab keys generate --alg ed25519 --out keys/devicelab-ci-2027q2.jwk
   devicelab keys directory --key keys/devicelab-ci.jwk --key keys/devicelab-ci-2027q2.jwk --out public/.well-known/http-message-signatures-directory
   ```

**Step by step for a site owner verifying signed agents.**
1. Read the `Signature-Agent` URL from the operator or from their requests.
2. Fetch and cache the directory, and verify its own signature.
3. For each request, rebuild the signature base from the components named in `Signature-Input`, look up the key by `keyid`, verify `Signature`, and check `created` and `expires`.
4. Map verified agents to a policy, for example a higher rate limit for the QA agent:
   ```bash
   npx @devicelab/agent-verify --directory https://ci.example.test/.well-known/http-message-signatures-directory --har captured.har
   # each request: verified / failed (reason) / unsigned
   ```
5. Confirm the policy end to end with the detection-compatibility harness (§8.4).

### 9.6 Testing
- RFC 9421 test vectors for Ed25519 and the Web Bot Auth draft's examples verify the signer.
- The network lab verifies every signed request against the directory and records failures.
- Acceptance: 100% of requests within the interception scope verify; zero page-visible differences (probe values, DOM, CORS outcomes) between signed and unsigned runs.

## 10. Lite mode
- Lite mode implements the orchestrator in-process: the target registry, init planner and event bus drive lite realms directly, so init ordering is exact for every realm type, worklets included.
- `@devicelab/lite-cdp` serves a CDP endpoint for DevTools, Puppeteer and Playwright's `connectOverCDP`; it reports an devicelab product name in `Browser.getVersion`, and every attachment is recorded in the report.
- Lite mode models the browser's ordinary behaviour (throttling, bfcache, popup blocking) from data; `automation-defaults` applies the same behavioural changes the framework switches make in full mode, so both engines agree in both behaviours.
- Lite mode's platform surface and feature gating read the same applied feature state (`none`, `seed`, `population`) as full mode.
- Agent signing runs in the fetch layer (§9.3).

**Usage.**
```ts
const lite = await launch('win11-chrome-stable-1080p', { engine: 'lite', sessionBehaviour: 'ordinary', variations: 'seed' });
const { wsEndpoint } = await lite.exposeCdpEndpoint();
console.log(lite.report().automation.interop);    // [{ client: 'Chrome DevTools', at: '...' }]
```

## 11. Profile schema: the `automation` section
```json
"automation": {
  "protocol": "auto",
  "sessionBehaviour": "ordinary",
  "variations": "seed",
  "variationsSeed": "seeds/chrome-131-stable.json",
  "agentSignature": {
    "enabled": false,
    "keyRef": "keys/devicelab-ci.jwk",
    "signatureAgent": "https://ci.example.test/.well-known/http-message-signatures-directory"
  }
}
```

| Key | Values | Default | Rules |
|---|---|---|---|
| `protocol` | `auto`, `cdp`, `bidi`, `safaridriver` | `auto` | An explicit value matches the browser's protocol: `cdp` for the Chromium family, `bidi` for Firefox and WebKit, `safaridriver` for Safari |
| `sessionBehaviour` | `ordinary`, `automation-defaults` | `ordinary` | — |
| `variations` | `none`, `seed`, `population` | `seed` for Chromium-family profiles | `seed` and `population` need captures for that browser, version and OS |
| `variationsSeed` | path | — | Required with `seed`; the capture's version equals the profile's browser version |
| `agentSignature.enabled` | boolean | `false` | — |
| `agentSignature.keyRef` | `file:`, `keychain:` or `kms:` URI, or a path | — | Resolves to an Ed25519 key |
| `agentSignature.signatureAgent` | HTTPS URL | — | Serves a directory containing the key's thumbprint (`devicelab profile lint --online`) |

Each key has a `launch()` option of the same name that overrides the profile for one session; the report records it with `selectedBy: "option"`.

**Usage.**
```bash
devicelab profile new --from parts/browser/chrome-131 parts/os/win11 --set automation.sessionBehaviour=ordinary
devicelab profile diff a.json b.json --section automation
```

## 12. Phases
- **M1:** the CDP adapter over pipe for Chrome and Edge; auto-attach with pause-on-start for frames, OOPIFs and workers; isolated-world probes; the `automation` report section; `--enable-automation` in every Chromium-family session; the framework-defaults collector and `sessionBehaviour`.
- **M2:** the BiDi adapter for Firefox; safaridriver and WebKitWebDriver sessions; component-data pinning; state fixtures; `variations: none` and `seed`; the ordinary-session probe suite; Playwright and Puppeteer interop.
- **M3:** agent signing in full mode; the transparency probe and the detection-compatibility harness; `variations: population`.
- **L1–L4:** lite mode's in-process orchestrator (L1); `automation-defaults` modelling, fetch-layer agent signing and lite CDP attachment records (L4).
- **Mobile profiles:** CDP over ADB for Android Chrome and Samsung Internet, BiDi for Firefox for Android, safaridriver for Mobile Safari, with those profile families.

## 13. Testing and acceptance criteria

### 13.1 Contract tests (both engines, every browser)
- **Init ordering:** a page whose first inline script, first module script, first iframe script, first worker statement and first service-worker statement each check for the devicelab marker or the profile value; 5,000 navigations per browser version, including cross-site OOPIF swaps, popups and initial `about:blank` documents. Criterion: 0 misses.
- **Main-world footprint:** a page enumerates own properties of `window`, `navigator`, `document` and their prototypes, and function `toString` results, in an unattached run and an attached run with init active. Criterion: identical except for profile values marked `script-override`, each listed in the report.
- **Interop ownership:** a command-log audit of Playwright and Puppeteer interop sessions. Criterion: 0 overlapping override commands.
- **Unawareness:** `navigator.webdriver === false`, and no other page-visible automation indicator, in 100% of window and worker realms across every browser, mode and `sessionBehaviour`; the `automation` section, on the launching side, present and schema-valid in 100% of reports, and never reachable from inside the session.
- **Reconnection:** forced BiDi WebSocket drops. Criterion: reconnection within 2 s in ≥ 99% of trials, with preload scripts and overrides re-applied and the gap recorded.
- **Version coverage:** the contract suite runs on every supported browser version on release day.

### 13.2 Ordinary-session fidelity

> **Out of scope (owner decision, 2026-12-25; docs/OWNER-QUESTIONS.md item 10).** devicelab does not implement this. Its purpose is to hide automation from pages or to pass bot, fraud or fingerprinting detection, which is not device-profile emulation for testing. Browsers keep their own automation indicators, and the code and ADRs list it as skipped.

- The ordinary-session probe suite agrees between a manual non-automated launch and `sessionBehaviour: "ordinary"` on 100% of rows for every M1 profile.
- With `variations: "seed"`, the enabled and disabled features reported by the browser and the probe's feature checks match the capture on 100% of entries.

### 13.3 Performance
- Every budget in §3.8 and §4.5 is met at the 95th percentile on the reference hosts, measured nightly.
- Agent-signing interception adds p50 ≤ 2 ms and p95 ≤ 6 ms per request.

### 13.4 Detection-compatibility harness

> **Out of scope (owner decision, 2026-12-25; docs/OWNER-QUESTIONS.md item 10).** devicelab does not implement this. Its purpose is to hide automation from pages or to pass bot, fraud or fingerprinting detection, which is not device-profile emulation for testing. Browsers keep their own automation indicators, and the code and ADRs list it as skipped.

- The criteria in §8.5.

**Usage.**
```bash
devicelab validate --suite instrumentation-contract --browsers all
devicelab validate --suite ordinary-session --profile win11-chrome-stable-1080p
```

## Exit criteria
- Every browser family in the profile set is driven through its protocol with init coverage of every realm type, measured by the contract tests.
- Every report carries a complete, verified `automation` section, available only on the launching side.
- No automation indicator is observable from inside a session, under either `sessionBehaviour`, for every M1 profile, confirmed against the ordinary-session probe suite.
- Agent signing verifies on 100% of intercepted requests in both engines, when a session has it turned on.
- The detection-compatibility harness runs end to end against the network lab's reference detector, under both `disclosure` settings, against a declared host.
