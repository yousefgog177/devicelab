# Sub-plan 2: Architecture, project structure and file organization

## Goal
Fix the shape of the system before any feature work: the languages and tools, the packages and crates and how they depend on each other, the interfaces both engines implement, the applied report, the process and IPC model, how native components are built and shipped, devicelab's own security model, observability, configuration, errors and versioning. Every later piece of work builds on the names defined here, and every significant choice is recorded as an ADR.

## Tech stack

### Summary
- TypeScript in strict mode, on Node.js, for the public API, the lite-mode DOM and runtime, profiles, rules and tooling.
- Rust for the lite-mode native core, built with napi-rs: style (Stylo), layout (Taffy plus devicelab's own inline, float, table, positioned and fragmentation layout), text (HarfBuzz, ICU segmentation), paint (Skia), and the network lab.
- C++ components linked through thin Rust bindings: ANGLE, SwiftShader, Dawn, Cronet.
- pnpm workspaces with Turborepo for the monorepo, Cargo workspaces for the native crates, Vitest for TypeScript tests, `cargo nextest` for Rust, Biome for linting and formatting.
- Zod for the profile schema, with JSON Schema exported for editors and other languages.
- Playwright, Puppeteer over WebDriver BiDi and safaridriver for full mode, all driven through `@devicelab/instrumentation`, which also holds devicelab's own CDP and BiDi clients for commands those libraries don't wrap.
- Prebuilt native binaries for every supported platform (Windows x64 and Arm64, macOS x64 and Arm64, Linux x64 and Arm64, glibc and musl), published as optional dependencies, so installing devicelab needs no compiler.
- Changesets for versioning and releases; GitHub Actions for CI, plus self-hosted runners for the OS-matched reference host pool and GPU hosts.

### Choices
| Area | Choice | Version policy | Why |
|---|---|---|---|
| API language | TypeScript, `strict`, `exactOptionalPropertyTypes`, ES2024 target | Latest stable compiler on release day | Typed public API; one language for the DOM, runtime and tools |
| Host runtime | Node.js | The current LTS line is the reference; every LTS line in support runs in CI | V8 underneath for the `node-v8` realm host; Node-API for native code; `vm`, `worker_threads`, `inspector` and `v8` modules |
| Native core | Rust stable, edition 2024 | Latest stable toolchain, MSRV pinned per devicelab release | Memory safety where untrusted page input is parsed; Stylo, Taffy, html5ever, neqo, wgpu, fontations and ICU4X are Rust |
| Node binding | napi-rs 3 | Latest napi-rs 3.x | ABI-stable across Node versions, so one prebuild serves every Node line; threadsafe functions; async tasks; zero-copy `Buffer` and `ArrayBuffer` access |
| C++ components | Skia, ANGLE, SwiftShader, Dawn, Cronet from pinned revisions | Each pin moves with the Chromium milestone it tracks | They are the browsers' own components, built with the browsers' own build arguments |
| C++ builds | GN and Ninja for Skia, ANGLE, Dawn and Cronet; CMake for SwiftShader; `depot_tools` (`gclient`) for checkouts | Toolchain pinned to the clang revision Chromium pins for that milestone | Builds exactly as upstream builds |
| Monorepo | pnpm workspaces, Turborepo task graph with remote cache | `packageManager` field pins pnpm | Strict dependency isolation, fast installs, cached task graph |
| Rust workspace | Cargo workspace with `cargo-nextest`, `cargo-deny`, `cargo-llvm-cov`, `cargo-fuzz` | Lockfile committed | Parallel tests, licence and advisory gates, coverage, fuzzing |
| Tests | Vitest (unit, contract), Playwright Test (end-to-end full mode), `cargo nextest`, web-platform-tests runners in `@devicelab/validate` | Latest majors | Vitest also hosts the `devicelab` test environment users adopt |
| Lint and format | Biome; `clippy -D warnings`; `rustfmt` | Latest | One fast tool for TypeScript and JSON |
| Schema | Zod 4, with `z.toJSONSchema()` export | `schemaVersion` in every profile | Runtime validation with inferred types; JSON Schema for editors and other languages |
| Automation | `@devicelab/instrumentation` over CDP, WebDriver BiDi and safaridriver, with Playwright and Puppeteer as launch helpers | Driver versions pinned per browser version range | One protocol layer for both engines |
| Serialisation | JSON for profiles and reports; MessagePack frames for local IPC; Protocol Buffers over gRPC for the grid | Wire versions negotiated at connect | Readable where people read; compact where machines talk |
| Observability | OpenTelemetry (JavaScript SDK; Rust `tracing` with `tracing-opentelemetry`), OTLP export | Latest stable SDKs | One trace across TypeScript, Rust and remote hosts |
| Release | Changesets, npm provenance through Sigstore, GitHub Actions, self-hosted runners | — | Per-package semver with generated changelogs and verifiable builds |

### Usage
Contributors bootstrap the repository with one command, and every task runs through Turborepo so local and CI runs share the cache:
```sh
corepack enable && pnpm install          # installs workspace packages and the matching native prebuilds
pnpm turbo run build test --filter=...[origin/main]   # builds and tests only what changed
cargo nextest run --workspace            # native tests
```

## Packages
Each package lists what it does, who calls it, and how it's used. Test authors install only `devicelab` (and optionally `@devicelab/cli`); every other package is pulled in by it, or used directly by contributors, data maintainers and CI.

### Packages test authors use directly
**`devicelab`**: the package users install; it exports `launch()`, `defineConfig()` and the test-runner environments, and loads the engine a test asks for. *Called by:* test code, test-runner configs, the CLI.
```ts
import { launch } from 'devicelab';
await using env = await launch('linux-chrome-stable-1080p', { engine: 'lite' });
const page = await env.newPage();
await page.goto('https://app.test/');
```

**`@devicelab/cli`**: the command-line tool. *Called by:* developers and CI scripts.
```sh
npx devicelab launch win11-edge-stable-rtx3060-1440p      # headed session for manual exploration
npx devicelab report linux-chrome-stable-1080p --engine lite
npx devicelab doctor                                        # browsers, native binaries, GPU backends, resource controls
```

**`@devicelab/validate`**: the spec test runners, real-device comparison, the lite-versus-full parity harness, differential fuzzing and scoring. *Called by:* CI, the CLI (`devicelab validate`, `devicelab parity`), profile authors checking a new profile.
```ts
import { runParity } from '@devicelab/validate';
const result = await runParity('linux-chrome-stable-1080p', { suites: ['probe', 'wpt:css/css-grid', 'reference:layout'] });
console.log(result.score.areas.cssLayout, result.mismatches.length);
```

**`@devicelab/netlab`**: the network lab: local controlled servers with a per-run test CA and CT logs, TLS servers in `crates/netlab-tls`, QUIC and HTTP/3 servers in `crates/netlab-quic`, DNS and DoH, socket shaping, and a connection recorder that captures each ClientHello with a JA4-style summary. *Called by:* tests through `env.netlab` (when `launch(…, { netlab: true })`), the CLI (`devicelab netlab serve`), the parity harness.
```ts
const site = await env.netlab!.serve({ host: 'pq.app.test', tls: { versions: ['1.3'], groups: ['X25519MLKEM768'] }, http: ['h2', 'h3'] });
await page.goto(site.url);
expect(env.netlab!.lastHandshake(site)).toMatchObject({ group: 'X25519MLKEM768', alpn: 'h2' });
```

**`@devicelab/snapshots`**: environment snapshots and record-and-replay. *Called by:* tests through `env.snapshot()` and `launch(…, { snapshot, record })`, the CLI (`devicelab replay`).
```ts
const env = await launch(profile, { engine: 'lite', clock: 'virtual', record: true });
await loginFlow(await env.newPage());
await env.snapshot('after-login');
const branch = await launch(profile, { engine: 'lite', snapshot: 'after-login' });
```

**`@devicelab/profiles`**: curated profile parts, composed profiles, matrices and their source records. *Called by:* `launch()` when given a profile id, the CLI (`devicelab profile new --from …`), data maintainers.
```ts
import { resolveProfile } from '@devicelab/profiles';
const p = await resolveProfile('win11-edge-stable-rtx3060-1440p');   // composed, rule-checked, with sources
```

### Packages that define contracts and data
**`@devicelab/api`**: the shared `Runtime`, `Page`, `Locator`, `Frame`, `Worker`, `Instrumentation` and `Report` interfaces, implemented by both engines. *Called by:* both engines (they implement it), `devicelab` (re-exports its types), third-party tools typing against devicelab.
```ts
import type { Page } from '@devicelab/api';
export async function expectNoLayoutShift(page: Page) {
  const cls = await page.evaluate(() => new Promise<number>(r => {
    let v = 0; new PerformanceObserver(l => l.getEntries().forEach((e: any) => (v += e.value))).observe({ type: 'layout-shift', buffered: true });
    setTimeout(() => r(v), 1000);
  }));
  if (cls > 0.1) throw new Error(`CLS ${cls}`);
}
```

**`@devicelab/schema`**: profile types, the Zod schema and the exported JSON Schema, including the `network` and `automation` sections. *Called by:* `@devicelab/profiles`, `launch()` (validates inline profiles), editors (through `$schema`), other languages (through the JSON Schema).
```ts
import { Profile } from '@devicelab/schema';
const parsed = Profile.parse(JSON.parse(await readFile('my-profile.json', 'utf8')));
```
```json
{ "$schema": "https://devicelab.dev/schema/profile.json", "extends": "linux-chrome-stable-base", "locale": "de-DE",
  "automation": { "protocol": "cdp", "sessionBehaviour": "ordinary", "variations": "seed", "variationsSeed": "seeds/chrome-131-stable.bin",
                  "agentSignature": { "enabled": true, "keyRef": "env:DEVICELAB_AGENT_KEY", "signatureAgent": "https://qa.example/.well-known/http-message-signatures-directory" } } }
```

**`@devicelab/rules`**: the consistency rules engine; each rule cites a spec or data source. *Called by:* `@devicelab/profiles` on every composition, `launch()` on overrides and runtime updates, CI over every composed profile, `devicelab profile lint`.
```ts
import { checkProfile } from '@devicelab/rules';
const { violations } = checkProfile(p);   // [{ rule: 'hardware.concurrency-le-threads', path: 'cpu', cites: 'https://…' }]
```

**`@devicelab/surface`**: the platform surface per browser version (Web IDL, exposure sets, CSS property and value tables, user-agent stylesheets, form defaults, exception-message templates), generated from Web IDL, browser-compat-data and each browser's own source files. *Called by:* lite mode's bindings generator and CSS gating, the rules engine, the probe page's expectations.
```ts
import { surfaceFor } from '@devicelab/surface';
const s = await surfaceFor({ browser: 'chrome', version: '131.0.6778.85' });
s.interfaces.get('GPU');           // { exposure: ['Window', 'DedicatedWorker', 'SharedWorker', 'ServiceWorker'], secureContext: true }
s.css.supports('anchor-name');     // true
```

**`@devicelab/graphics`**: Canvas, WebGL and WebGPU capability data and logic, shared by both engines. *Called by:* full mode (GPU switches, limit checks), lite mode's `GpuBackend`s (limit configuration), the rules engine.
```ts
import { webglProfileFor } from '@devicelab/graphics';
const wgl = webglProfileFor(p.gpu, { browser: p.browser, angleBackend: 'd3d11' });   // limits, extensions, renderer strings
```

### Packages that do the work
**`@devicelab/perf`**: CPU, memory, I/O and network shaping, calibration and virtual time. *Called by:* both runtimes at launch, `env.update()` for runtime shaping changes, `devicelab calibrate`.
```ts
import { calibrate } from '@devicelab/perf';
await calibrate({ target: 'cpu/intel-core-i5-8250u', benchmarks: ['speedometer3', 'jetstream'] });   // stored per host and browser version
```

**`@devicelab/instrumentation`**: the automation protocol layer shared by both engines: CDP, WebDriver BiDi and safaridriver session plumbing; target auto-attach and initialisation; isolated worlds for devicelab's own scripts; keeping every automation indicator from the page and recording the launching-side-only `automation` section of the applied report; the detection-system compatibility harness; agent signing with HTTP Message Signatures (RFC 9421) and the Web Bot Auth `Signature-Agent` header. *Called by:* `@devicelab/full` for every protocol command, `@devicelab/lite-cdp`, tests through `env.instrumentation`.
```ts
await env.instrumentation.addInitScript(probeSource, { world: 'isolated', realms: ['window', 'iframe', 'dedicated', 'service'] });
const metrics = await env.instrumentation.raw().send('Performance.getMetrics');
env.report().toJSON().automation.indicators;   // [{ name: 'navigator.webdriver', pageVisibleValue: false, sessionIsAutomated: true, source: 'spec' }, …] — launching side only
```

**`@devicelab/full`**: the real-browser runtime (browser acquisition and version pinning, launch configuration, resource containers), driving browsers through `@devicelab/instrumentation`. *Called by:* `devicelab` when `engine: 'full'`.
```ts
await using env = await launch('win11-edge-stable-rtx3060-1440p', { engine: 'full', headless: false });
```

**`@devicelab/lite`**: the lite-mode runtime: DOM, bindings, event loop, browsing contexts, workers and the `Page` API. *Called by:* `devicelab` when `engine: 'lite'`, and the Vitest, Jest and `node:test` environments.
```ts
// vitest.config.ts
export default { test: { environment: 'devicelab', environmentOptions: { profile: 'linux-chrome-stable-1080p' } } };
```

**`@devicelab/lite-native`**: the Rust core for style, layout, text and paint. *Called by:* `@devicelab/lite` through the host-call table; users see it as speed and as `area.css.*`, `area.layout.*` and `area.paint.*` report entries.
```ts
// inside @devicelab/lite: the DOM flushes batched mutations, then asks for geometry
native.applyMutations(doc.id, mutationBuffer);
const rect = native.boundingClientRect(doc.id, node.id);   // runs style and layout first if dirty
```

**`@devicelab/lite-gpu`**: the `GpuBackend` implementations (ANGLE and Dawn on SwiftShader or the host GPU, the render-farm client, and wgpu). *Called by:* lite canvas, WebGL and WebGPU bindings. *Selected by:* the `gpu` launch option.
```ts
await launch(p, { engine: 'lite', gpu: 'host' });   // 'swiftshader' (default), 'host', 'farm', 'wgpu'
```

**`@devicelab/lite-realm`**: the `RealmHost` implementations (`node-v8`, `pinned-v8`, `spidermonkey`, `javascriptcore`). *Called by:* lite's browsing-context manager. *Selected by:* the `realm` launch option.
```ts
await launch('linux-firefox-stable-1080p', { engine: 'lite', realm: 'spidermonkey' });
```

**`@devicelab/lite-net`**: fetch semantics, cookies, the HTTP cache, storage and the `NetTransport` implementations: `cronet` (Chromium's `//net` through Cronet), `gecko-components` (Firefox's Necko, neqo and NSS in the `devicelab-necko-host` process), `apple` (the `devicelab-net-apple` helper) and `node`. *Called by:* lite's fetch, navigation, WebSocket, WebTransport and storage bindings. *Selected by:* the `transport` launch option and the profile's `network` section.
```ts
await launch(p, { engine: 'lite', transport: 'cronet' });
env.report().entry('network.transport');   // { applied: 'cronet', mechanism: 'real-component', mechanismDetail: 'Cronet at the profile's milestone, BoringSSL' }
```

**`@devicelab/lite-media`**: the media pipeline, codecs, MSE, EME with Clear Key, WebCodecs and Web Audio. *Called by:* lite's media element, MSE, EME, WebCodecs and Web Audio bindings; tests through `env.devices` for capture streams.
```ts
await env.devices.camera('integrated-hd').play('fixtures/scan.y4m');
```

**`@devicelab/lite-cdp`**: a Chrome DevTools Protocol endpoint for lite mode, so DevTools, Puppeteer and Playwright's `connectOverCDP` can attach to a lite session; it also serves a WebDriver BiDi endpoint over the same internals. *Called by:* external tools. *Turned on by:* `launch(…, { devtools: true })` or `devicelab launch --engine lite --devtools`.
```ts
const env = await launch(p, { engine: 'lite', devtools: true });
const browser = await chromium.connectOverCDP(env.endpoints!.cdp);   // Playwright attaches to the lite session
```

**`@devicelab/render-farm`**: remote GPU rendering on real GPUs of each profile's model, over Dawn's wire protocol for WebGPU and a GLES command stream for WebGL. *Called by:* the `farm` `GpuBackend`. *Turned on by:* `gpu: 'farm'` with a grid endpoint.
```ts
await launch(p, { engine: 'lite', gpu: 'farm', grid: { endpoint: 'https://grid.internal' } });
```

**`@devicelab/grid`**: schedules sessions across the host pool and device farm by OS, GPU, CPU speed and core count. *Called by:* `launch()` when `grid` is set, the CLI (`devicelab grid status`), CI matrices.
```ts
await launch('macos15-safari-m2-retina', { engine: 'full', grid: { require: ['os', 'gpu'] } });
```

**`@devicelab/vdev`**: OS-level virtual devices (HID, USB, cameras, microphones, gamepads, serial) that real browsers see as hardware. *Called by:* `@devicelab/full` on hosts with the virtual-device drivers loaded; tests through `env.devices`.
```ts
const pad = await env.devices.gamepad('gamepad/xbox-series');   // a virtual HID gamepad (uhid on a Linux host)
await pad.press('A');
```

**`@devicelab/chromium`**: the devicelab Chromium build, which reads the profile natively at each value's source of truth. *Called by:* `@devicelab/full` when the launch asks for it.
```ts
await launch(p, { engine: 'full', browser: { build: 'devicelab' } });
```

**`@devicelab/webkit-builds`**: WebKit built from each Safari release's source tag. *Called by:* `@devicelab/full` for Safari profiles on Windows and Linux hosts.
```ts
await launch('macos15-safari-m2-retina', { engine: 'full', browser: { build: 'webkit-source-tag' } });
```

**`@devicelab/extensions`**: Manifest V3 and WebExtensions runtimes for lite mode. *Called by:* lite mode when the profile lists extensions.
```json
"browser": { "extensions": [{ "path": "extensions/my-blocker", "kind": "mv3" }] }
```

**`@devicelab/harvest`**: the harvest probe and its collectors (native theme, fonts, voices, codecs, keyboard maps, Media Capabilities answers, reference renders). *Called by:* `devicelab harvest`, nightly CI on the reference host pool; its records feed `@devicelab/data-pipeline`.
```sh
npx devicelab harvest win11-chrome-stable-1080p --out reference/harvest/
```

**`@devicelab/data-pipeline`**: research ingestion, normalization, cross-checking, the review queue, and the harvest pipeline that captures data from full mode. *Called by:* data maintainers and scheduled CI jobs.
```sh
npx devicelab data pull gpuinfo && npx devicelab data review    # CLI diff view of flagged records
```

**`apps/dashboard`**: the accuracy, parity and capability dashboard. *Used by:* everyone choosing a profile or tracking parity; it reads the report and score artefacts CI publishes.

**`apps/docs`**: the documentation site, including the capability matrix generated from `docs/limits.json` and the applied reports. *Used by:* users and contributors.

### Rust crates
| Crate | Contents | Consumed by |
|---|---|---|
| `crates/lite-core` | napi-rs entry point, DOM mirror, host-call dispatcher, per-document thread | `@devicelab/lite-native` |
| `crates/lite-style` | Stylo integration (`TElement`, `TNode`, `TDocument` and `TShadowRoot` implementations, stylist, invalidation), per-version feature gating | `lite-core` |
| `crates/lite-layout` | Taffy integration plus inline, float, table, positioned, multi-column and fragmentation layout; engine-unit arithmetic | `lite-core` |
| `crates/lite-text` | HarfBuzz shaping, ICU segmentation and bidi, font matching and fallback, the glyph-service strike client and strike cache | `lite-layout`, `lite-paint` |
| `crates/lite-paint` | Display lists, layers, compositor, Skia raster, screenshot encoding | `lite-core` |
| `crates/lite-image` | Image decoders and colour management | `lite-paint`, `lite-gpu` |
| `crates/lite-gpu` | ANGLE, Dawn, SwiftShader and wgpu bindings; render-farm client | `@devicelab/lite-gpu` |
| `crates/lite-net` | Cookie jar, HTTP cache, the `NetTransport` dispatcher, and the IPC protocols to the `devicelab-necko-host` process and the `devicelab-net-apple` helper | `@devicelab/lite-net` |
| `crates/lite-net-cronet` | Cronet bindings, with the `cronet_devicelab_ext` extension that passes trust anchors, client certificates, DNS rules and connection timing | `@devicelab/lite-net` |
| `crates/lite-storage` | IndexedDB engine on SQLite, Cache API store, OPFS, quota accounting | `@devicelab/lite` |
| `crates/lite-media` | Demuxers, decoder bindings, MSE buffering, Clear Key CDM | `@devicelab/lite-media` |
| `crates/realm-pinned-v8` | Out-of-process realm host on `rusty_v8`, linked with the native core | `@devicelab/lite-realm` |
| `crates/realm-spidermonkey` | Out-of-process realm host on `mozjs`, linked with the native core | `@devicelab/lite-realm` |
| `crates/realm-jsc` | Out-of-process realm host on the JavaScriptCore C API, linked with the native core | `@devicelab/lite-realm` |
| `crates/replay` | Record-and-replay log format, writer, reader and divergence checker | `@devicelab/snapshots` |
| `crates/netlab` | Lab orchestration: CA, CT logs, DNS and DoH, socket shaping, connection recorder, ClientHello capture with a JA4-style summary | `@devicelab/netlab` |
| `crates/netlab-tls` | Lab TLS servers on BoringSSL, OpenSSL and rustls, each scenario naming the library it needs | `crates/netlab` |
| `crates/netlab-quic` | Lab QUIC and HTTP/3 servers on quiche, ngtcp2 with nghttp3, and neqo | `crates/netlab` |
| `crates/vdev` | The USB/IP device emulator (USB and CDC-ACM serial devices) and the user-space sides of `uhid`, Virtual HID Framework and DriverKit HID devices, `v4l2loopback` cameras and PipeWire audio nodes | `@devicelab/vdev` |

**Usage.** Each crate exposes a Rust API to its owning crate and nothing to JavaScript directly; `crates/lite-core` is the only napi-rs module in the lite core, so the JavaScript surface stays one generated host-call table:
```rust
#[napi]
pub fn bounding_client_rect(doc: u32, node: u32) -> napi::Result<Rect> {
    let doc = DOCS.get(doc)?;
    doc.ensure_layout()?;                     // style + layout if dirty
    Ok(doc.layout.border_box(NodeId(node)).to_css_rect())
}
```

### Package dependency graph
Arrows point from a package to what it depends on. The contracts (`@devicelab/api`, `@devicelab/schema`) sit at the bottom, so both engines and every tool share them.

```text
                                   devicelab
                                  /        \
                        @devicelab/full    @devicelab/lite ──────────────┐
                          │    │   \        │   │    │   \              │
                          │    │    \       │   │    │    @devicelab/lite-cdp
                          │    │     \      │   │    │         │
     @devicelab/grid ◄─────┘    │   @devicelab/instrumentation ◄─┘
     @devicelab/vdev ◄──────────┤          │
     @devicelab/chromium ◄──────┤          │
     @devicelab/webkit-builds ◄─┘          │
                                          │
   @devicelab/lite-native  @devicelab/lite-realm  @devicelab/lite-gpu  @devicelab/lite-net  @devicelab/lite-media
            │                    │                    │                   │                  │
            └──────── crates/* ──┴────────────────────┴───────────────────┴──────────────────┘
                                          │
     @devicelab/perf   @devicelab/graphics   @devicelab/surface   @devicelab/netlab   @devicelab/snapshots
            \                 |                  |                  |                 /
             └────────────────┴──────── @devicelab/api ──────────────┴────────────────┘
                                             │
                          @devicelab/rules ── @devicelab/schema ── @devicelab/profiles
                                             │
                                   @devicelab/data-pipeline ── @devicelab/harvest

   @devicelab/validate ──► devicelab, @devicelab/netlab, @devicelab/harvest
   @devicelab/cli      ──► devicelab, @devicelab/validate, @devicelab/grid, @devicelab/data-pipeline
   apps/dashboard, apps/docs ──► report and score artefacts (no runtime imports)
```

Dependency rules, enforced in CI by a dependency-cruiser configuration:
- `@devicelab/api` and `@devicelab/schema` depend only on Zod.
- The two engines share behaviour through `@devicelab/instrumentation`, `@devicelab/perf`, `@devicelab/graphics` and `@devicelab/surface`, and import nothing from each other.
- Native crates are reached through their owning package.
- Profile data packages contain data only, so a data release changes data alone.

**Usage.** `pnpm turbo run lint:deps` checks the rules; a pull request that adds an edge outside them fails with the offending import path.

## Folder tree
```text
devicelab/
  PLAN.md
  plans/                  01-research.md … 13-lastplan.md
  research/               research notes, sources, decisions, extracted browser data
    specs/  browsers/  network/  automation/  decisions.md
  docs/
    adr/                  architecture decision records 0001–0021
    guides/
    limits.json           support levels as data, read by the docs site and dashboard
  packages/
    devicelab/  api/  schema/  rules/  profiles/  surface/  data-pipeline/  harvest/
    graphics/  perf/  instrumentation/  full/  lite/  lite-native/  lite-gpu/
    lite-realm/  lite-net/  lite-media/  lite-cdp/  netlab/  render-farm/  grid/
    vdev/  chromium/  webkit-builds/  extensions/  snapshots/  validate/  cli/
  crates/                 Rust crates behind the native packages
    lite-core/  lite-style/  lite-layout/  lite-text/  lite-paint/  lite-image/
    lite-gpu/  lite-net/  lite-net-cronet/  lite-storage/  lite-media/
    realm-pinned-v8/  realm-spidermonkey/  realm-jsc/  replay/
    netlab/  netlab-tls/  netlab-quic/  vdev/
  third_party/            pinned sources and build scripts
    pins.json             revision, source URL and content hash of every component
    skia/  angle/  swiftshader/  dawn/  cronet/  boringssl/  icu/  harfbuzz/
  profiles/
    parts/
      cpu/  gpu/  display/  os/  browser/  fonts/  theme/  network/  devices/  automation/
    composed/             full profiles built from parts
    matrices/             matrix files that generate profile sets
  reference/
    pages/                reference page suite
    scenes/               Canvas, WebGL and WebGPU scenes
    netlab/               network scenarios and expected outcomes per browser version
    automation/           automation-indicator expectations per browser version and protocol
    captures/             real-device captures (Git LFS)
    harvest/              harvested OS and browser data
    parity/               differential corpus and minimal reproductions
  apps/
    dashboard/  docs/
  tools/                  CI and maintenance scripts, collectors
  .github/workflows/
```

## Core interfaces
The sketches below are the starting point for ADRs 7–11 and 17; the ADRs fix the final field names. Every interface lives in `@devicelab/api`, and one contract test suite runs each against both engines.

### `launch()` and the session
`launch(profile, options)` returns a session: pages to drive, plus the applied report. Options choose the engine (`lite` or `full`) and, in lite mode, the realm host, GPU backend and network transport; each has a default per profile.

```ts
export type EngineKind = 'lite' | 'full';
export type RealmHostId = 'node-v8' | 'pinned-v8' | 'spidermonkey' | 'javascriptcore';
export type GpuBackendId = 'swiftshader' | 'host' | 'farm' | 'wgpu';
export type TransportId = 'node' | 'cronet' | 'gecko-components' | 'apple';
export type ClockMode = 'real' | 'throttled' | 'virtual';

export interface LaunchOptions {
  engine?: EngineKind;
  realm?: RealmHostId;                    // lite
  isolation?: 'in-process' | 'worker-process';   // lite: where agent clusters run
  gpu?: GpuBackendId;                     // lite
  transport?: TransportId;                // lite
  clock?: ClockMode;
  netlab?: boolean | NetlabOptions;
  snapshot?: string | SnapshotRef;
  record?: boolean | RecordOptions;
  grid?: boolean | GridPlacement;
  devtools?: boolean;                     // lite: serve CDP and BiDi endpoints
  headless?: boolean;                     // full
  browser?: { build?: 'stock' | 'devicelab' | 'webkit-source-tag'; channel?: string };   // full
  overrides?: DeepPartial<Profile>;       // checked by the rules engine
  trace?: boolean | TraceOptions;
  signal?: AbortSignal;
}

export declare function launch(profile: string | Profile, options?: LaunchOptions): Promise<Session>;

export interface Session extends AsyncDisposable {
  readonly id: string;
  readonly engine: EngineKind;
  readonly profile: ResolvedProfile;
  readonly clock: Clock;
  readonly devices: DeviceControl;
  readonly instrumentation: Instrumentation;
  readonly netlab?: NetLab;
  readonly endpoints?: { cdp?: string; bidi?: string };
  newContext(options?: ContextOptions): Promise<BrowserContext>;
  newPage(): Promise<Page>;
  update(patch: DeepPartial<Profile>): Promise<UpdateResult>;
  snapshot(name: string): Promise<SnapshotRef>;
  report(): Report;
  close(): Promise<void>;
}
```

**Usage.** Test code calls `launch()` once per test or per worker, drives pages, and reads the report:
```ts
await using env = await launch('win11-edge-stable-rtx3060-1440p', { engine: 'lite', clock: 'virtual' });
const page = await env.newPage();
await page.goto('https://app.test/');
await env.update({ theme: { colorScheme: 'dark' } });     // fires the same change events a browser fires
expect(env.report().entry('theme.colorScheme')?.status).toBe('exact');
```

### `Runtime`
Each engine package exports one `Runtime`. `devicelab` selects it, resolves defaults and hands it a context with shared services.

```ts
export interface Runtime {
  readonly kind: EngineKind;
  plan(profile: ResolvedProfile, options: LaunchOptions): CapabilityPlan;   // what each field will get, before launch
  start(profile: ResolvedProfile, options: ResolvedLaunchOptions, ctx: RuntimeContext): Promise<Session>;
}

export interface RuntimeContext {
  readonly reporter: ReportBuilder;
  readonly tracer: Tracer;              // OpenTelemetry
  readonly perf: PerfShaper;
  readonly surface: SurfaceStore;
  readonly netlab?: NetLab;
  readonly grid?: GridClient;
}
```

**Usage.** `launch()` is the only caller; users reach `plan()` through the CLI to see a capability plan before running anything:
```ts
const runtime = (await import(options.engine === 'full' ? '@devicelab/full' : '@devicelab/lite')).default as Runtime;
const plan = runtime.plan(resolved, options);
const session = await runtime.start(resolved, resolvedOptions, ctx);
```
```sh
npx devicelab report linux-chrome-stable-1080p --engine lite --plan   # per field: expected status and mechanism
```

### `BrowserContext`, `Page`, `Frame`, `Locator`, `Worker`
```ts
export interface BrowserContext extends AsyncDisposable {
  newPage(): Promise<Page>;
  pages(): Page[];
  cookies(urls?: string[]): Promise<Cookie[]>;
  addCookies(cookies: Cookie[]): Promise<void>;
  grantPermissions(perms: PermissionName[], opts?: { origin?: string }): Promise<void>;
  storageState(): Promise<StorageState>;
  route(matcher: UrlMatcher, handler: RouteHandler): Promise<Disposable>;
  on(event: 'page' | 'serviceworker' | 'request' | 'response', cb: (...a: any[]) => void): Disposable;
}

export interface Page extends AsyncDisposable {
  readonly mainFrame: Frame;
  frames(): Frame[];
  workers(): Worker[];
  goto(url: string, opts?: GotoOptions): Promise<Response | null>;
  evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg?: A, opts?: { world?: 'main' | 'isolated' }): Promise<R>;
  locator(selector: string): Locator;
  getByRole(role: AriaRole, opts?: RoleOptions): Locator;
  keyboard: Keyboard; mouse: Mouse; touchscreen: Touchscreen; pen: Pen;
  screenshot(opts?: ScreenshotOptions): Promise<Uint8Array>;
  pdf(opts?: PdfOptions): Promise<Uint8Array>;
  accessibilityTree(opts?: { interestingOnly?: boolean }): Promise<AXNode>;
  ui: BrowserUiModel;                  // permission prompts, dialogs, downloads, interstitials
  on(event: PageEvent, cb: (...a: any[]) => void): Disposable;
}

export interface Frame { url(): string; parent(): Frame | null; evaluate: Page['evaluate']; locator(s: string): Locator }
export interface Locator { click(o?: ClickOptions): Promise<void>; fill(v: string): Promise<void>; boundingBox(): Promise<Rect | null> /* … the Playwright locator surface */ }
export interface Worker { readonly kind: 'dedicated' | 'shared' | 'service'; url(): string; evaluate: Page['evaluate'] }
```

**Usage.** These are what tests touch most; the same calls work on either engine:
```ts
const ctx = await env.newContext({ storageState: 'fixtures/logged-in.json' });
const page = await ctx.newPage();
await page.goto('https://app.test/settings');
await page.getByRole('switch', { name: 'Dark mode' }).click();
const sw = page.workers().find(w => w.kind === 'service');
expect(await sw!.evaluate(() => self.registration.active?.state)).toBe('activated');
```

### `RealmHost`
Creates and runs JavaScript realms on the exact engine and version of the profile's browser: V8 pinned per Chromium release, SpiderMonkey per Firefox release, JavaScriptCore per Safari release, with Node's own V8 as the fastest host. The DOM and bindings are engine-neutral JavaScript plus a narrow host-call boundary to the native core, so every engine hosts the same DOM.

```ts
export interface RealmHost {
  readonly id: RealmHostId;
  readonly engine: { name: 'v8' | 'spidermonkey' | 'javascriptcore'; version: string; icu: string; cldr: string; tzdata: string };
  readonly placement: 'in-process' | 'worker-thread' | 'worker-process';
  createAgentCluster(init: AgentClusterInit): Promise<AgentCluster>;
}

export interface AgentClusterInit {
  key: { site: string; crossOriginIsolated: boolean };   // HTML's agent cluster key
  surface: SurfaceId;                                    // bindings bundle for browser + version
  engineFlags: string[];                                 // process-level flags (syntax gating, seeds)
  limits: { heapMB?: number; stackKB?: number };
}

export interface AgentCluster {
  createRealm(init: RealmInit): Promise<RealmHandle>;
  createWorkerAgent(init: WorkerAgentInit): Promise<AgentHandle>;
  inspector(): InspectorChannel;                         // Chrome DevTools Protocol Runtime/Debugger messages
  heapStatistics(): Promise<HeapStats>;
  terminate(reason?: string): Promise<void>;
}

export interface RealmInit {
  global: 'Window' | 'DedicatedWorkerGlobalScope' | 'SharedWorkerGlobalScope' | 'ServiceWorkerGlobalScope'
        | 'AudioWorkletGlobalScope' | 'PaintWorkletGlobalScope' | 'ShadowRealmGlobalScope';
  origin: string;
  secureContext: boolean;
  crossOriginIsolated: boolean;
  hostCalls: HostCallTable;                              // generated from crates/lite-core/hostcalls.idl
  worlds: ('main' | 'isolated')[];                       // isolated world for devicelab's own scripts
}
```

**Usage.** Lite's browsing-context manager calls it whenever a document or worker needs a global; users pick the host with `realm`, and the report records the engine and its version:
```ts
// inside @devicelab/lite
const cluster = await host.createAgentCluster({ key: { site: 'https://app.test', crossOriginIsolated: false }, surface: 'chrome-131', engineFlags: [], limits: { heapMB: 512 } });
const win = await cluster.createRealm({ global: 'Window', origin: 'https://app.test', secureContext: true, crossOriginIsolated: false, hostCalls, worlds: ['main', 'isolated'] });
```
```ts
// in a test
const env = await launch('win11-chrome-stable-1080p', { engine: 'lite', realm: 'pinned-v8' });
env.report().entry('engine.realm');   // { applied: { name: 'v8', version: '13.1.201.x' }, status: 'exact', verifiedBy: ['probe'] }
```

### `GpuBackend`
Provides Canvas 2D surfaces, WebGL contexts and WebGPU adapters on SwiftShader, on the host GPU, or remotely on a real GPU of the profile's model in the render farm, with limits and features set from the profile.

```ts
export interface GpuBackend {
  readonly id: GpuBackendId;
  probe(): Promise<{ adapters: GpuAdapterInfo[]; angleBackends: AngleBackend[]; dawnBackends: DawnBackend[] }>;
  createCanvas2DSurface(size: Size, opts: Canvas2DOptions): Promise<Canvas2DSurfaceHandle>;
  createWebGLContext(version: 1 | 2, attrs: WebGLContextAttributes, profile: WebGLProfile): Promise<WebGLContextHandle | ContextCreationError>;
  requestAdapter(opts: GPURequestAdapterOptions, profile: WebGPUProfile): Promise<GPUAdapterHandle | null>;
  simulateLoss(target: ContextId, reason: 'gpu-reset' | 'destroyed' | 'unknown'): Promise<void>;
  readback(target: SurfaceId, rect?: Rect): Promise<PixelBuffer>;
}
```

**Usage.** Lite's `<canvas>`, `WebGLRenderingContext` and `navigator.gpu` bindings call it; tests choose it with `gpu` and drive context loss through `env.devices.gpu`:
```ts
const env = await launch(p, { engine: 'lite', gpu: 'swiftshader' });
await page.goto('https://app.test/viewer');
await env.devices.gpu.loseContext({ reason: 'gpu-reset' });
await expect(page.getByText('Restoring 3D view')).toBeVisible();
```

### `NetTransport`
DNS, connections, TLS, certificate verification and HTTP/1.1, HTTP/2 and HTTP/3, under devicelab's fetch-semantics layer, on each browser family's own stack: Chromium's (Cronet, through `crates/lite-net-cronet`), Firefox's (Necko with neqo and NSS, running in the `xpcshell`-based `devicelab-necko-host` process built per Firefox release) and Apple's (URLSession and Network.framework in the `devicelab-net-apple` helper on macOS), plus Node's own stack (undici, `node:tls`, `node:quic`).

```ts
export interface NetTransport {
  readonly id: TransportId;
  readonly stack: { name: string; version: string; tls: 'boringssl' | 'nss' | 'openssl' | 'apple'; quic?: string };
  configure(network: NetworkProfile): Promise<AppliedKnob[]>;
  resolve(host: string, opts: DnsQueryOptions): Promise<DnsResult>;
  request(req: TransportRequest, signal: AbortSignal): Promise<TransportResponse>;
  openWebSocket(req: TransportRequest, protocols: string[]): Promise<WebSocketChannel>;
  openWebTransport(url: string, opts: WebTransportOptions): Promise<WebTransportSession>;
  connections(): ConnectionInfo[];
  close(): Promise<void>;
}

export interface TransportResponse {
  status: number; statusText: string;
  headers: [name: string, value: string][];            // order and case as received
  body: ReadableStream<Uint8Array>;
  protocol: 'http/1.1' | 'h2' | 'h3';
  timing: ConnectionTiming;                            // feeds PerformanceResourceTiming
  tls?: { version: string; cipher: string; group: string; alpn: string; ech: boolean; certChain: Uint8Array[] };
  remote: { address: string; port: number };
}

export interface NetError { family: 'chromium' | 'gecko' | 'webkit' | 'node'; name: string; code?: number; detail?: string }
```

**Usage.** Lite's fetch layer calls `request()` after CORS, CSP, mixed-content, HSTS and cookie processing; tests pick the transport and read what was negotiated:
```ts
const env = await launch(p, { engine: 'lite', transport: 'cronet', netlab: true });
const site = await env.netlab!.serve({ host: 'old.app.test', tls: { versions: ['1.1'] } });
const err = await (await env.newPage()).goto(site.url).catch(e => e);
expect(err.message).toContain('ERR_SSL_VERSION_OR_CIPHER_MISMATCH');
```

### `SnapshotStore`
Captures a whole environment (realm heaps, DOM, native-core state, storage, clock) for instant start, branching and deterministic replay.

```ts
export interface SnapshotStore {
  save(session: Session, name: string): Promise<SnapshotRef>;
  restore(ref: SnapshotRef, into: LaunchOptions): Promise<Session>;
  branch(ref: SnapshotRef, n: number): Promise<Session[]>;
  describe(ref: SnapshotRef): Promise<{ sizeBytes: number; profileHash: string; engineVersions: Record<string, string>; createdAt: string }>;
}
```

**Usage.** Tests call it through `env.snapshot()` and the `snapshot` launch option; a suite does the expensive setup once:
```ts
// global-setup.ts
const env = await launch(p, { engine: 'lite', clock: 'virtual', record: true });
await signIn(await env.newPage());
await env.snapshot('signed-in');
// each test
await using env = await launch(p, { engine: 'lite', snapshot: 'signed-in' });
```

### `FontProvider` and `ThemeProvider`
Font files, fallback chains, the rasterizer and its glyph service, and native-theme metrics and renderings, from profile data and the bundled font sets.

```ts
export interface FontProvider {
  readonly set: { os: string; version: string; manifestHash: string };
  families(): FontFamilyInfo[];
  match(query: FontQuery): FontFaceRef | null;                         // CSS Fonts 4 matching
  fallback(script: UnicodeScript, lang: string, generic: GenericFamily): FontFaceRef[];
  load(face: FontFaceRef): Promise<Uint8Array>;                        // verified against the manifest hash
  rasterizer(): RasterizerParams;                                      // 'directwrite' | 'coretext' | 'freetype' with the OS's parameters
  glyphService(): GlyphServiceEndpoint;                                // strike server on a host of the profile's OS (in-process when the host matches)
}

export interface ThemeProvider {
  systemColor(name: CssSystemColor, scheme: 'light' | 'dark', contrast: ContrastMode): string;
  controlMetrics(kind: FormControlKind, state: ControlState): ControlMetrics;
  scrollbar(): ScrollbarMetrics;
  paintControl(kind: FormControlKind, state: ControlState, rect: Rect, target: PaintTarget): void;
}
```

**Usage.** `crates/lite-text` and `crates/lite-paint` call them during layout and paint; users set them through the profile and check them with the CLI:
```json
"fonts": { "ref": "fonts/windows-11-26100" },
"theme": { "ref": "theme/windows-11-chromium", "colorScheme": "dark", "contrast": "more" }
```
```sh
npx devicelab fonts verify --profile win11-chrome-stable-1080p
```

### `Clock`
Real time, throttled time, or virtual time (deterministic, optionally dilated), shared by timers, animation frames, media and performance APIs.

```ts
export interface Clock {
  readonly mode: ClockMode;
  now(): number;                       // monotonic ms at the profile's timer resolution
  wallTime(): number;
  runFor(ms: number): Promise<void>;   // virtual: advance, running every due task in order
  runUntilIdle(opts?: { maxTasks?: number }): Promise<void>;
  pause(): void;
  resume(): void;
  setDilation(factor: number): void;   // virtual: scale measured task cost
}
```

**Usage.** Lite's timers, frame loop, media and `performance.now()` read it; tests advance it:
```ts
const env = await launch(p, { engine: 'lite', clock: 'virtual' });
await page.getByRole('button', { name: 'Save' }).click();
await env.clock.runFor(5_000);       // toast auto-dismisses after 4 s
await expect(page.getByRole('status')).toBeHidden();
```

### `Instrumentation` and `ProtocolAdapter`
The automation layer both engines expose. Full mode speaks CDP, WebDriver BiDi or WebDriver classic to the browser; lite mode answers the same calls in-process and through `@devicelab/lite-cdp`.

```ts
export interface Instrumentation {
  readonly protocol: 'cdp' | 'webdriver-bidi' | 'webdriver-classic' | 'lite';
  automationRecord(): AutomationRecord;                                // launching side only; feeds report.automation, never reachable from a page realm
  addInitScript(source: string, opts: { world: 'main' | 'isolated'; realms: RealmKind[] }): Promise<Disposable>;
  onTarget(cb: (t: TargetInfo) => void | Promise<void>): Disposable;  // auto-attach; the target waits until cb resolves
  agentSigning?: AgentSigner;                                          // RFC 9421 signatures when the profile enables them, off by default
  raw(): ProtocolAdapter;
}

export interface ProtocolAdapter {
  readonly transport: 'pipe' | 'websocket' | 'in-process';
  send(method: string, params?: unknown, opts?: { sessionId?: string; timeoutMs?: number }): Promise<unknown>;
  on(event: string, handler: (params: unknown, sessionId?: string) => void): Disposable;
}

export interface AutomationRecord {
  protocol: Instrumentation['protocol'];
  sessionBehaviour: 'ordinary' | 'automation-defaults';
  sessionIsAutomated: true;                                            // true on this record; never asserted to the page
  indicators: { name: string; pageVisibleValue: unknown; source: 'spec' | 'browser' | 'devicelab'; note?: string }[];
  launchSwitches: { switch: string; reason: string }[];
  deltasFromOrdinary: { area: string; ordinary: unknown; thisSession: unknown; reason: string }[];
  variations: { mode: 'none' | 'seed' | 'population'; seedHash?: string };
  agentSignature?: { enabled: boolean; signatureAgent?: string; keyId?: string };
}
```

**Usage.** Both runtimes call it internally for every protocol command; tests use it for raw protocol access and for the launching-side automation record:
```ts
env.instrumentation.onTarget(async t => { if (t.type === 'service_worker') await seedCache(t); });
const a = env.instrumentation.automationRecord();
expect(a.indicators.find(i => i.name === 'navigator.webdriver')?.pageVisibleValue).toBe(false);
expect(await env.page.evaluate(() => navigator.webdriver)).toBe(false);   // what the page itself sees
```

### `Report`
The applied report (below).

```ts
export interface Report {
  readonly schemaVersion: string;
  toJSON(): AppliedReport;
  toHTML(): string;
  entry(path: string): ReportEntry | undefined;    // 'navigator.deviceMemory', 'area.css.grid', 'automation.protocol'
  diff(other: Report): ReportDiff;
}
```

**Usage.** Tests assert on entries; CI writes the JSON next to test results; the CLI renders it:
```ts
const r = env.report();
expect(r.entry('gpu.webgl.MAX_TEXTURE_SIZE')).toMatchObject({ applied: 16384, status: 'exact' });
await writeFile('artifacts/report.json', JSON.stringify(r.toJSON()));
```
```sh
npx devicelab report --open artifacts/report.json     # HTML rendering
```

## The applied report
Every session produces an applied report. Every profile field and every feature area gets an entry with:
- **`status`:** the entry's support level, defined in ADR 10, with `exact` awarded on verification evidence.
- **`mechanism`:** how it's provided: `real-component` (the same code the target browser runs), `native-hook` (the browser's own protocol command, switch, policy or preference), `data` (sourced values), `implementation` (devicelab's or a third party's implementation of the spec), `script-override` (an in-page patch), or `host` (passed through from the host machine).
- **`verifiedBy`:** `probe`, `wpt`, `parity`, `netlab`, `real-device`, or none.
- **`measurements`:** the comparison results behind the entry (for example geometry deltas or SSIM scores).

The report also has an **`automation`** section, read only on the launching side and never reachable from code running inside the session: the protocol in use, every automation indicator that would otherwise have been present and the page-visible value it was kept from showing (`navigator.webdriver` included, always `false` to the page by default), the launch switches applied and why, the deltas from an ordinary session of the same browser, the variations (field-trial) state, and the agent-signing state. A **`network`** section records the transport, the knobs applied, and each lab-observed handshake with its ClientHello summary. The report is JSON, with an HTML rendering, and it feeds the dashboard's capability matrix (profile × engine × area).

### Schema sketch
```json
{
  "$id": "https://devicelab.dev/schema/applied-report.json",
  "type": "object",
  "required": ["schemaVersion", "session", "profile", "engine", "entries", "automation"],
  "properties": {
    "schemaVersion": { "const": "1" },
    "session": {
      "type": "object",
      "properties": {
        "id": { "type": "string" }, "startedAt": { "type": "string", "format": "date-time" },
        "host": { "type": "object", "properties": { "os": {}, "cpu": {}, "gpu": {}, "gridNode": {} } },
        "devicelabVersion": { "type": "string" }, "dataVersion": { "type": "string" }
      }
    },
    "profile": { "type": "object", "properties": { "id": {}, "hash": {}, "sources": { "type": "array" } } },
    "engine": {
      "type": "object",
      "properties": {
        "kind": { "enum": ["lite", "full"] },
        "browser": { "type": "object", "properties": { "name": {}, "version": {}, "build": {}, "executableHash": {} } },
        "realm": { "enum": ["node-v8", "pinned-v8", "spidermonkey", "javascriptcore", null] },
        "gpu": { "type": "string" }, "transport": { "type": "string" }, "clock": { "type": "string" }
      }
    },
    "entries": {
      "type": "object",
      "additionalProperties": {
        "type": "object",
        "required": ["status", "mechanism"],
        "properties": {
          "requested": {}, "applied": {}, "observed": {},
          "status": { "enum": ["exact", "approximated", "simulated", "unsupported"] },
          "mechanism": { "enum": ["real-component", "native-hook", "data", "implementation", "script-override", "host"] },
          "mechanismDetail": { "type": "string" },
          "verifiedBy": { "type": "array", "items": { "enum": ["probe", "wpt", "parity", "netlab", "real-device"] } },
          "evidence": { "type": "array", "items": { "type": "string", "format": "uri" } },
          "measurements": { "type": "object" },
          "deviation": { "type": "string" },
          "realms": { "type": "array", "items": { "enum": ["window", "iframe", "dedicated", "shared", "service", "worklet"] } }
        }
      }
    },
    "automation": {
      "type": "object",
      "required": ["protocol", "indicators", "launchSwitches", "deltasFromOrdinary"],
      "properties": {
        "protocol": { "enum": ["cdp", "webdriver-bidi", "webdriver-classic", "lite"] },
        "sessionBehaviour": { "enum": ["ordinary", "automation-defaults"] },
        "indicators": { "type": "array" },
        "launchSwitches": { "type": "array" },
        "deltasFromOrdinary": { "type": "array" },
        "variations": { "type": "object" },
        "agentSignature": { "type": "object" }
      }
    },
    "network": { "type": "object", "description": "transport, knobs applied, lab-observed handshakes with ClientHello summaries" },
    "scores": { "type": "object", "properties": { "accuracy": {}, "parity": {} } }
  }
}
```

Entry keys are dotted paths into the profile (`display.screens[0].availHeight`) or feature-area paths (`area.webgpu.limits.maxBufferSize`). An entry is `exact` when it has at least one `evidence` link from this session, or from the evidence store for the same profile hash, engine and component versions.

### Usage
```ts
const r = env.report().toJSON();
const notExact = Object.entries(r.entries).filter(([, e]) => e.status !== 'exact');
console.table(notExact.map(([k, e]) => ({ field: k, status: e.status, mechanism: e.mechanism, deviation: e.deviation })));
```
```sh
npx devicelab report win11-edge-stable-rtx3060-1440p --engine full --format table --only status!=exact
```

## Process model
- **Full mode:** one browser process tree per session, optionally inside a resource container (cgroup, job object) that enforces the profile's cores and memory.
- **Lite mode:** by default everything runs in the test's own Node.js process, with one realm per browsing context and worker threads for workers. With `isolation: 'worker-process'`, each agent-cluster group runs in its own worker process; the `pinned-v8`, `spidermonkey` and `javascriptcore` realm hosts always use worker processes, which also give crash isolation, an OS sandbox and per-group resource limits.
- **Distributed:** the grid places any session, lite or full, on the host or device that best matches its profile, and the render farm and network helpers serve lite sessions remotely, so one test run covers every OS, GPU and device class from a single machine.

### Full mode
```text
 test process (Node.js)                              resource container (cgroup v2 / job object / task policy)
 ┌─────────────────────────────────────┐             ┌──────────────────────────────────────────────────────┐
 │ test code ─► devicelab API           │             │ browser process                                      │
 │   @devicelab/full                    │  --remote-  │  ├─ renderer processes (pages, iframes, workers)      │
 │     acquisition, launch config      │  debugging- │  ├─ GPU process (ANGLE / SwiftShader / host GPU)      │
 │   @devicelab/instrumentation ────────┼──pipe or ws─┼─►├─ network service (BoringSSL, QUIC)                 │
 │     CDP / BiDi / safaridriver       │             │  └─ utility processes (audio, storage)                │
 │   report builder, tracer            │             └────────────────────────┬─────────────────────────────┘
 │   @devicelab/netlab (optional) ◄─────┼──── TLS, QUIC, DoH on loopback ───────┘
 └─────────────────────────────────────┘
```
CDP runs over `--remote-debugging-pipe` (file descriptors 3 and 4), with no listening port; WebDriver BiDi for Firefox runs over its WebSocket; safaridriver over its HTTP endpoint on the macOS host.

### Lite mode, in-process (`node-v8`)
```text
 test process (Node.js main thread)
 ┌──────────────────────────────────────────────────────────────────────────────────────────┐
 │ test code ─► Page API (@devicelab/lite)                                                   │
 │                │                                                                         │
 │   agent cluster A (Node's V8 isolate)               worker_threads                       │
 │   ┌─────────────────────────────────────┐   ┌───────────────────────────────┐            │
 │   │ vm context: top-level Window        │   │ dedicated worker (own isolate) │            │
 │   │ vm context: same-site iframe        │   │ service worker (own isolate)   │            │
 │   │ DOM + bindings (engine-neutral JS)  │   └───────────────────────────────┘            │
 │   └──────────────┬──────────────────────┘                                                │
 │                  │ host calls (Node-API, batched mutation buffer)                         │
 │   ┌──────────────▼──────────────────────────────────────────────────────────┐            │
 │   │ @devicelab/lite-native: per-document thread: style ─► layout ─► paint      │            │
 │   │   rayon pool (Stylo parallel traversal, raster tiles)                    │            │
 │   └──────────────┬───────────────────────────────┬──────────────────────────┘            │
 │        GpuBackend (ANGLE/Dawn on SwiftShader)    NetTransport (node / cronet)             │
 └──────────────────────────────────────────────────────────────────────────────────────────┘
```

### Lite mode, worker processes (`pinned-v8`, `spidermonkey`, `javascriptcore`)
```text
 test process (Node.js)                                   realm process per agent-cluster group (sandboxed)
 ┌───────────────────────────────┐   framed IPC over     ┌───────────────────────────────────────────┐
 │ Page API, report, scheduler   │◄── pipe / Unix socket ─►│ engine (V8 pinned, SpiderMonkey, JSC)     │
 │ @devicelab/lite-cdp            │    + shared-memory     │ DOM + bindings (same engine-neutral JS)   │
 │ NetTransport                  │      ring for pixels   │ native core linked in-process (Rust)      │
 └───────────────────────────────┘                        │ threads for this cluster's workers        │
                                                          └───────────────────────────────────────────┘
```
Each agent cluster lives in one process, so `SharedArrayBuffer` and `Atomics.wait` work within one address space. The IPC channel carries what an automation protocol carries between a test and a browser: commands, events, evaluated results, and pixels.

### Distributed
```text
 developer machine or CI                    grid coordinator                      capacity
 ┌──────────────────┐   gRPC (mTLS)    ┌─────────────────────┐   ┌───────────────────────────────────────┐
 │ test + devicelab  │─────────────────►│ placement: OS, GPU, │──►│ reference host pool (Win, macOS, Linux)│
 │ grid client      │◄── session ──────│ CPU speed, cores,   │──►│ render farm (GPU models, Dawn wire,    │
 └──────────────────┘    endpoint      │ device class        │   │   GLES command stream)                 │
         ▲                             └─────────────────────┘──►│ device farm (Android, iOS, laptops)    │
         │  CDP / BiDi / lite IPC tunnelled over gRPC streams     │ network helpers (shaping, Apple helper)│
         └───────────────────────────────────────────────────────┴───────────────────────────────────────┘
```

### Usage
```ts
await launch(p, { engine: 'lite' });                                   // in-process, node-v8
await launch(p, { engine: 'lite', isolation: 'worker-process' });     // node-v8 realms in a sandboxed worker process
await launch(p, { engine: 'lite', realm: 'javascriptcore' });          // always a worker process
await launch(p, { engine: 'full', grid: { require: ['os', 'gpu', 'cores'] } });
```
`devicelab doctor` prints the placements this host supports; the report's `session.host` and `engine` entries record the placement used.

### IPC channels
| Channel | Used for | Performance |
|---|---|---|
| Node-API calls (napi-rs) | JavaScript ↔ native core in-process; `ArrayBuffer`s passed without copies | 50–200 ns per call; DOM mutations batched into one call per flush |
| `worker_threads` with `MessagePort` | Workers and worklets in lite mode; structured clone, transferables and `SharedArrayBuffer` | 10–50 µs per message; transfers are zero-copy |
| Pipes | Full-mode CDP (`--remote-debugging-pipe`); lite worker-process control | 20–80 µs per round trip |
| Unix domain sockets and Windows named pipes | Lite worker processes, the Apple helper, the local netlab control plane, with peer-credential checks | 20–80 µs per round trip |
| Shared-memory ring buffers | Pixels, audio frames and large bodies between processes | Memory bandwidth; no serialisation |
| WebSocket | CDP and BiDi endpoints for external tools, bound to loopback with a random token in the path | ~100 µs per round trip |
| gRPC over HTTP/2 with mTLS | Grid control and data streams | Network-bound |

Local framing is a 4-byte length, a MessagePack header (channel, id, kind) and a body; payloads over 64 KiB go through the shared-memory ring, and the frame carries a handle.

**Usage.** Channels are internal; `DEVICELAB_TRACE_IPC=1` adds a span per IPC message to the session trace, and `devicelab doctor --ipc` measures round-trip times on the current host.

## Native build and distribution

### Builds
- **napi-rs prebuilds:** one npm package per target (`@devicelab/lite-native-win32-x64-msvc`, `-win32-arm64-msvc`, `-darwin-x64`, `-darwin-arm64`, `-linux-x64-gnu`, `-linux-x64-musl`, `-linux-arm64-gnu`, `-linux-arm64-musl`), declared as `optionalDependencies` with `os`, `cpu` and `libc` fields, so npm installs only the matching one.
- **Cross-compilation:** Linux targets through `cargo-zigbuild`, which pins the glibc floor (2.28) and builds musl targets; Windows targets on native Windows runners with MSVC; macOS targets on native Apple-silicon and Intel runners, ad-hoc signed by the linker, with the Apple helper executable signed and notarised.
- **C++ components:** Skia, ANGLE, Dawn and Cronet build with GN and Ninja from `gclient` checkouts at the revision in `third_party/pins.json`; SwiftShader builds with CMake. Each component builds once per pin per target in CI and is published as a content-addressed artefact.
- **Pinning:** `third_party/pins.json` records, per component, the upstream repository, the revision, the browser milestone it tracks, the build arguments, and the SHA-256 of the source tarball and every artefact. A nightly job opens a pull request when a tracked milestone moves.
- **Caching:** `sccache` with a shared object store for Rust and C++, Turborepo's remote cache for TypeScript tasks, and Cargo's target directory cached by lockfile hash. Budgets: a warm CI run of the TypeScript and Rust workspace under 10 minutes; a cold C++ component rebuild under 90 minutes per target on the large build machines.
- **Large components on demand:** components larger than a few tens of megabytes (Cronet per milestone as `@devicelab/cronet-<milestone>-<target>`, `devicelab-necko-host` per Firefox release, SwiftShader, Dawn, pinned V8, SpiderMonkey and JavaScriptCore builds, font packs) are fetched by a component cache manager on first use, verified by hash and Sigstore signature, and stored by version, as browser binaries are.
- **Supply chain:** npm provenance for every package, a CycloneDX SBOM per release, `cargo-deny` and a licence scanner gating every dependency against an allow-list, and reproducible builds checked by rebuilding a release artefact on a second runner and comparing hashes.

### Size budgets
| Artefact | Budget |
|---|---|
| `devicelab` + `@devicelab/api` + schema (JavaScript) | < 5 MB installed |
| `@devicelab/lite-native` per target (style, layout, text, paint, Skia CPU raster) | < 40 MB |
| `@devicelab/lite-gpu` per target (ANGLE + SwiftShader + Dawn) | < 60 MB, fetched on first use |
| Cronet per milestone per target (`@devicelab/cronet-<milestone>-<target>`) | < 25 MB, fetched on first use |
| `devicelab-necko-host` per Firefox release per target | < 60 MB, fetched on first use |
| A pinned engine build (V8, SpiderMonkey or JavaScriptCore) | < 50 MB each, fetched on first use |

### Usage
```sh
npm i -D devicelab                                   # JavaScript + the matching lite-native prebuild
npx devicelab install lite-gpu cronet@131 v8@131     # components ahead of time (CI images)
npx devicelab install --list                         # cached components, versions and hashes
DEVICELAB_CACHE_DIR=/ci/cache/devicelab npx vitest    # shared cache across CI jobs
```

## Security model of devicelab itself
Pages under test are untrusted input, and they run in processes that also hold the test's code, credentials and file system access. The controls:

| Threat | Control |
|---|---|
| Page script reaching Node.js (`require`, `process`) from a lite realm | Realm globals are created empty and populated by generated bindings; the host-call table is the single path to native code and validates every argument; a contract test walks every prototype chain from every global and asserts `process` is unreachable |
| Untrusted content in the same process as the test | `isolation: 'worker-process'` runs realms in a sandboxed process: seccomp-bpf with user, mount and network namespaces on Linux; a restricted token at low integrity level inside a job object on Windows; a Seatbelt sandbox profile applied at process start on macOS |
| Memory-safety bugs in C++ components parsing page input (Skia, ANGLE, FFmpeg) | `cargo-fuzz` and libFuzzer targets on the host-call boundary, image decoders, CSS parsing and media demuxers in CI; components pinned to upstream revisions with their security fixes; the worker-process sandbox |
| Full-mode browser compromise | Browsers run with their own sandbox; the report lists every launch switch |
| Debugging endpoints on the network | CDP over pipes; WebSocket endpoints bound to loopback with a random token |
| Secrets in profiles and reports | Client-certificate keys, agent-signing keys and proxy credentials are referenced by `keyRef` (`keychain:…`, `env:…`, a KMS URI); reports and HAR files redact `Authorization`, `Cookie`, `Set-Cookie` and `Proxy-Authorization` |
| The network lab's CA | CA keys are generated per run and held in memory; trust is added to the session's own profile directory or certificate database |
| Grid traffic | mTLS between clients, coordinator and hosts; per-tenant host isolation; artefacts encrypted at rest |

### Usage
```ts
await launch(p, { engine: 'lite', isolation: 'worker-process' });   // crawling third-party pages
```
```json
"network": { "trust": { "clientCertificates": [{ "origin": "https://mtls.app.test", "cert": "certs/client.pem", "keyRef": "keychain:devicelab-mtls" }] } }
```

## Observability
- **Traces:** every session is an OpenTelemetry trace: spans for profile resolution, rule checks, browser acquisition, launch, each configuration mechanism applied, the self-check, each navigation, style, layout and paint passes in lite mode, and each network request. Rust code emits `tracing` spans exported through `tracing-opentelemetry`, so one trace crosses the TypeScript and Rust layers and, with W3C trace-context propagation, the grid.
- **Performance traces:** lite mode writes the Chrome trace event format and Perfetto protobuf, so the same viewer shows full-mode and lite-mode traces side by side.
- **Metrics:** launch time, time to first frame, style, layout and paint durations, host-call counts, memory per realm, parity scores and cache hit rates, exported through OTLP.
- **Logs:** structured JSON with session, page and frame identifiers; browser console and protocol logs captured per session.
- **Overhead budget:** under 1% of runtime with tracing off; under 5% with tracing on.

### Usage
```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 DEVICELAB_TRACE=1 npx vitest
```
```ts
const env = await launch(p, { engine: 'lite', trace: { categories: ['style', 'layout', 'paint', 'net'] } });
await env.newPage().then(pg => pg.goto('https://app.test/'));
await env.close();   // writes artifacts/<session>/trace.json, viewable in Perfetto or Chrome's trace viewer
```

## Configuration layering
Values resolve in two chains, later layers winning in each; the report records which layer supplied every value.

**Session configuration** (engine and engine options, paths, clock, timeouts, logging):
1. Built-in defaults per engine and profile family.
2. Project configuration: `devicelab.config.ts`, typed with `defineConfig`.
3. CLI flags, for CLI commands.
4. Environment variables (`DEVICELAB_ENGINE`, `DEVICELAB_GRID`, `DEVICELAB_CACHE_DIR`, …), for CI.
5. `launch()` options.

**Profile values:**
1. The profile, after composition (parts, then `extends`, then the profile's own values).
2. The matrix axis values, when running a matrix.
3. Profile overrides passed to `launch()`.
4. Runtime updates (`session.update()`), applied with the browser's own change events.

Environment variables set defaults for a whole CI job; an option a test passes to `launch()` still wins, so a suite that CI switches between engines leaves `engine` to the project configuration.

Every layer passes through the Zod schema and the rules engine; a conflict is an error naming both layers.

### Usage
```ts
// devicelab.config.ts
import { defineConfig } from 'devicelab';
export default defineConfig({
  engine: 'lite',
  defaults: { clock: 'virtual', transport: 'cronet' },
  profiles: { matrix: 'profiles/matrices/smoke.json' },
  grid: process.env.CI ? { endpoint: 'https://grid.internal' } : false,
});
```
```sh
DEVICELAB_ENGINE=full npx vitest run          # the same suite, full mode, for one CI job (tests leave `engine` to the config)
```

## Error model
- **devicelab errors** are typed classes with a stable `code`, a `cause` chain and a link to the docs: `EB_PROFILE_INVALID`, `EB_RULE_VIOLATION`, `EB_ENGINE_UNAVAILABLE`, `EB_COMPONENT_MISSING`, `EB_BROWSER_LAUNCH`, `EB_PROTOCOL`, `EB_TIMEOUT`, `EB_GRID_PLACEMENT`, `EB_SNAPSHOT`, `EB_REPLAY_DIVERGED`.
- **Page-visible errors** are the target browser's own: inside a realm, failures surface with the same `DOMException` names, `TypeError` messages and network error behaviour as the target browser, and the devicelab-side cause is attached to the report and the trace.
- **Unsupported features** behave as a build of the target browser without that feature, and the report says so.

### Usage
```ts
import { DeviceLabError } from 'devicelab';
try { await launch('win11-chrome-stable-1080p', { engine: 'lite', realm: 'pinned-v8' }); }
catch (e) {
  if (e instanceof DeviceLabError && e.code === 'EB_COMPONENT_MISSING') await exec('npx devicelab install v8@131');
  else throw e;
}
```

## Versioning and compatibility
- Each package is versioned with semver; the public API (`devicelab`, `@devicelab/api`) deprecates with runtime warnings for at least one minor release before a removal.
- Profile data is versioned separately with calendar versions (for example `2027.01.2`), so data updates ship without code releases; every report records both versions.
- The profile schema has its own `schemaVersion`; older profiles are migrated by versioned migration functions.
- The applied report schema is versioned; consumers can rely on additive changes within a major version.
- Native packages declare their Node-API version floor; every supported Node LTS line is tested.
- Every browser version a profile can name stays supported while its binaries are available; removals are announced one data release ahead.

### Usage
```sh
npx devicelab profile migrate profiles/custom/*.json      # rewrites to the current schemaVersion
npx devicelab data update --to 2027.02.1                   # newer profile data without upgrading code
```

## Conventions
- Profiles are built from reusable parts, so one GPU definition is shared by every profile that uses it.
- Every browser-derived table (user-agent stylesheets, CSS properties, IDL files, switches, preferences, error names, exception-message templates) is extracted by a collector script for every browser version.
- Each significant design decision gets a short ADR in `docs/adr/`.
- Each package is versioned with semver; profile data is versioned separately so data updates ship without code releases.
- Every feature lands with its report entry, its contract test in both engines, and its parity test.

## ADRs
| # | Title | Decision it records |
|---|---|---|
| 1 | Monorepo layout and tooling | The package manager, task runner, compilers, Node-API floor and supported Node lines |
| 2 | Profile composition model | How parts, `extends`, overrides and matrices combine, and the order conflicts resolve in |
| 3 | Full-mode browser acquisition and version pinning | Where each browser version comes from, how it's verified and cached, and how "version" is defined per family |
| 4 | Lite-mode engine base | Stylo for style, Taffy plus devicelab's layout for layout, HarfBuzz and ICU for text, Skia for paint, html5ever for parsing, and the engine-neutral DOM, confirmed by the M0 spike |
| 5 | Accuracy score definition | The measurements, weights and thresholds of the accuracy score |
| 6 | Parity score and parity bar definition | How the eight parity areas are scored, and the parity-bar numbers |
| 7 | The `RealmHost` interface, the engine-neutral DOM, and V8 version matching | The host-call boundary, agent-cluster grouping, and how each engine is matched to its browser version |
| 8 | The `GpuBackend` interface and software-backend limits | How contexts and adapters are created per backend, and how profile limits are applied and verified |
| 9 | The `NetTransport` interface and the fetch-semantics layer | Which behaviours live in the transport and which in devicelab's fetch layer, per family |
| 10 | The applied report: statuses, mechanisms and verification evidence | What the statuses mean, what counts as evidence, and how evidence is stored and reused |
| 11 | The lite-mode CDP endpoint and which domains it serves | The CDP domains and BiDi modules lite mode serves, and their mapping to lite internals |
| 12 | The harvest pipeline and OS-matched reference hosts | What is harvested, on which hosts, and how harvests are diffed and reviewed |
| 13 | The render farm and its wire protocols | How WebGPU and WebGL commands reach farm GPUs, and how frames return |
| 14 | The grid and the device farm | Session placement, the gRPC services, and host isolation |
| 15 | The devicelab Chromium build and its profile config format | Which sources of truth read the profile, and the config format |
| 16 | Environment snapshots and record-and-replay | The snapshot format, what the replay log records, and divergence detection |
| 17 | Automation unawareness and the instrumentation layer | How both engines keep every automation indicator from the page, which of them the launching-side report lists, and where init scripts and isolated worlds run |
| 18 | TLS libraries per component | The TLS library each transport, lab server and helper uses, and how its version is tracked |
| 19 | HTTP/2 and HTTP/3 stacks per component | The HTTP/2, QUIC and HTTP/3 implementation each transport and lab server uses |
| 20 | Ordinary-session behaviour and variations (field-trial) state in full mode | How full mode sets an ordinary user's session defaults and field-trial state while reporting automation |
| 21 | Agent signing | How devicelab signs requests with HTTP Message Signatures (RFC 9421) and the Web Bot Auth `Signature-Agent` header, and how keys are managed |

### Usage
`docs/adr/NNNN-title.md` holds each record (context, decision, consequences, status). `pnpm adr new "<title>"` creates the next one from the template; a pull request that changes an interface in `@devicelab/api` links the ADR it implements.

## Exit criteria
- The repository skeleton builds on every supported platform, CI is green, and every package is wired up even if empty.
- Prebuilt native binaries install on all six platform targets (eight artefacts including musl), and `npm i devicelab` completes in under 30 seconds on a 100 Mbit/s connection without compiling.
- ADRs 1–21 are accepted.
- Every interface in this document compiles in `@devicelab/api`, and the contract test suite runs, with stubs, against both engines.
- The dependency rules pass in CI, and the applied-report JSON Schema validates a sample report from each engine, including the `automation` and `network` sections.
- A warm CI run finishes in under 10 minutes; tracing overhead measures under 1% off and under 5% on.

## Duration
About 1 week, overlapping the end of research; ADRs 17–21 are drafted alongside the automation and network research and accepted by the end of M0.
