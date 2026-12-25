# Sub-plan 9: Developer experience, release and roadmap

## Goal
devicelab has one API, one CLI and one configuration file, and they work the same in both engines. A developer can install devicelab, pick a profile and run a test against it in minutes. They can then grow into network lab scenarios, simulated devices, automation settings, validation and the grid without changing tools. Releases arrive quickly, are signed and are reproducible, and data for new browser versions lands within days of each browser release.

## How each item is described
Each feature below states:
- what it does;
- the technology behind it;
- its configuration;
- how it is used, with examples;
- its performance budget;
- its acceptance criteria.

## Background used throughout this plan
- **Profiles** describe a browser environment in one file: browser and version, OS, CPU, GPU, display, fonts, theme, network, settings, devices and automation. A profile has an ID, such as `win11-edge-stable-rtx3060-1440p`, and is built from reusable parts.
- **Full mode** runs real, unmodified browsers at the profile's exact version, configured through each browser's own mechanisms:
  - protocol commands;
  - switches;
  - policies;
  - preferences.
- **Lite mode** is devicelab's browser environment inside Node.js, built from real browser components. It has three pluggable layers:
  - the **realm host** runs JavaScript on the profile's own engine: `pinned-v8`, `spidermonkey` or `javascriptcore`, or `node-v8` for the fastest component tests;
  - the **GPU backend** renders on SwiftShader with profile-matched limits, on the host GPU, or on a real GPU of the profile's model in the render farm;
  - the **network transport** is the profile's family stack: `cronet` for Chromium profiles, `gecko-components` for Firefox and `apple` for Safari, plus `node`.
- **The applied report** gives every profile field and feature area an entry with four parts:
  - `status`: `exact`, `approximated`, `simulated` or `unsupported`;
  - `mechanism`: `real-component`, `native-hook`, `data`, `implementation`, `script-override` or `host`;
  - `verifiedBy`: the evidence kind;
  - `measurements`.

  The report also has an `automation` section, available only on the launching side and never reachable from inside the session. It lists:
  - every automation indicator that would otherwise have been present, and the page-visible value it was kept from showing;
  - the protocol in use;
  - the launch switches applied and why;
  - every delta from an ordinary browser session.
- **Parity bar:** a profile meets the bar when all of these hold:
  - 100% of probe values match;
  - at least 99% web-platform-tests agreement;
  - at least 99.5% of elements within 1 CSS pixel;
  - at least 98% of reference pages within the screenshot threshold;
  - identical event-order logs;
  - identical network lab outcomes;
  - no open high-severity parity bug.

  Lite mode is the default engine for profiles that meet the bar. For all others the default is full mode, and the report says why.

## Installation and first run

### What it does
Installation is one package and one command. Native binaries for lite mode come prebuilt for every platform. Browsers for full mode are fetched on demand into a shared cache and verified.

### Usage
```sh
npm install --save-dev devicelab          # pulls the prebuilt native binaries for this platform
npx devicelab doctor                      # checks Node, native binaries, GPU backends, resource controls
npx devicelab browsers install chrome@stable edge@stable firefox@stable   # full mode browsers
npx devicelab init                        # writes devicelab.config.ts and an example test
npx devicelab launch win11-chrome-stable-1080p   # opens a headed session to explore
```

`devicelab doctor` output:
```text
node            26.x LTS                              ok
native core     @devicelab/lite-native-linux-x64-gnu    ok (1.4.0)
gpu backends    swiftshader ok · host vulkan (nvidia rtx 4070) ok · farm reachable (12 gpus)
transports      cronet 134 ok · gecko-components 136 ok · apple (via grid) ok · node ok
realm hosts     pinned-v8 13.4 ok · spidermonkey 136 ok · javascriptcore 18.3 ok
browsers        chrome 134.0.6998.88 · edge 134.0.3124.51 · firefox 136.0.1
resource ctl    cgroup v2 delegated ok · netns ok · uhid ok
grid            connected: 41 hosts, 18 devices
```
Each line reports one component and its state. Every failing line prints the exact command or setting that fixes it.

### Acceptance criteria
- Time from `npm install` to a first passing lite test on a clean machine: under 3 minutes on a 100 Mbit/s connection.
- `devicelab doctor` diagnoses 100% of the documented setup errors with a fix.

## The API: one API, both engines

### Example
```ts
import { launch } from 'devicelab';

const env = await launch('win11-edge-stable-rtx3060-1440p', {
  engine: 'lite',            // or 'full'
  gpu: 'farm',               // or 'swiftshader' or 'host' (lite mode)
  transport: 'cronet',       // the profile's own network stack (lite mode)
  clock: 'virtual',          // or 'real' or 'throttled'
  netlab: true,              // start the network lab for this session
  snapshot: 'after-login',   // start from a saved environment snapshot
  record: true,              // record for exact replay
  grid: true,                // run on the best-matching host or device
});
const page = await env.newPage();
await page.goto('https://app.test/');
await page.getByRole('button', { name: 'Sign in' }).click();
await page.screenshot({ path: 'home.png' });
console.log(env.report()); // every field: status, mechanism, evidence
await env.close();
```
The same test file runs on either engine.

### `launch(profile, options)`
`profile` is one of three things:
- a profile ID;
- a path to a profile file;
- a profile object. Objects are validated by the schema and the rules engine before anything starts.

Every option is listed below.

| Option | Type | Default | Engines | Meaning |
|---|---|---|---|---|
| `engine` | `'lite' \| 'full' \| 'auto'` | `'auto'` | both | `auto` picks lite for profiles that meet the parity bar and full otherwise |
| `overrides` | `DeepPartial<Profile>` | `{}` | both | Per-session changes to profile fields, validated by the rules engine |
| `realm` | `'auto' \| 'pinned-v8' \| 'spidermonkey' \| 'javascriptcore' \| 'node-v8'` | `'auto'` | lite | `auto` is the profile browser's own engine at its exact version |
| `gpu` | `'swiftshader' \| 'host' \| 'farm' \| 'wgpu'` | `'swiftshader'` | lite; `'host' \| 'swiftshader'` in full | The graphics backend |
| `transport` | `'auto' \| 'cronet' \| 'gecko-components' \| 'apple' \| 'node'` | `'auto'` | lite | `auto` is the profile's family stack |
| `clock` | `'real' \| 'throttled' \| 'virtual'` | `'real'` | both (virtual in full through the browser's virtual-time support) | Time source for timers, frames, media and performance entries |
| `seed` | `number` | none | both | Seeds `Math.random` and `crypto.getRandomValues` for deterministic runs |
| `netlab` | `boolean \| NetlabOptions` | `false` | both | Starts the session's network lab, trusts its CA and maps its host names |
| `snapshot` | `string` | none | lite | Starts from a named environment snapshot |
| `record` | `boolean \| { path: string }` | `false` | both | Records inputs, network, timers and randomness for exact replay |
| `grid` | `boolean \| GridOptions` | `false` | both | Runs the session on the best-matching host or device |
| `headless` | `boolean` | `true` | full | Headed or headless browser window |
| `browserVersion` | `string` | the profile's | full | Exact version override, checked against the profile's rules |
| `devices` | `DeviceOptions` | from the profile | both | Attaches simulated or OS-level virtual devices |
| `automation` | `Partial<AutomationSection>` | from the profile | both | Overrides the profile's `automation` section for this session |
| `resources` | `'enforce' \| 'report'` | `'enforce'` | both | Enforces cores, memory, CPU speed and I/O, or only reports them |
| `shaping` | `{ level: 'request' \| 'transport' }` | `'transport'` | both | The level at which network shaping applies |
| `selfCheck` | `'full' \| 'fast'` | `'full'` | both | Probe depth at start: `full` reads more than 300 values in every realm, `fast` reads the 40 values most used in feature detection |
| `tracing` | `'off' \| 'on' \| 'retain-on-failure'` | `'retain-on-failure'` | both | Captures a trace in the Playwright trace format |
| `har` | `boolean \| { path: string }` | `false` | both | Writes a HAR 1.2 log |
| `artifactsDir` | `string` | `./devicelab-artifacts` | both | Location for screenshots, traces, reports and recordings |
| `timeout` | `number` (ms) | `30_000` | both | Default timeout for actions and navigations |
| `signal` | `AbortSignal` | none | both | Cancels launch and closes the session |
| `logger` | `Logger` | console at `warn` | both | Receives structured log records |

### The environment (`Environment`)

| Member | Signature | Purpose |
|---|---|---|
| `newPage` | `(opts?: PageOptions) => Promise<Page>` | Opens a page in the default context |
| `newContext` | `(opts?: ContextOptions) => Promise<Context>` | An isolated browsing context with its own storage, permissions and overrides |
| `contexts`, `pages` | `() => Context[]`, `() => Page[]` | Lists open contexts and pages |
| `update` | `(patch: DeepPartial<Profile>) => Promise<void>` | Changes profile fields during the session |
| `clock` | `Clock` | Controls time |
| `devices` | `Devices` | Simulated and virtual devices |
| `webauthn` | `WebAuthn` | Virtual authenticators |
| `permissions` | `Permissions` | Grants, denies or resets permissions per origin |
| `netlab` | `Netlab` | The session's network lab |
| `automation` | `Automation` | The launching-side automation record and agent signing; nothing it exposes is reachable from inside the session |
| `report` | `() => Report` | The applied report |
| `snapshot` | `(name: string) => Promise<SnapshotRef>` | Saves an environment snapshot |
| `trace` | `Tracing` | Starts and stops tracing on demand |
| `cdpEndpoint` | `() => string` | A Chrome DevTools Protocol URL for DevTools, Puppeteer and Playwright |
| `close` | `() => Promise<void>` | Tears down and writes the artefacts |

### `Page`
`Page` follows the Playwright `Page` surface, so existing tests port by changing the import:
- **Navigation:** `goto`, `reload`, `goBack`, `goForward`, `waitForURL`, `waitForLoadState`.
- **Locators:** `locator`, `getByRole`, `getByText`, `getByLabel`, `getByPlaceholder`, `getByAltText`, `getByTitle`, `getByTestId`, `frameLocator`.
- **Actions** (on locators): `click`, `dblclick`, `hover`, `tap`, `fill`, `type`, `press`, `check`, `selectOption`, `setInputFiles`, `dragTo`, `focus`, `scrollIntoViewIfNeeded`.
- **Input devices:** `page.keyboard`, `page.mouse`, `page.touchscreen` and `page.pen`. Pen input covers pressure, tilt and twist.
- **Scripts:** `evaluate`, `evaluateHandle`, `addInitScript`, `exposeFunction`, `exposeBinding`.
- **Network:** `route`, `unroute`, `waitForRequest`, `waitForResponse`, `setExtraHTTPHeaders`.
- **Events:** `request`, `response`, `requestfailed`, `console`, `dialog`, `download`, `popup`, `pageerror`, `worker`, `frameattached`, `close`.
- **Capture:** `screenshot` (viewport, full page, element, with masks), `pdf`, `accessibility.snapshot()`, `content()`.
- **Viewport and media:** `setViewportSize`, `emulateMedia`.
- **Frames and workers:** `frames`, `mainFrame`, `workers`.

### `Frame`, `Locator`, `Worker`
- **`Frame`:** the navigation, locator and evaluation members of `Page`, scoped to one frame. Also `parentFrame`, `childFrames`, `url`, `name`.
- **`Locator`:**
  - **Actions:** the action members listed for `Page`.
  - **Assertions** (through `expect`): `toBeVisible`, `toHaveText`, `toHaveCSS`, `toHaveScreenshot` and the rest of the Playwright assertion set.
  - **Geometry and reading:** `boundingBox`, `evaluate`, `count`, `nth`, `filter`.
- **`Worker`:** `url`, `evaluate`, `evaluateHandle`, plus the `close` event. It covers dedicated, shared and service workers.

### Usage of contexts
```ts
const admin = await env.newContext({ storageState: 'fixtures/admin.json', permissions: { notifications: 'granted' } });
const guest = await env.newContext({ overrides: { locale: 'de-DE', timezone: 'Europe/Berlin' } });
const [a, b] = await Promise.all([admin.newPage(), guest.newPage()]);
```
Each context has:
- its own cookies, storage, cache partition and permissions;
- profile overrides limited to per-context fields (locale, time zone, permissions, colour scheme, viewport, geolocation, extra headers).

## Runtime changes during a test

### What it does
`env.update()` changes profile fields while pages are open. Both engines apply each change with the same events a real browser fires.

| Field changed | What the page observes |
|---|---|
| `theme.colorScheme`, `contrast`, `reducedMotion` | `matchMedia` `change` events; restyle on the next frame |
| `display` (viewport, scale factor, orientation) | `resize`, `devicePixelRatio` media-query change events, `screen.orientation` `change` |
| `network.shaping` | New throughput and latency; `navigator.connection` `change` |
| `network.online` | `offline` and `online` events; failing fetches with the browser's error |
| `locale`, `timezone` | New values for new `Intl` objects; `languagechange` for languages |
| `permissions` | `PermissionStatus` `change` events |
| `devices` | `devicechange` on `navigator.mediaDevices`; connect and disconnect events for gamepads, HID, USB and serial |

### Usage
```ts
await env.update({ theme: { colorScheme: 'dark' }, network: { shaping: { preset: 'slow-3g' } } });
await env.clock.runFor(5_000);              // virtual time
await env.devices.camera('integrated-hd').play('fixtures/scan.y4m');
await env.webauthn.addAuthenticator({ transport: 'internal', residentKey: true });
```

### Acceptance criteria
- Each runtime change fires the same events in the same order as the real browser, on 100% of the runtime-change contract tests.
- A change takes effect within one frame.

## Time: `env.clock`

| Member | Meaning |
|---|---|
| `now()` | The session's current time |
| `runFor(ms)` | Advances virtual time, running timers, frames and media in order |
| `runUntil(predicate \| timestamp)` | Advances until a condition or time |
| `pause()`, `resume()` | Stops or restarts time |
| `setRate(r)` | Dilates time: 0.5 runs at half speed, 2 at double speed |
| `freeze(at)` | Sets and holds a time; animations and timers stop |

```ts
const env = await launch('pixel9-chrome-stable', { clock: 'virtual' });
const page = await env.newPage();
await page.goto('https://app.test/onboarding');
await env.clock.runFor(30_000);      // 30 s of onboarding animations, finished instantly
await expect(page.getByText('Welcome back')).toBeVisible();
```

## Devices: `env.devices` and `env.webauthn`

| Call | What it does |
|---|---|
| `devices.camera(id).play(file \| pattern)` | Streams a Y4M or MJPEG file, or a synthetic pattern, from a camera in the profile |
| `devices.microphone(id).play(wav)` | Streams audio from a WAV file |
| `devices.geolocation.set({ latitude, longitude, accuracy })`, `.route(gpx, { speed })` | Sets a position, or follows a recorded route |
| `devices.sensors.set('accelerometer', { x, y, z })` | Sets readings for the Generic Sensor and orientation APIs |
| `devices.gamepad(id).press('A')`, `.axis(0, -1)` | Drives a gamepad with the standard mapping |
| `devices.usb.attach({ vendorId, productId, interfaces, onTransferOut })` | Attaches a USB device with its descriptors and transfer handlers |
| `devices.hid.attach({ reportDescriptor, onReport })` | Attaches a HID device |
| `devices.serial.attach({ vendorId, productId, onWrite })` | Attaches a USB serial device; the OS creates a real serial port |
| `devices.onChooser(kind, fn)` | Answers the browser's device chooser for USB, HID, serial or Bluetooth |
| `devices.bluetooth.addPeripheral(device)` | Simulates a Bluetooth peripheral on a simulated adapter |
| `devices.nfc.present({ records })` | Presents an NFC tag with NDEF records |
| `devices.pressure.set(source, state)`, `devices.idle.set({ user, screen })` | Sets Compute Pressure and Idle Detection states |
| `devices.xr.headset(model)` | Attaches a WebXR headset with its resolution, field of view and refresh rate |
| `devices.speech.recognize(wav)` | Feeds audio to speech recognition |
| `devices.battery.set({ level, charging })` | Sets the battery state |
| `devices.screens.set([...])` | Sets a multi-screen layout for the Window Management API |
| `webauthn.addAuthenticator({ protocol, transport, residentKey, userVerification, prf, largeBlob })` | Adds a virtual authenticator |
| `webauthn.credentials(authId)`, `.removeAuthenticator(authId)` | Inspects or removes an authenticator |

```ts
const auth = await env.webauthn.addAuthenticator({ protocol: 'ctap2', transport: 'internal', residentKey: true, userVerification: true });
await page.getByRole('button', { name: 'Create passkey' }).click();
expect(await env.webauthn.credentials(auth)).toHaveLength(1);
```
In the report, each device appears as `simulated` or `real-component`, with its mechanism.

## Network lab in tests

### What it does
`env.netlab` gives each session its own controlled servers, made up of:
- TLS on BoringSSL, OpenSSL and rustls;
- HTTP/1.1, HTTP/2 and HTTP/3 on quiche, ngtcp2/nghttp3 and neqo;
- DNS and DoH;
- a per-session test CA and CT logs;
- socket-level shaping.

The session trusts the lab's CA and CT logs, and the lab's host names resolve to it. The lab records what every connection negotiated.

### API

| Member | Meaning |
|---|---|
| `serve(config)` | Starts a server: `{ host, tls?, http?, certificate?, routes?, faults?, shaping? }`; returns `{ url, origin, id }` |
| `scenario(id)` | Starts a ready-made scenario from the scenario library |
| `pack(name)` | Starts a scenario pack, such as `legacy-tls`, `pq-handshake`, `missing-intermediates`, `hsts-upgrades`, `mixed-content`, `http3-rollout`, `mtls-portals` or `corporate-proxy` |
| `lastHandshake(site)`, `handshakes(site)` | The negotiated parameters and the ClientHello summary of connections to a server |
| `lastRequest(site)`, `requests(site)` | The requests the server received: headers in order, the protocol and the body |
| `connections(site)` | Connection count, reuse and coalescing |
| `dns.set(name, records)` | Adds A, AAAA, CNAME, HTTPS and SVCB records |
| `ca.issue(options)`, `ca.issueClientCertificate(options)` | Issues server or client certificates from the lab CA |
| `shape(site, { latencyMs, bandwidthKbps, jitterMs, lossPct, reorderPct })` | Shapes a server's sockets for TCP and UDP |

### Examples
A TLS 1.3-only server:
```ts
const site = await env.netlab.serve({ host: 'modern.app.test', tls: { versions: ['1.3'] } });
await page.goto(site.url);
expect(env.netlab.lastHandshake(site)).toMatchObject({ version: 'TLSv1.3', alpn: 'h2' });
```

An mTLS portal, with the client certificate selected by the browser:
```ts
const clientCert = await env.netlab.ca.issueClientCertificate({ subject: 'CN=qa-user' });
const portal = await env.netlab.serve({ host: 'mtls.app.test', tls: { clientAuth: 'require' } });
await env.update({ network: { trust: { clientCertificates: [{ origin: portal.origin, ...clientCert.files }] } } });
await page.goto(portal.url);
expect(env.netlab.lastHandshake(portal).clientCertificate?.subject).toBe('CN=qa-user');
```

HTTP/3 discovered through Alt-Svc:
```ts
const h3 = await env.netlab.serve({ host: 'h3.app.test', http: { versions: ['h2', 'h3'], altSvc: 'h3=":443"; ma=86400' } });
await page.goto(h3.url);                                   // first load: h2, Alt-Svc cached
await page.goto(h3.url + '?second');                       // later load: h3
const proto = await page.evaluate(() => performance.getEntriesByType('navigation')[0].nextHopProtocol);
expect(proto).toBe('h3');
```

A cipher-suite compatibility check against a legacy server:
```ts
const legacy = await env.netlab.serve({ host: 'legacy.app.test',
  tls: { library: 'openssl', versions: ['1.2'], cipherSuites: ['ECDHE-RSA-AES128-SHA'] } });
const res = await page.goto(legacy.url).catch(e => e);
expect(env.netlab.lastHandshake(legacy)).toMatchObject({ outcome: 'rejected-by-client' });
```

Reading the ClientHello summary:
```ts
const hs = env.netlab.lastHandshake(site);
console.log(hs.clientHello.ja4, hs.clientHello.groups, hs.clientHello.alpn);
// 't13d1516h2_8daaf6152771_...', ['X25519MLKEM768','X25519','P-256','P-384'], ['h2','http/1.1']
```

### Performance
- A lab server starts in under 20 ms.
- A scenario pack starts in under 200 ms.
- The lab adds under 0.2 ms per request on loopback.

## Automation configuration in tests

### What it does
The profile's `automation` section controls how devicelab attaches to and starts the browser:

```json
"automation": {
  "protocol": "auto",
  "sessionBehaviour": "ordinary",
  "variations": "seed",
  "variationsSeed": "seeds/chrome-134-stable.json",
  "agentSignature": {
    "enabled": true,
    "keyRef": "keys/devicelab-ci.jwk",
    "signatureAgent": "https://ci.example.test/.well-known/http-message-signatures-directory"
  }
}
```

| Key | Values | Effect |
|---|---|---|
| `protocol` | `auto`, `cdp`, `bidi`, `safaridriver` | `auto` chooses CDP for Chromium, WebDriver BiDi for Firefox and safaridriver for Safari |
| `sessionBehaviour` | `ordinary`, `automation-defaults` | `ordinary` leaves out the automation frameworks' default switches that change page-visible behaviour, so the browser behaves as an ordinary install. Those switches cover background timer throttling, renderer backgrounding, the back/forward cache, popup blocking, component updates, field trials and colour-profile forcing. `automation-defaults` keeps those switches, for speed; the report lists each page-visible delta they cause, on the launching side. Neither value makes an automation indicator appear to the page |
| `variations` | `none`, `seed`, `population` | Field-trial state: none, the recorded seed in `variationsSeed`, or a seed sampled from the recorded population distribution for that version |
| `agentSignature` | object | Off by default. When turned on, signs every request with HTTP Message Signatures (RFC 9421) and a `Signature-Agent` header that points to the key directory (Web Bot Auth), so a server that chooses to check it can recognise and allowlist the traffic |

No automation indicator is present in any session's page-visible surface, under either `sessionBehaviour`:
- `navigator.webdriver` is `false`, with the real browser's own property descriptor and prototype location;
- stock Chromium's `--enable-automation` page-visible side effects, and each browser's own automation UI, never trigger.

The report, read only on the launching side, lists what each would otherwise have been.

### Usage
```ts
const env = await launch('win11-chrome-stable-1080p', {
  automation: { sessionBehaviour: 'ordinary', variations: 'seed' },
});
expect(await env.page.evaluate(() => navigator.webdriver)).toBe(false);
const a = env.report().automation;   // only reachable here, on the launching side
expect(a.indicators.navigatorWebdriver.sessionIsAutomated).toBe(true);
console.table(a.indicators);       // every indicator that was kept from the page, by realm
console.table(d.switches);         // every launch switch, with its reason
console.table(d.ordinaryDeltas);   // behaviours that differ from an ordinary session

await env.automation.signing.rotate('keys/ci-2027q2.jwk');   // switch signing keys mid-run
```

A launching-side automation record, never reachable from inside the session:
```json
{
  "pageVisibleWebdriver": false,
  "sessionIsAutomated": true,
  "protocol": { "name": "cdp", "version": "1.3", "attach": "pipe" },
  "indicators": [
    { "id": "navigator.webdriver", "pageVisibleValue": false, "realms": ["window", "iframe"] },
    { "id": "switch:--enable-automation", "pageVisible": false, "applied": true },
    { "id": "ui:automation-infobar", "pageVisible": false }
  ],
  "switches": [
    { "switch": "--enable-automation", "reason": "automation indicator, kept from the page" },
    { "switch": "--user-data-dir=<session>", "reason": "session-scoped profile" }
  ],
  "ordinaryDeltas": [],
  "variations": { "mode": "seed", "seed": "seeds/chrome-134-stable.json", "activeFieldTrials": 412 },
  "agentSignature": { "enabled": false }
}
```

```sh
devicelab automation report <session-or-run-id>          # prints the launching-side record
devicelab automation keygen --out keys/ci.jwk              # creates an Ed25519 signing key and directory entry
devicelab detect-compat run suites/my-detector.yaml        # runs a detection system against a profile matrix
```

### The detection-compatibility harness

> **Out of scope (owner decision, 2026-12-25; docs/OWNER-QUESTIONS.md item 10).** devicelab does not implement this. Its purpose is to hide automation from pages or to pass bot, fraud or fingerprinting detection, which is not device-profile emulation for testing. Browsers keep their own automation indicators, and the code and ADRs list it as skipped.

Site owners and detection vendors use the harness to confirm that their own systems:
- classify devicelab sessions as automated;
- accept signed test agents through their allowlists;
- respond with their intended behaviour, such as challenges or rate limits.

A harness suite describes the detector and the matrix:
```yaml
detector:
  endpoint: https://detect.example.test/verdict     # or a script: ./detector.js
  verdictField: classification
profiles: [win11-chrome-stable-1080p, mac15-safari-18, pixel9-chrome-stable]
engines: [full, lite]
variants:
  - { agentSignature: false }
  - { agentSignature: true }
expect:
  classification: automated
  signedAgentRecognised: { agentSignature: true }
```

```sh
devicelab detect-compat run suites/my-detector.yaml --report detect.html
```
The output is a verdict table: profile × engine × variant, with the recorded verdict, the expected verdict and the indicators present in each session.

## Reading the applied report

```ts
const report = env.report();
report.get('gpu.webgl.MAX_TEXTURE_SIZE');
// { status: 'exact', mechanism: 'data', verifiedBy: 'probe', evidence: ['ev_...'] }
report.area('networking');           // every entry in an area
report.summary();                    // counts per status and mechanism
report.automation;                   // the launching-side automation record; never reachable from inside the session
await report.toHTML('report.html');  // readable rendering
report.toJSON();                     // the versioned JSON document
```

| Field | Meaning |
|---|---|
| `status` | `exact` (verified identical, with evidence), `approximated` (present, with the deviation stated and measured), `simulated` (an opt-in test double), `unsupported` |
| `mechanism` | How the value is provided |
| `verifiedBy` | `probe`, `wpt`, `parity`, `netlab`, `real-device`, `contract` or `automation` |
| `evidence` | IDs of the evidence records; `devicelab evidence show <id>` prints them |
| `measurements` | Comparison values behind the entry, such as geometry deltas or SSIM |

## Test-runner integrations

### Vitest
```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    environment: 'devicelab',
    environmentOptions: { devicelab: { profile: 'win11-chrome-stable-1080p', clock: 'virtual' } },
  },
});
```
- Vitest resolves `environment: 'devicelab'` to the `vitest-environment-devicelab` package. That package re-exports the environment from `devicelab`.
- The environment exposes a lite-mode window as the test's global scope. Code under test sees the profile's DOM, CSS, layout, `matchMedia`, `navigator` and `screen`.
- A per-file override sits in a comment: `// @vitest-environment-options {"devicelab":{"profile":"pixel9-chrome-stable"}}`.

### Jest
```js
// jest.config.js
module.exports = {
  testEnvironment: 'devicelab/jest-environment',
  testEnvironmentOptions: { profile: 'win11-chrome-stable-1080p' },
};
```

### `node:test`
```ts
import { test } from 'node:test';
import { useEnvironment } from 'devicelab/node-test';

test('layout on a phone', async (t) => {
  const { window, page } = await useEnvironment(t, 'pixel9-chrome-stable');
  window.document.body.innerHTML = '<nav class="menu">...</nav>';
  t.assert.equal(window.getComputedStyle(window.document.querySelector('.menu')).display, 'none');
});
```

### Playwright Test
```ts
// playwright.config.ts
import { defineConfig } from '@playwright/test';
import { devicelabProjects } from 'devicelab/playwright';

export default defineConfig({
  projects: devicelabProjects({
    profiles: ['win11-chrome-stable-1080p', 'mac15-safari-18', 'pixel9-chrome-stable'],
    engines: ['lite', 'full'],
  }),
});
```
```ts
// home.spec.ts
import { test, expect } from 'devicelab/playwright';

test('home renders', async ({ env, page }) => {
  await page.goto('https://app.test/');
  await expect(page).toHaveScreenshot();
  expect(env.report().summary().unsupported).toBe(0);
});
```
- `devicelabProjects` creates one Playwright project per profile × engine. Each project is named `<profile>/<engine>`, so the HTML report groups results by profile.
- `env` and `page` are fixtures. The devicelab trace and report are attached to every test result.

### Profile matrices
```yaml
# matrices/desktop.yaml
axes:
  browser: [chrome@stable, edge@stable, firefox@stable, safari@18]
  display: [display/1080p-100pct, display/1440p-125pct, display/4k-150pct]
  network: [network/cable, network/4g]
base: profiles/composed/desktop-base.json
```
```ts
projects: devicelabProjects({ matrix: 'matrices/desktop.yaml', engines: ['lite'] })
```
The rules engine prunes combinations that can't exist, such as Safari on Windows. The remaining profiles each become a project.

### Acceptance criteria
- A component test in lite mode starts in under 50 ms on a warm worker.
- A page-level lite test starts in under 150 ms.
- The same spec file passes unchanged under every integration's contract suite.

## DevTools and tracing

### What it does
- **Full mode:** opens the browser's own DevTools (`headless: false`, `--devtools`).
- **Lite mode:** serves a Chrome DevTools Protocol endpoint. Chrome DevTools, Puppeteer and Playwright's `connectOverCDP` attach to it. It serves these domains:
  - DOM, CSS and Runtime;
  - Debugger, through the inspector of the session's realm host;
  - Network, Page, Input, Emulation, Accessibility and Performance.
- **Shared formats:** traces, network logs and screenshots use the same formats in both engines:
  - Playwright trace format (`trace.zip`) for action traces, viewable in the Playwright trace viewer;
  - HAR 1.2 for network logs;
  - the Chrome trace event format for performance traces, viewable in Perfetto and DevTools;
  - OpenTelemetry spans for devicelab's own internals.

### Usage
```ts
const env = await launch('win11-chrome-stable-1080p', { engine: 'lite' });
console.log(env.cdpEndpoint());   // ws://127.0.0.1:9333/devtools/browser/...
```
```sh
devicelab launch win11-chrome-stable-1080p --engine lite --devtools   # opens Chrome DevTools attached to lite mode
devicelab trace view devicelab-artifacts/home/trace.zip
devicelab replay devicelab-artifacts/home/recording.ebr --devtools     # time-travel debugging
```

## CLI

Every command supports:
- `--json` for machine-readable output;
- `--profile <id|path>` where a profile applies;
- `--config <path>`;
- `--quiet` and `--verbose`.

Exit codes:

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | Test, validation or gate failure |
| 2 | Usage error |
| 3 | Environment error (missing binary, browser or host) |

| Command | What it does | Key flags | Example |
|---|---|---|---|
| `devicelab init` | Writes `devicelab.config.ts`, an example test and a CI workflow | `--runner vitest\|jest\|node-test\|playwright` | `devicelab init --runner playwright` |
| `devicelab doctor` | Checks the host: Node, native binaries, GPU backends, transports, realm hosts, browsers, resource controls, grid | `--fix` (applies safe fixes) | `devicelab doctor --fix` |
| `devicelab launch <profile>` | Opens a headed session with the profile applied, for manual exploration | `--engine`, `--devtools`, `--netlab`, `--url` | `devicelab launch pixel9-chrome-stable --url https://app.test` |
| `devicelab browsers install\|list\|prune` | Manages the browser cache | `install chrome@134.0.6998.88`, `prune --keep 3` | `devicelab browsers list` |
| `devicelab profile lint <file>` | Validates a profile against the schema and every rule | `--rules <ids>` | `devicelab profile lint profiles/my.json` |
| `devicelab profile new --from <parts>` | Composes a profile from parts | `--id`, `--extends`, `--set key=value` | `devicelab profile new --from cpu/m3,gpu/apple-m3,os/macos-15 --id mac15-m3-safari` |
| `devicelab profile diff <a> <b>` | Field-by-field difference of two resolved profiles | `--only <section>` | `devicelab profile diff win11-chrome-stable-1080p win11-edge-stable-1080p` |
| `devicelab profile matrix <file>` | Generates and validates a matrix | `--out <dir>` | `devicelab profile matrix matrices/desktop.yaml --out profiles/generated` |
| `devicelab profile show <id>` | Prints the resolved profile with each value's source | `--sources` | `devicelab profile show win11-chrome-stable-1080p --sources` |
| `devicelab report <profile>` | Prints the capability matrix for a profile and engine | `--engine`, `--area`, `--matrix`, `--format table\|json\|html` | `devicelab report pixel9-chrome-stable --engine lite` |
| `devicelab validate <profile>` | Runs conformance and accuracy suites | `--engine`, `--suite`, `--include`, `--shard n/m`, `--compare unmodified`, `--against device`, `--update-expectations` | `devicelab validate win11-chrome-stable-1080p --suite wpt --shard 1/20` |
| `devicelab parity <profile>` | Runs the lite-against-full parity suite and prints the score and mismatches | `--suite reference\|wpt\|netlab\|probe`, `--area`, `--transport`, `--gpu` | `devicelab parity win11-chrome-stable-1080p --suite reference` |
| `devicelab score <profile>` | Prints accuracy and parity scores, intervals and bar status | `--gate <branch>` | `devicelab score win11-chrome-stable-1080p --gate main` |
| `devicelab fuzz` | Runs differential fuzzing | `--area`, `--minutes`, `--reduce` | `devicelab fuzz --area css-layout --minutes 30 --reduce` |
| `devicelab repro <id>` | Fetches and replays a finding or issue in both engines | `--engine`, `--devtools` | `devicelab repro fz_01J0A7K2 --devtools` |
| `devicelab reference add\|capture` | Adds a page to the reference suite, or captures references | `--category`, `--id`, `--engines`, `--device`, `--from-issue` | `devicelab reference capture layout/x --device` |
| `devicelab evidence show\|list\|verify` | Inspects and verifies evidence records | `--stale`, `--score` | `devicelab evidence verify --score <profile>@1.4.0` |
| `devicelab netlab serve <scenario>` | Runs network lab scenarios standalone, for manual testing | `--pack`, `--port-base`, `--keylog <file>` | `devicelab netlab serve tls/missing-intermediate` |
| `devicelab netlab handshake` | Captures ClientHello summaries and negotiated parameters for a scenario across engines | `--scenario`, `--engines`, `--transport` | `devicelab netlab handshake --scenario tls/modern-tls13 --engines full,lite` |
| `devicelab netlab selftest` | Runs the lab's own conformance suites | `--all`, `--config <id>` | `devicelab netlab selftest --all` |
| `devicelab automation report <id>` | Prints a session's or run's launching-side automation record | `--format` | `devicelab automation report run_2027-03-04` |
| `devicelab automation keygen` | Creates an agent-signing key and its directory entry | `--out`, `--alg ed25519` | `devicelab automation keygen --out keys/ci.jwk` |
| `devicelab detect-compat run <suite>` | Runs a detection system against a profile matrix and records verdicts | `--report <file>` | `devicelab detect-compat run suites/my-detector.yaml` |
| `devicelab harvest <profile>` | Runs the harvest probe on this host | `--out` | `devicelab harvest win11-chrome-stable-1080p` |
| `devicelab fonts verify\|import` | Checks installed font files against their manifests, or imports a font pack | `--os <id>` | `devicelab fonts verify --os windows-11-26100` |
| `devicelab snapshot save\|list\|rm` | Manages environment snapshots | `--name` | `devicelab snapshot list` |
| `devicelab replay <recording>` | Replays a recorded run step by step, with time-travel debugging | `--devtools`, `--step` | `devicelab replay rec.ebr --step` |
| `devicelab trace view <trace>` | Opens a trace in the trace viewer | | `devicelab trace view trace.zip` |
| `devicelab grid status` | Shows the host pool, render farm and device farm, and what each can run | `--profile` (shows matching hosts) | `devicelab grid status --profile pixel9-chrome-stable` |
| `devicelab calibrate` | Measures this host for CPU throttling against target devices | `--benchmarks speedometer,jetstream,motionmark` | `devicelab calibrate` |

Sample `devicelab parity` output:
```text
parity win11-chrome-stable-1080p (lite: pinned-v8 / swiftshader / cronet vs full: chrome 134)
reference pages   392/400 within thresholds     geometry 99.6% ≤1px     events 100%
mismatches:
  layout/table-collapse-007   geometry Δ1.25px on td#c3 (border-collapse rounding)   repro: devicelab repro pm_7Q2
  text/arabic-kashida-002     screenshot SSIM 0.991 (< 0.995)                        repro: devicelab repro pm_7Q3
dashboard: <dashboard URL>/p/win11-chrome-stable-1080p/run_...
```

### Performance
- CLI start-up: under 200 ms for commands that don't launch a session.
- `profile lint`: under 100 ms per profile.

## Configuration file: `devicelab.config.ts`

```ts
import { defineConfig } from 'devicelab';

export default defineConfig({
  profilesDir: 'profiles',
  defaultProfile: 'win11-chrome-stable-1080p',
  engine: 'auto',
  lite: { realm: 'auto', gpu: 'swiftshader', transport: 'auto' },
  full: { headless: true, browsersPath: '~/.cache/devicelab/browsers' },
  clock: 'real',
  netlab: { enabled: false, portBase: 47000, keylog: false },
  automation: { protocol: 'auto', sessionBehaviour: 'ordinary', variations: 'seed' },
  grid: { endpoint: 'https://grid.example.test', token: process.env.DEVICELAB_GRID_TOKEN },
  renderFarm: { endpoint: 'https://farm.example.test' },
  devices: { virtual: true },
  resources: 'enforce',
  tracing: 'retain-on-failure',
  har: false,
  record: false,
  artifactsDir: 'devicelab-artifacts',
  report: { formats: ['json', 'html'] },
  validate: { suites: ['probe', 'contract'], wptScope: 'validation/wpt/scope.yaml' },
  telemetry: false,
  logLevel: 'warn',
});
```

| Key | Meaning |
|---|---|
| `profilesDir`, `defaultProfile` | Where profiles live, and the profile used when none is given |
| `engine`, `lite`, `full` | Engine defaults |
| `clock`, `netlab`, `automation`, `devices`, `resources` | Session defaults, with the same meaning as the `launch` options |
| `grid`, `renderFarm` | Endpoints and credentials for remote execution |
| `tracing`, `har`, `record`, `artifactsDir`, `report` | Artefact capture |
| `validate` | Default suites and scope for `devicelab validate` |
| `telemetry` | Anonymous usage statistics, off by default |
| `logLevel` | `error`, `warn`, `info`, `debug`, `trace` |

**Precedence**, highest first:
1. `launch()` options;
2. `DEVICELAB_*` environment variables, for example `DEVICELAB_ENGINE=full`;
3. CLI flags, for CLI commands;
4. the configuration file;
5. the profile;
6. built-in defaults.

`devicelab doctor --config` prints the resolved configuration and where each value came from.

## Errors and diagnostics

### What it does
Every error that devicelab throws has four parts:
- a stable code;
- a one-sentence message;
- a cause;
- a fix and a link to its docs page.

| Code | When | Example fix |
|---|---|---|
| `EB_PROFILE_SCHEMA` | Profile fails the schema | Field path and expected type |
| `EB_PROFILE_RULE` | Profile breaks a consistency rule | Rule ID, the conflicting values and the spec or data source the rule cites |
| `EB_PROFILE_NOT_FOUND` | Unknown profile ID | Closest matching IDs |
| `EB_BROWSER_MISSING` | Pinned browser not in the cache | `devicelab browsers install <browser>@<version>` |
| `EB_BROWSER_INTEGRITY` | Checksum or signature mismatch | Re-download command |
| `EB_NATIVE_MISSING` | Native binary for this platform not installed | Reinstall command for the platform package |
| `EB_SELF_CHECK` | Probe value differs from the profile | Field, expected and observed values, and the realm |
| `EB_NETLAB_PORT` | Lab port range in use | `netlab.portBase` setting |
| `EB_GRID_NO_HOST` | No grid host currently free for the profile | Queue position and estimated wait |
| `EB_RESOURCE_PRIVILEGE` | Resource control needs delegation on this host | The exact delegation command, for example cgroup delegation for the user |
| `EB_TIMEOUT` | Action or navigation timed out | The pending condition and the last network activity |

```ts
try { await launch('win11-chrome-stable-1080p', { overrides: { cpu: { threads: 4 }, hardwareConcurrency: 16 } }); }
catch (e) {
  // EB_PROFILE_RULE hardware.concurrency-within-threads:
  //   navigator.hardwareConcurrency (16) exceeds cpu.threads (4)
  //   fix: set hardwareConcurrency ≤ 4 or choose a CPU part with ≥ 16 threads
  //   docs: <docs>/errors/EB_PROFILE_RULE
}
```

### Acceptance criteria
- 100% of thrown errors have a code, a fix and a docs page.
- The docs build fails if a code lacks one.

## Documentation

### Structure
- **Get started:** install, first lite test, first full test, choosing an engine and backend for each kind of test.
- **Guides:**
  - custom profiles, matrices and parts;
  - network profiles and the network lab, with TLS and HTTP;
  - automation settings, the launching-side automation record and agent signing;
  - detection-compatibility testing;
  - simulated and virtual devices;
  - the render farm and the grid;
  - snapshots and replay;
  - extensions;
  - CI setup for every test runner.
- **Concepts:** the two engines, profiles and parts, the applied report and support levels, evidence, accuracy and parity scores, the parity bar.
- **Reference:**
  - the API, generated from the TypeScript declarations with API Extractor;
  - the CLI, generated from the command definitions;
  - the configuration keys;
  - the profile schema, generated from the Zod schema's JSON Schema export;
  - the report schema;
  - the error codes.
- **Profile gallery:** each profile with its accuracy score, parity score and capability matrix.
- **Capability matrix:** per feature area, across profiles and engines.
- **Contributing:**
  - code contributions;
  - profile data, where every data pull request includes its sources or harvest records;
  - reference pages;
  - scenario files.

### Technique
- Every code snippet in the docs is type-checked during the docs build, and every runnable example runs as a test in CI.
- The docs are versioned per minor release, and the site shows the version selector on every page.

### Acceptance criteria
- 100% of exported symbols documented.
- 100% of CLI commands documented, each with at least one example.
- 100% of docs snippets type-check.

## Release engineering

### Versioning
- **Changesets:** every pull request that changes a package includes a changeset. The release workflow then versions every package with semver and writes changelogs.
- **The `devicelab` package:** pins a tested set of `@devicelab/*` versions, so users install one version number.
- **Profile and surface data:** `@devicelab/profiles` and `@devicelab/surface` are versioned by date (`2027.03.02`) and released on their own schedule, so data updates don't force code releases.

### Cadence
- **Code:** a minor release every 4 weeks, aligned with Chromium's 4-week release cycle. Patch releases ship as needed.
- **Data:** a data release within 72 hours of every Chrome, Edge, Brave, Firefox and Safari stable release. Each release contains:
  - the version's platform surface, user-agent stylesheet, CSS property tables, settings and error names, extracted from the browser's source;
  - the harvest from OS-matched hosts;
  - netlab expectations;
  - real-device captures.
- **Browsers:** every stable, beta and dev version is installable from the day it ships, along with every historical version.

### Prebuilt native binaries

| Platform | Target triple | Build |
|---|---|---|
| Windows x64 | `x86_64-pc-windows-msvc` | MSVC on a Windows runner |
| Windows Arm64 | `aarch64-pc-windows-msvc` | MSVC on a Windows Arm64 runner |
| macOS x64 | `x86_64-apple-darwin` | Xcode on a macOS runner |
| macOS Arm64 | `aarch64-apple-darwin` | Xcode on a macOS Arm64 runner |
| Linux x64 glibc | `x86_64-unknown-linux-gnu` | glibc 2.28 baseline container |
| Linux Arm64 glibc | `aarch64-unknown-linux-gnu` | glibc 2.28 baseline container on an Arm64 runner |
| Linux x64 musl | `x86_64-unknown-linux-musl` | Alpine container |
| Linux Arm64 musl | `aarch64-unknown-linux-musl` | Alpine container on an Arm64 runner |

- napi-rs builds each binary against Node-API, so one binary works across every supported Node.js release line.
- Binaries are published as platform packages in `optionalDependencies` (for example `@devicelab/lite-native-linux-x64-gnu`). npm installs only the package for the host platform.
- The large graphics and network components each ship as their own platform packages:
  - Skia;
  - ANGLE and SwiftShader;
  - Dawn;
  - Cronet;
  - the realm-host engines.

  A project installs only what its profiles use.
- **Size budgets per platform:**
  - lite core under 40 MB;
  - each graphics or network component package under 60 MB;
  - each realm-host engine under 50 MB.

### Release workflow

```text
 merge to main ─> changesets "version packages" PR ─> review ─> merge
                                                         │
                                       release workflow (GitHub Actions, protected environment)
                                                         │
   build matrix (8 targets) ─> tests on each target ─> sign binaries ─> SBOMs ─> provenance
                                                         │
                         npm publish (trusted publishing, OIDC) with provenance attestations
                                                         │
                  GitHub release: archives, signatures, SBOMs, release notes, docs deploy
```

### Release pipeline security
- **Publishing:** npm trusted publishing over GitHub Actions OIDC, so there are no long-lived npm tokens. Every package carries an npm provenance attestation signed through Sigstore, linking it to the exact workflow run and commit.
- **Build integrity:**
  - releases are built by an isolated reusable workflow that meets SLSA Build Level 3;
  - every third-party action is pinned by commit SHA;
  - the release environment requires two maintainer approvals.
- **Binary signing:**
  - Windows binaries are Authenticode-signed;
  - macOS helper executables, including the network helper and the device helpers, are code-signed and notarised;
  - every release archive is signed with Sigstore cosign.
- **SBOMs:** a CycloneDX SBOM for every package and native component.
- **Dependencies:**
  - the pnpm lockfile is enforced with integrity hashes;
  - Renovate proposes updates, and each update passes the full validation pipeline before merge;
  - vendored sources (Skia, ANGLE, SwiftShader, Dawn, Cronet, engines) are pinned by commit and hash.
- **Reproducibility:** every Rust crate and every native component builds twice on separate runners, and the two outputs must be bit-identical.
- **Disclosure:** `SECURITY.md`, private GitHub security advisories, and CVE assignment through GitHub.
- **Session secrets:**
  - the network lab's CA keys are generated per session, held in memory and discarded at teardown;
  - agent-signing keys are read from `keyRef` files or a secrets manager reference;
  - grid tokens come from environment variables.

### Compatibility, deprecation and long-term support
- **API stability:**
  - stable APIs follow semver;
  - experimental APIs live under `env.experimental.*` and `devicelab/experimental` and are marked in the docs.
- **Deprecation:** a deprecated API warns at run time for at least two minor releases and at least 12 weeks before removal in a major release. The warning names the replacement and links to a migration guide.
- **Schemas:** the profile, report and evidence schemas carry `schemaVersion`.
  - `devicelab profile migrate` upgrades profile files.
  - Readers accept the previous two schema versions.
- **Long-term support:**
  - one LTS line per year, supported for 18 months with security fixes and data releases;
  - the LTS line tracks Chrome's Extended Stable and Firefox ESR alongside the regular channels.

### Acceptance criteria
- 100% of published packages carry verified provenance.
- 100% of release archives verify with cosign.
- 100% of native components are reproducible across two builds.
- Every stable browser release has its data release within 72 hours.

## Roadmap after v1.0
- **Lite mode phases:**
  - **L4, platform services:** the family network transports, storage, navigation, workers, input, media with every codec and key system, browser UI, extensions, simulated devices, snapshots and replay, and the CDP endpoint.
  - **L5, parity hardening:** differential fuzzing and web-platform-tests agreement, directory by directory.
  - **L6, engine families:** pinned V8, SpiderMonkey and JavaScriptCore, wgpu, and the Firefox and Apple network transports.

  These continue until every profile meets the parity bar, and the dashboard shows progress week by week.
- **Mobile profiles on real engines:**
  - Chrome on Android emulators and devices;
  - Mobile Safari in the iOS Simulator and on devices;
  - the same profiles in lite mode.
- **More desktop profiles:** macOS, ChromeOS and more Linux desktop profiles, validated on matching hosts.
- **WebDriver BiDi:** the single cross-browser protocol for full mode, as browser support grows.
- **Older browser versions** across every family, for regression testing against the versions still in the field.
- **devicelab Cloud:** the grid, render farm and device farm as a hosted service. Any team can run every profile on its real GPU and device without owning the hardware, with a hosted dashboard for their parity and accuracy runs.

## Exit criteria
- A new user goes from `npm install` to a passing lite test in under 3 minutes, and to a passing full test in under 6 minutes including the browser download, measured on clean Windows, macOS and Linux machines.
- The same test file passes in both engines for every profile that meets the parity bar.
- Every API, CLI command, configuration key and error code is documented with tested examples.
- Releases are signed, attested and reproducible, and data releases follow every stable browser release within 72 hours.
