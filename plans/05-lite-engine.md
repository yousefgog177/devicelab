# Sub-plan 5: Lite mode (a complete browser environment, without the browser)

## Goal
Lite mode should be as close to full mode as it can possibly be, minus the browser binary. An app running in lite mode should see the same APIs, the same computed styles and geometry, the same pixels, the same events in the same order, the same network behaviour and the same profile values as it would in full mode, while tests start in milliseconds and need no browser download.

The finish line is the parity bar (below). When lite mode meets it for a profile, full mode becomes optional for that profile: users can stop installing browsers, and devicelab keeps full mode as the reference that lite mode is measured against.

### Usage at a glance
```ts
import { launch } from 'devicelab';

await using env = await launch('win11-chrome-stable-1080p', {
  engine: 'lite',
  realm: 'pinned-v8',        // the profile's own V8 release ('node-v8' is the fastest)
  gpu: 'swiftshader',        // or 'host', 'farm', 'wgpu'
  transport: 'cronet',       // Chromium's network stack for Chromium profiles
  clock: 'virtual',          // deterministic time
  snapshot: 'after-login',   // start from a saved environment
  record: true,              // record for exact replay
});
const page = await env.newPage();
await page.goto('https://app.test/');
await page.screenshot({ path: 'home.png' });
console.log(env.report().toJSON().scores.parity);
```
```sh
npx devicelab launch win11-chrome-stable-1080p --engine lite --devtools   # explore a lite session in Chrome DevTools
npx devicelab parity win11-chrome-stable-1080p                            # score lite against full mode
```

## What "nearly identical" means
Parity is about what an app or a test can observe. It's measured in eight areas, each with its own sub-score:
1. **Platform surface:** which globals, interfaces, methods, properties, CSS features and builtins exist for that browser version, with the same prototypes, property descriptors, default values and exception types.
2. **Profile values:** navigator, screen, media queries, Intl, client hints, GPU limits, fonts, codecs. The probe page returns exactly the same values in lite and full mode.
3. **CSS and layout:** computed styles and geometry (`getBoundingClientRect`, offsets, client and scroll sizes, `getClientRects`, observer entries, caret positions).
4. **Rendering:** screenshots, Canvas 2D, WebGL and WebGPU output, image decoding, color management.
5. **Events and timing:** event order, the event loop (tasks, microtasks, animation frames, observers, idle callbacks), focus, input, scrolling, performance entries.
6. **Networking and storage:** fetch, CORS, cookies, caching, protocols, TLS outcomes, storage APIs, navigation, history and iframes.
7. **Media and devices:** audio, video, WebCodecs, permissions, simulated devices.
8. **Developer experience:** the same `Page` API, locators, accessibility tree, applied report, self-check and DevTools access.

**Usage.** `devicelab parity <profile>` prints the eight sub-scores; `env.report().toJSON().scores.parity.areas` gives them in a test; the dashboard tracks them per profile over time.

## Strategy: use the components real browsers use
Wherever a real browser component can run in-process or alongside Node.js, lite mode uses it, because sharing the component is the surest way to share the behaviour. Each layer is pluggable per browser family, so each family runs on its own components.

| Layer | Components | Shipped in |
|---|---|---|
| JavaScript | V8 pinned to each Chromium release (with Node's own V8 as the fastest option); SpiderMonkey per Firefox release; JavaScriptCore per Safari release | Chrome, Edge, Brave; Firefox; Safari |
| DOM and bindings | jsdom's foundation, extended, with bindings generated per browser version from that version's own Web IDL files | devicelab |
| HTML parsing | html5ever, driven as a tree-operation stream into the DOM | Servo |
| CSS | Stylo, extended to every CSS feature each target browser ships, with per-version feature gating from each browser's property tables | Firefox (Servo) |
| Layout | Taffy (flexbox, grid, block) plus devicelab's inline, float, table, positioned, multi-column and fragmentation layout, in the style of the Blitz engine, with each engine's own layout arithmetic | Servo, Blitz |
| Text | HarfBuzz shaping, ICU segmentation and bidi, the profile's fonts | Chrome, Firefox |
| Paint and screenshots | Skia | Chrome, Firefox (canvas) |
| Canvas 2D | Skia | Chrome, Firefox |
| WebGL | ANGLE on SwiftShader, on the host GPU, or on a real GPU of the profile's model in the render farm | Chrome, Firefox (Windows), Safari |
| WebGPU | Dawn (locally or over its wire protocol to the render farm); wgpu for Firefox profiles | Chrome; Firefox |
| Networking | Chromium's network stack (Cronet); Firefox's Necko with neqo and NSS, in the `xpcshell`-based `devicelab-necko-host` process per Firefox release; Apple's URLSession and Network.framework through the `devicelab-net-apple` helper on macOS; Node's undici and TLS | Chrome; Firefox; Safari; devicelab |
| Images | libjpeg-turbo, libpng-compatible `png`, libwebp, libavif with dav1d, libjxl, skcms colour management | Chrome, Firefox |
| Media | FFmpeg's libavcodec with dav1d and libvpx, plus host OS hardware decoders | Chrome, Firefox |
| Audio | node-web-audio-api (the Rust `web-audio-api` crate) | devicelab |
| Storage | SQLite | Firefox, Safari |
| Accessibility | devicelab's tree from the ARIA, HTML-AAM and AccName specs, exposed to platforms through AccessKit | devicelab |

## The engine base (ADR 4)
Lite mode is built on Servo-project components in the style of the Blitz engine: **Stylo** for the cascade and computed values, **Taffy** for flexbox, grid and block layout, **devicelab's own layout** for inline formatting, floats, tables, positioning, multi-column and fragmentation, **HarfBuzz** and **ICU** for text, **Skia** for painting, and **html5ever** for parsing, all in one Rust native core under an engine-neutral DOM written in TypeScript. The M0 spike runs this stack end to end from Node.js on the reference page suite and records its numbers in ADR 4.

| Component | Role | Source and version tracking | Licence | Platforms |
|---|---|---|---|---|
| Stylo (`stylo` crate) | Selector matching, cascade, computed values, invalidation | servo/stylo, which tracks Firefox's style system; devicelab's fork adds features ahead of upstream and upstreams them | MPL-2.0 | All six targets |
| Taffy | Flexbox, CSS grid, block layout algorithms | DioxusLabs/taffy; devicelab's fork makes its numeric type generic | MIT | All |
| html5ever, markup5ever | HTML tokenizer and tree builder | servo/html5ever releases | MIT or Apache-2.0 | All |
| HarfBuzz (`harfbuzz-sys`) | Shaping | The HarfBuzz release each browser version bundles | Old MIT | All |
| ICU4C (`rust_icu`) | Line and word breaking, bidi, normalisation, collation data for layout | The ICU version each browser version bundles | Unicode-3.0 | All |
| Skia (`skia-safe`) | Paint, raster, text rasterisation, image encoding | The Skia revision of the profile's Chromium milestone | BSD-3-Clause | All |
| skcms | Colour management | Bundled with Skia | BSD-3-Clause | All |
| jsdom | DOM implementation classes the engine-neutral DOM starts from | jsdom releases, forked into `@devicelab/lite` | MIT | All |
| webidl2 | Web IDL parser for the bindings generator | w3c/webidl2.js | W3C Software licence | All |

### Usage
The engine base is internal. Users see it through the applied report, which names each component and version:
```ts
const r = env.report().toJSON();
r.entries['engine.components'].applied;
// { style: 'stylo@<rev>', layout: 'taffy-fork@<rev> + devicelab-layout', text: 'harfbuzz 10.x, icu 76', paint: 'skia m131' }
```

## Architecture

### Overview
- **Native core (Rust, through napi-rs):** style, layout, text and paint. It keeps a mirror of the DOM tree that DOM mutations update incrementally, so style and layout only redo what changed, with invalidation sets modelled on the ones browsers use.
- **JavaScript side:** DOM, bindings, the event loop, networking semantics, storage, media control and the `Page` API, written as engine-neutral JavaScript.
- **Realm hosts (`RealmHost`):** every profile runs on its browser's exact JavaScript engine and version: `pinned-v8` (V8 at the profile's Chromium version), `spidermonkey` (at the Firefox version) and `javascriptcore` (at the Safari version), each with its matching ICU and time-zone data. `node-v8` (in-process) is the fastest option for component tests. The DOM talks to the native core through a narrow host-call boundary, so every realm host runs the same DOM.
- **Browsing contexts and agent clusters:** each page, iframe and popup gets its own realm and global object; agent clusters follow the HTML spec, so `SharedArrayBuffer` sharing, `Atomics.wait` and `document.domain` behave correctly. Each agent-cluster group can run in its own worker process for isolation.
- **Workers:** dedicated, shared and service workers on worker threads (or threads inside a realm process), with worklets (audio, paint) on their own threads, all with the same profile.
- **The frame loop:** each frame follows the HTML "update the rendering" steps in order. Frames run at the profile's refresh rate, on demand, or under the virtual clock.
- **The clock:** real, throttled, or virtual (deterministic, steppable, optionally dilated), shared by timers, animation frames, media, performance entries and `Date`.

```text
┌──────────────────────────────── realm host (node-v8 in-process, or a realm process) ─────────────────────────────┐
│                                                                                                                  │
│  agent cluster (one engine isolate/runtime)                                                                       │
│  ┌──────────────────────────────────────────────────────────────────────┐   ┌──────────────────────────────┐     │
│  │ Window realm ─ Window realm (same-site iframe) ─ isolated world        │   │ worker agents (own threads)  │     │
│  │   generated bindings (per browser version)                           │   │  dedicated / shared / service│     │
│  │   engine-neutral DOM, HTML parser driver, event loop, fetch layer    │   └──────────────┬───────────────┘     │
│  └──────────────────────────────┬───────────────────────────────────────┘                  │ structured clone    │
│                                 │ host calls (generated table; batched mutation buffer)     │                     │
│  ┌──────────────────────────────▼───────────────────────────────────────────────────────────▼─────────────────┐  │
│  │ native core (Rust)                                                                                         │  │
│  │  DOM mirror ─► Stylo (rayon) ─► layout (Taffy fork + devicelab) ─► fragment tree ─► display list ─► layers   │  │
│  │      ▲              │                    │                              │                       │          │  │
│  │  invalidation   text: HarfBuzz, ICU, FontProvider          hit testing, a11y tree      compositor ─► Skia │  │
│  └───────────────────────────────────────────────────────────────────────────────────────────────────┬───────┘  │
│                                                                                                      │          │
│   GpuBackend (ANGLE, Dawn, SwiftShader, host GPU, farm)    NetTransport (cronet, gecko-components, apple, node)   │
└──────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

### The native core

**Expected behaviour.** Every DOM operation is visible to style and layout at the next style or layout flush, and every geometry query returns values computed from up-to-date style and layout, exactly when a browser would force a synchronous flush.

**Components.**
| Component | Role | Source | Licence | Platforms |
|---|---|---|---|---|
| napi-rs 3 | Node-API bindings for `node-v8` | napi-rs releases | MIT | All |
| rayon | Parallel style traversal, parallel raster | crates.io | MIT or Apache-2.0 | All |
| `crates/lite-core` | DOM mirror, host-call dispatcher, per-document thread | devicelab | Apache-2.0 or MIT (ADR 1) | All |

**Architecture.** The native core holds one `Document` per browsing context. Its DOM mirror stores, per node, the node type, the parent, sibling and child links, attributes relevant to style (`id`, `class`, `style`, every attribute named in a selector), the shadow-tree structure, slot assignments, form-control state that affects pseudo-classes, and text content for text nodes.

```text
 JS DOM (engine-neutral)                         native core
 ─────────────────────────                       ──────────────────────────────────────────
 node.appendChild(child)                         MutationBuffer (shared ArrayBuffer, 64 KiB ring)
   ├─ spec algorithm in JS                         op=Insert parent=12 before=0 child=57
   └─ buffer.push(INSERT, 12, 0, 57) ─────────►    op=SetAttr node=57 name=#class value="card"
                                                   ...
 el.getBoundingClientRect()                       flush(): apply ops to mirror
   └─ host.boundingClientRect(doc, 57) ──────►      ├─ record ElementSnapshots for invalidation
                                                    ├─ restyle (Stylo, only damaged subtrees)
                                                    ├─ relayout (dirty layout roots)
                                                    └─ return border box in CSS px (engine units → f64)
```

**How it works.**
- **Host-call protocol.** A single IDL file, `crates/lite-core/hostcalls.idl`, defines every call (about 150: tree mutations, attribute changes, style queries, geometry queries, hit tests, scroll operations, paint requests, font and image registration). A generator emits the Rust dispatcher, the napi-rs functions for `node-v8`, V8 `FunctionTemplate` bindings for `pinned-v8`, `JSNative` functions for `spidermonkey` and `JSObjectMakeFunctionWithCallback` functions for `javascriptcore`, so the DOM code calls `host.boundingClientRect(doc, id)` identically on every engine.
- **Batched mutations.** Tree and attribute mutations are appended to a shared ring buffer as fixed-size records; strings go into a side arena referenced by offset. The buffer is flushed when it fills, when any query needs style or layout, and at the rendering step of each frame, so a script that inserts 10,000 nodes makes a handful of boundary crossings.
- **Node identity and ownership.** Nodes are identified by a 32-bit index plus a 16-bit generation; the JavaScript `Node` object owns its identity. When a wrapper is collected and its node is detached, a `FinalizationRegistry` callback queues a `Release` record; the native core frees the mirror node, and the generation bump makes any stale index fail loudly in debug builds.
- **Incremental invalidation.** Attribute, class, id and state changes record Stylo `ElementSnapshot`s; Stylo's invalidation map turns them into restyle hints (self, descendants, later siblings), so `:has()`, sibling combinators and attribute selectors restyle only what they must. Style changes produce restyle damage (repaint, reflow of the box, reflow of the parent), which marks layout roots dirty.
- **Threading.** Each document has one native thread that owns its mirror, style data, layout tree and display list. Style traversal fans out on a rayon pool; raster fans out per tile. Synchronous queries from JavaScript block on the document thread with a futex-style wait; asynchronous work (decoding, rasterisation for screenshots) completes through napi-rs threadsafe functions or the realm process's event channel.

**Usage.** Users reach the native core indirectly; they observe it through geometry, screenshots and the trace:
```ts
const env = await launch(p, { engine: 'lite', trace: { categories: ['style', 'layout', 'paint'] } });
const page = await env.newPage();
await page.goto('https://app.test/');
const box = await page.locator('#hero').boundingBox();   // forces a flush exactly where a browser would
await env.close();                                       // trace.json shows each flush, restyle and relayout
```

**Performance.**
| Operation | Budget |
|---|---|
| One host call (`node-v8`) | < 200 ns |
| Flushing 1,000 queued mutations | < 0.3 ms |
| Forced geometry query on a clean tree | < 2 µs |
| Mirror memory per element | < 400 bytes plus style data |

**Technical constraints.** Synchronous geometry queries block the JavaScript thread until the document thread finishes style and layout, as in browsers. The mirror duplicates the tree's structure, so memory per node is higher than a single-heap browser.

**Testing and acceptance.** Property tests generate random mutation sequences and compare the mirror with the JavaScript tree after every flush (zero mismatches over 10⁶ sequences per CI night); a fuzz target exercises the host-call boundary with malformed arguments; microbenchmarks gate the budgets above at ±10%.

### Realm hosts

**Expected behaviour.** Each browsing context gets a realm on the profile's engine and version; same-agent realms share an engine heap so that same-origin frames can touch each other's objects synchronously; builtins, syntax and Intl output are those of the target engine version.

**Components.**
| Host | Engine | How it's built and versioned | Licence | Platforms |
|---|---|---|---|---|
| `node-v8` | Node's own V8 | The V8 inside the running Node.js | BSD-3-Clause | All |
| `pinned-v8` | V8 at the profile's Chromium release | The `v8` crate (rusty_v8) built from source with its V8 checkout set to the release's V8 tag, plus ICU and tzdata at the release's versions, in `crates/realm-pinned-v8` | MIT (crate), BSD-3-Clause (V8) | All |
| `spidermonkey` | SpiderMonkey at the profile's Firefox release | The `mozjs` crate built with its SpiderMonkey sources taken from the release's `js/src`, in `crates/realm-spidermonkey` | MPL-2.0 | All |
| `javascriptcore` | JavaScriptCore at the profile's Safari release | JavaScriptCore from the Safari release's WebKit source tag, built as the JSCOnly port on Linux and Windows and as `JavaScriptCore.framework` on macOS, driven through the JavaScriptCore C API in `crates/realm-jsc` | LGPL-2.1 and BSD-2-Clause | All |

**Architecture.**
```text
 node-v8 (in-process)                                  pinned-v8 / spidermonkey / javascriptcore (realm process)
 ┌───────────────────────────────────────────┐         ┌───────────────────────────────────────────────────────┐
 │ Node isolate                              │         │ engine runtime (one per agent cluster)                 │
 │  ├─ test code's own context               │         │  ├─ Window realm(s), isolated world                    │
 │  ├─ vm context (DONT_CONTEXTIFY): Window  │         │  ├─ worker realms on engine threads                    │
 │  ├─ vm context: iframe (same agent)       │  IPC    │  ├─ DOM + bindings (same JS bundle)                    │
 │  └─ vm context: isolated world            │◄──────► │  ├─ native core linked in (direct Rust calls)          │
 │ worker_threads: workers (own isolates)    │         │  └─ inspector backend                                  │
 └───────────────────────────────────────────┘         └───────────────────────────────────────────────────────┘
```

**How it works.**
- **`node-v8`.** Each realm is a `vm` context created with `vm.constants.DONT_CONTEXTIFY`, which gives an ordinary global object with standard property semantics. The bindings bundle (DOM, generated bindings, event loop) is compiled once with `vm.Script` and its V8 code cache (`cachedData`), then run in each new context; the global's prototype chain (`Window.prototype` → `WindowProperties` → `EventTarget.prototype` → `Object.prototype`) is installed exactly as Web IDL defines. All contexts of one agent cluster live in Node's isolate, as frames of one renderer share an isolate in Blink. Dedicated, shared and service workers run on `worker_threads` with their own isolates. `[[IsHTMLDDA]]` for `document.all` comes from a small addon compiled against Node's V8 headers that calls `ObjectTemplate::MarkAsUndetectable`.
- **`pinned-v8`.** A realm process links the `v8` crate built at the profile's V8 tag and the native core. Each agent cluster is one `v8::Isolate`; each realm is a `v8::Context` created from a V8 startup snapshot that already holds the bindings for that browser version, so context creation costs a deserialisation. Cross-origin `WindowProxy` and `Location` objects use V8 access-check callbacks. Microtasks use `MicrotasksPolicy::kExplicit`, and the event loop performs checkpoints exactly where HTML says.
- **`spidermonkey`.** A realm process embeds SpiderMonkey through `mozjs`: one `JSContext` per agent cluster, one compartment and global per realm, `JS::RealmOptions` per global; cross-origin objects use SpiderMonkey wrappers; job queues are driven by devicelab's event loop through the embedder job-queue hook.
- **`javascriptcore`.** A realm process creates one `JSContextGroupRef` per agent cluster and one `JSGlobalContextRef` per realm, with the global object class built from the bindings; microtasks drain at the checkpoints the event loop requests.
- **IPC to realm processes.** The test process and a realm process exchange length-prefixed MessagePack frames over a pipe or Unix socket (named pipe on Windows): page commands, evaluated results (serialised with the HTML structured-clone algorithm plus devicelab's handle references for remote objects), events, and pixel buffers through a shared-memory ring. An agent cluster lives entirely in one process, so `SharedArrayBuffer` and `Atomics.wait` work between its realms and workers within one address space.
- **Builtin gating.** At realm creation, devicelab compares the realm host's builtins with the target version's builtin list (from browser-compat-data and test262 results): members the target lacks are deleted from their prototypes before any page script runs; members the target has and the host engine lacks are provided by the host engine of the matching version (`pinned-v8`, `spidermonkey`, `javascriptcore`), and under `node-v8` by spec-conformant implementations that the report marks with mechanism `implementation`. Syntax follows the engine: process-level V8 flags gate syntax in realm processes.
- **Inspector bridging.** `node-v8` exposes realms through `node:inspector` sessions, where each `vm` context is a CDP execution context; `pinned-v8` runs a `v8_inspector` session per isolate; `spidermonkey` maps the SpiderMonkey `Debugger` API onto the CDP `Debugger` and `Runtime` domains; `javascriptcore` maps the Web Inspector protocol's `Debugger` and `Runtime` domains onto CDP. Every host therefore serves CDP `Runtime` and `Debugger` to the lite CDP endpoint.

**Usage.**
```ts
await launch('win11-chrome-stable-1080p', { engine: 'lite' });                          // node-v8 by default for speed
await launch('win11-chrome-stable-1080p', { engine: 'lite', realm: 'pinned-v8' });     // V8 of Chrome's exact release
await launch('linux-firefox-stable-1080p', { engine: 'lite', realm: 'spidermonkey' });
await launch('macos15-safari-m2-retina', { engine: 'lite', realm: 'javascriptcore' });
```
```sh
npx devicelab install v8@131 spidermonkey@133 jsc@safari-18.2   # fetch pinned engines ahead of time
```
The report shows the engine and every gated builtin:
```json
"engine.realm": { "applied": { "name": "v8", "version": "13.1.201.16", "icu": "74.2", "tzdata": "2024b" }, "status": "exact", "verifiedBy": ["probe", "wpt"] },
"surface.builtins": { "applied": { "removed": ["Iterator.prototype.toArray"], "added": [] }, "mechanism": "data" }
```

**Configuration and platforms.** `realm` launch option; `isolation: 'worker-process'` places `node-v8` realms in a realm process too. Engine builds are fetched per version by the component cache manager. All four hosts run on Windows, macOS and Linux, x64 and Arm64.

**Performance.**
| Operation | `node-v8` | `pinned-v8` | `spidermonkey` | `javascriptcore` |
|---|---|---|---|---|
| New Window realm with bindings | < 5 ms (code cache) | < 3 ms (startup snapshot) | < 8 ms | < 8 ms |
| Realm process start | — | < 40 ms | < 50 ms | < 50 ms |
| Heap overhead per realm | < 3 MB | < 2 MB | < 3 MB | < 3 MB |
| IPC round trip (`page.evaluate`) | in-process, < 20 µs | < 80 µs | < 80 µs | < 80 µs |

**Technical constraints.** Under `node-v8`, syntax support and JIT behaviour are those of Node's V8, and per-context microtask queues order jobs from different windows of one agent by context. V8 flags are per process, so per-realm engine settings take separate realm processes. Relaxed-SIMD WebAssembly results follow the CPU the engine runs on.

**Testing and acceptance.** test262 (including ECMA-402) runs in each host and is compared with the same engine version's published results: 100% agreement for `pinned-v8`, `spidermonkey` and `javascriptcore`. The platform-surface probe compares every global's own property names, descriptors and prototype chains with full mode: 100% match for every pinned host. A cross-realm suite checks `instanceof` across same-origin frames, cross-origin `WindowProxy` access and `document.domain`: identical to full mode.

### Bindings generated from Web IDL

**Expected behaviour.** Every interface, member and exposure set matches the target browser version: property descriptors, `length` and `name` of functions, getter and setter names (`get foo`), `Symbol.toStringTag`, prototype chains, argument conversion, exception types and message text.

**Components.** webidl2 (parser); each browser's own IDL files per version (Blink's `.idl` files under `third_party/blink/renderer`, Gecko's `dom/webidl`, WebKit's `.idl` files under `Source/WebCore`), extracted by collectors; browser-compat-data for exposure; exception-message templates from each browser's source (Blink's `exception_messages.cc`, Gecko's `dom/bindings/Errors.msg`, WebKit's `JSDOMExceptionHandling.cpp`).

**How it works.**
- The generator reads the target version's IDL, resolves partial interfaces, mixins and `includes`, filters by exposure and by enabled features, and emits one JavaScript module per interface plus a global-install function per global scope (`Window`, `DedicatedWorkerGlobalScope`, `SharedWorkerGlobalScope`, `ServiceWorkerGlobalScope`, `AudioWorkletGlobalScope`, `PaintWorkletGlobalScope`, `ShadowRealmGlobalScope`).
- **Conversions:** every Web IDL type: integer types with `[EnforceRange]` and `[Clamp]`, `unrestricted double`, `DOMString`, `ByteString`, `USVString`, `[LegacyNullToEmptyString]`, `object`, `any`, interfaces, callback interfaces, callback functions, dictionaries (with required and default members, in lexicographic member order), enums, sequences, records, unions with the spec's distinguishability rules, `Promise<T>`, buffer source types with `[AllowShared]` and `[AllowResizable]`.
- **Extended attributes:** `[Exposed]`, `[SecureContext]`, `[CrossOriginIsolated]`, `[LegacyUnforgeable]` (own, non-configurable accessors on each instance), `[Replaceable]`, `[PutForwards]`, `[LegacyLenientThis]`, `[LegacyLenientSetter]`, `[SameObject]`, `[NewObject]`, `[CEReactions]`, `[LegacyFactoryFunction]` (`Image`, `Option`, `Audio`), `[LegacyWindowAlias]` (`webkitURL`), `[LegacyOverrideBuiltIns]`, `[LegacyUnenumerableNamedProperties]`, `[Global]`, named and indexed property getters through Proxy-backed legacy platform objects.
- **Brand checks:** each implementation class holds a private field; generated operations check `#impl in this` and throw the target's `TypeError` ("Illegal invocation" in Chromium, the family's own text elsewhere).
- **Exception messages:** each family's templates are filled from the call site, for example Chromium's "Failed to execute 'appendChild' on 'Node': parameter 1 is not of type 'Node'.", so tests that match message text behave the same.

**Usage.** Bindings follow the profile's browser version automatically; tests can inspect what was generated:
```ts
const env = await launch('win11-chrome-stable-1080p', { engine: 'lite' });
const page = await env.newPage();
await page.evaluate(() => Object.getOwnPropertyDescriptor(Document.prototype, 'title'));   // same as Chrome
env.report().entry('surface.interfaces');   // { applied: 'chrome 131.0.6778.85: 1,187 interfaces', status: 'exact', verifiedBy: ['probe'] }
```
```sh
npx devicelab surface diff chrome@130 chrome@131      # interfaces and members added or removed between versions
```

**Performance.** Generated bindings add under 50 ns per operation call over a direct implementation call; the per-version bundle for `Window` is under 3 MB of JavaScript and loads from the code cache or startup snapshot.

**Testing and acceptance.** WPT `idlharness.js` tests for every implemented interface: identical pass and fail sets to full mode. The surface probe compares, for every interface, member names, descriptor flags, `length`, `name` and `Symbol.toStringTag`: 100% match.

## Platform surface
- Generated from Web IDL and browser-compat-data per browser version: exactly the interfaces, members and exposure sets that version has, so feature detection takes the same path as in full mode.
- `[SecureContext]` gating per browsing context, from the origin and the profile's treated-as-secure list; cross-origin isolation gating for `SharedArrayBuffer`, timer resolution and memory measurement.
- JavaScript builtins gated to the target version from browser-compat-data: builtins the target lacks are removed; builtins the target has are provided by the realm host.
- CSS feature gating: the parser accepts exactly the properties, values, selectors, at-rules and functions the target version supports, so `CSS.supports()`, `@supports` and CSSOM serialization match.
- The user-agent stylesheet, quirks-mode rules, form-control defaults and exception messages come from that browser version's source.
- Exceptions use the same types, DOMException names and message text as the browser.
- Property descriptors, prototype chains, `Symbol.toStringTag` values and function `length` and `name` match the browser's bindings.

**How secure-context gating works.** At realm creation the browsing-context manager computes "is a secure context" per HTML: `https:`, `wss:`, `file:`, `localhost` and loopback addresses, and any origin in the profile's `network.trust.treatAsSecure`, inherited through the creator chain for `about:blank` and `srcdoc`. Members marked `[SecureContext]` are left out of the global install for non-secure realms. Cross-origin isolation comes from the COOP and COEP headers of the response; it gates `SharedArrayBuffer`, `performance.measureUserAgentSpecificMemory()` and the timer resolution (Chromium: 100 µs when not isolated, 5 µs when isolated).

**Usage.**
```json
"network": { "trust": { "treatAsSecure": ["http://192.168.1.20:3000"] } }
```
```ts
await page.goto('http://192.168.1.20:3000/');
expect(await page.evaluate(() => [isSecureContext, 'gpu' in navigator])).toEqual([true, true]);
await page.goto('http://10.0.0.5/');
expect(await page.evaluate(() => 'gpu' in navigator)).toBe(false);
```

**Testing and acceptance.** The platform-surface probe runs on `http:`, `https:`, loopback, treated-as-secure, sandboxed-iframe and cross-origin-isolated pages: 100% match with full mode for every profile.

## DOM and HTML

### DOM
**Expected behaviour.** The full DOM, including Shadow DOM (open, closed, declarative, slot assignment, `slotchange`), custom elements (autonomous, customized built-ins, form-associated, reactions, scoped registries where the target ships them), templates, `MutationObserver`, ranges and selections, `TreeWalker` and `NodeIterator`, `DOMParser` and `XMLSerializer`, with the DOM Standard's algorithms and the target's event ordering.

**How it works.** The DOM is TypeScript in `@devicelab/lite`, starting from jsdom's implementation classes and extended to the full surface every target ships. Each mutation algorithm runs in JavaScript (pre-insert validity, adoption, slot assignment, mutation records, custom-element reactions on the `[CEReactions]` stack) and appends its records to the native mutation buffer. Live collections (`getElementsByClassName`, `children`) cache against a document-wide version counter. XML documents use the same DOM with an XML parser built on `xml5ever`.

**Usage.**
```ts
await page.setContent(`<my-card><template shadowrootmode="open"><slot></slot></template>Hi</my-card>`);
expect(await page.evaluate(() => document.querySelector('my-card')!.shadowRoot!.mode)).toBe('open');
```

**Performance.** `appendChild` of a detached element < 1 µs; `querySelectorAll('.a .b')` over 10,000 elements < 1 ms (selector matching runs in Stylo's `selectors` crate through a host call).

**Testing and acceptance.** WPT `dom/`, `shadow-dom/`, `custom-elements/` and `domparsing/`: at least 99% agreement with full mode.

### HTML parser and script execution
**Expected behaviour.** Exact tree construction (including quirks and limited-quirks modes, foster parenting, the adoption agency algorithm, `<template>` contents), `document.write` and `document.open`, the speculative preload scan, and script execution order for parser-blocking, `async`, `defer` and module scripts, import maps and dynamic `import()`.

**Components.** html5ever and markup5ever (tokenizer, tree builder, `BufferQueue` input).

**Architecture.**
```text
 network bytes ─► encoding sniffing (WHATWG Encoding) ─► html5ever tokenizer ─► tree builder
                                                                    │ TreeSink ops (create, append, set-attr…)
 speculative scanner (on the bytes ahead) ─► preload requests      ▼
                                                          batched tree-op buffer ─► JS DOM driver
                                                                    │
                        <script> end tag ─► parser pauses ─► script runs ─► document.write() inserts at
                                                                            the insertion point ─► resume
```

**How it works.** The tokenizer and tree builder run in the native core; html5ever's `TreeSink` emits tree operations into a buffer that the JavaScript DOM driver applies in order, creating DOM nodes, running custom-element reactions and firing `DOMContentLoaded` at the right points. When the tree builder reaches a parser-blocking script, it suspends; the driver runs the script; `document.write()` pushes its string into html5ever's input queue at the insertion point; parsing resumes. A speculative scanner tokenizes the bytes ahead of a blocked parser and issues preload requests for scripts, styles and images, so network order matches the browser's preload behaviour. Module scripts, import maps and `import()` resolve through the realm host's module loader hooks, with fetches going through the fetch layer.

**Usage.**
```ts
await page.goto('https://app.test/legacy');   // pages using document.write load as in the browser
const order = await page.evaluate(() => (window as any).__scriptOrder);
expect(order).toEqual(['blocking', 'defer-1', 'defer-2', 'module', 'async']);   // full mode's order
```

**Performance.** Parsing 1 MB of HTML into the DOM < 25 ms (tokenizing < 8 ms; tree ops dominate).

**Testing and acceptance.** html5lib-tests tree-construction suite: 100% pass. WPT `html/syntax/`, `html/semantics/scripting-1/` and `html/webappapis/dynamic-markup-insertion/`: at least 99% agreement. The network-order suite compares request start order with full mode on 50 reference pages: identical order.

### Forms
**Expected behaviour.** Constraint validation, form submission and its navigation, `FormData`, form-associated custom elements, every input type with its value sanitization, `<dialog>`, `popover`, `inert`, `details` and `summary`, `<select>` (including customizable select where the target ships it), autofill-related pseudo-classes.

**How it works.** Form controls are DOM classes with the spec's value modes, dirty flags and sanitization algorithms; their intrinsic sizes and painted look come from the profile's native-theme data; validation messages use the target browser's localized strings for the profile's locale, extracted from the browser's resources.

**Usage.**
```ts
await page.locator('input[type=email]').fill('not-an-email');
await page.locator('form button').click();
expect(await page.evaluate(() => (document.querySelector('input') as HTMLInputElement).validationMessage))
  .toBe("Please include an '@' in the email address. 'not-an-email' is missing an '@'.");   // Chrome's en-US text
```

**Testing and acceptance.** WPT `html/semantics/forms/`: at least 99% agreement; validation-message corpus per locale: 100% match.

### Editing
**Expected behaviour.** `contenteditable`, `execCommand`, `beforeinput` and `input` events with `inputType` and `getTargetRanges()`, the Selection API, the clipboard (with permission states), undo and redo.

**How it works.** Editing commands follow the Editing APIs and Input Events specs with each family's behaviour for line breaks (`<div>` in Chromium, `<br>` handling in Gecko) taken from data recorded in full mode; the caret and selection come from layout's caret positions; the clipboard is a session-scoped store that `navigator.clipboard` and copy/paste events read and write.

**Usage.**
```ts
await page.locator('[contenteditable]').click();
await page.keyboard.type('Hello');
await page.keyboard.press('Enter');
expect(await page.locator('[contenteditable]').innerHTML()).toBe('Hello<div><br></div>');   // Chromium profile
await env.clipboard.write({ 'text/plain': 'pasted' });
```

**Testing and acceptance.** WPT `editing/` and `input-events/`: at least 97% agreement; the editing interaction suite's DOM snapshots identical to full mode.

## The event loop and the frame loop

**Expected behaviour.** Task sources, microtask checkpoints, rendering opportunities and the "update the rendering" steps run in HTML's order, with the target browser's task prioritisation (input before timers, rendering at the refresh rate), timer clamping and throttling.

**Architecture: one frame.**
```text
 time ─────────────────────────────────────────────────────────────────────────────────────────────►
 ┌ task ┐ mtc ┌ task ┐ mtc            ┌───────────────────── update the rendering ─────────────────────┐
 │input │  ▪  │timer │  ▪             │ 1 resize steps  2 scroll steps  3 media queries + change events │
 └──────┘     └──────┘                │ 4 CSS animations, transitions, Web Animations events            │
                                      │ 5 fullscreen steps  6 animation frame callbacks  ▪ (mtc each)   │
                                      │ 7 style ─► layout ─► content-visibility, ResizeObserver loop    │
                                      │ 8 IntersectionObserver  9 paint ─► paint timing, LCP, LoAF      │
                                      └─────────────────────────────────────────────────────────────────┘
 ▪ mtc = microtask checkpoint                      next vsync at 1000 / refreshRate ms ─────────────────►
```

**How it works.**
- **Scheduler.** `@devicelab/lite` owns one event loop per agent, with a queue per task source (DOM manipulation, user interaction, networking, history traversal, timers, posted messages, idle). The selection policy follows the target family's scheduler: Chromium prioritises input and rendering, and timers run after them when a frame is due; Gecko's and WebKit's policies are modelled from traces recorded in full mode.
- **Microtask checkpoints.** Under `node-v8`, realm contexts use `microtaskMode: 'afterEvaluate'`, and every callback the event loop invokes (a task, an event listener dispatched by the user agent, an observer callback) is entered through a precompiled `vm.Script` trampoline, so its microtasks drain when it returns, as HTML's "clean up after running script" requires. Realm processes call the engine's explicit checkpoint (`PerformCheckpoint` in V8, the embedder job queue in SpiderMonkey and JavaScriptCore).
- **Timers.** `setTimeout` and `setInterval` use the shared `Clock`: nesting level over 5 clamps to 4 ms; background-tab throttling (1 s), Chromium's intensive throttling (1 min alignment after 5 minutes hidden), and energy-saver behaviour follow the profile's browser version and page visibility.
- **Rendering opportunities.** A frame is scheduled at the profile's refresh rate when anything needs rendering (a pending `requestAnimationFrame`, running animations, dirty style or layout, observers with pending notifications); the frame runs the steps above in order; idle callbacks run in the remaining frame budget.

**Usage.**
```json
"display": { "ref": "display/1440p-125pct", "refreshRate": 120 }
```
```ts
const env = await launch(p, { engine: 'lite', clock: 'virtual' });
const frames = await page.evaluate(() => new Promise<number[]>(r => {
  const t: number[] = []; const f = (ts: number) => { t.push(ts); t.length < 5 ? requestAnimationFrame(f) : r(t); };
  requestAnimationFrame(f);
}));
// consecutive timestamps 8.333… ms apart at 120 Hz
await env.update({ page: { visibility: 'hidden' } });   // timers throttle as in the browser
```

**Performance.** Scheduler overhead per task < 1 µs; an idle page with no rAF consumes no CPU between frames.

**Technical constraints.** Under `real` time, frame timing depends on the host's timer precision (≈1 ms on Windows with high-resolution timers, sub-millisecond on Linux and macOS); `virtual` time is exact.

**Testing and acceptance.** WPT `html/webappapis/scripting/event-loops/` and `html/webappapis/timers/`: 100% agreement. The event-order suite (120 interaction scripts logging every task, microtask, rAF and observer callback) yields logs identical to full mode.

## CSS

### Cascade and computed values
**Expected behaviour.** Stylo with origins, layers, scope, nesting, custom properties and `@property`, container queries, `:has()`, and computed values exactly as `getComputedStyle` reports them for the target browser.

**Components.** Stylo (`style`, `selectors`, `servo_arc`, `style_traits` crates); the target's user-agent stylesheet and property tables (Chromium's `css_properties.json5`, Gecko's Stylo property definitions, WebKit's `CSSProperties.json`).

**How it works.**
- devicelab implements Stylo's DOM traits (`TDocument`, `TNode`, `TElement`, `TShadowRoot`) over the DOM mirror. Stylesheets parse into Stylo's `Stylesheet`s; a `Stylist` per document holds the cascade data (per origin and layer), and `SharedStyleContext` carries the device (viewport, DPR, media features from the profile).
- Restyle runs Stylo's parallel traversal over dirty subtrees, producing `ComputedValues` per element and pseudo-element in `ElementData`, with the style-sharing cache and rule tree reducing memory.
- **Per-version gating.** A `FeatureSet` built from the target version's property table decides which properties, values, selectors, at-rules and functions the parser accepts; Stylo's parser consults it at every gated point, so `CSS.supports()`, `@supports` and CSSOM serialization match the target.
- **Features ahead of Gecko.** devicelab's Stylo fork adds every property and value the target ships (for example Chromium-first features), with parsing, computed values and serialization; the layout and paint parts follow in the native core.
- **Serialization per family.** `getComputedStyle` returns resolved values per CSSOM (used values for geometry properties); serialization differences between families (shorthand serialization, colour formats, `transform` matrices, `font` shorthand) come from rules recorded in full mode per browser version.

**Usage.**
```ts
const env = await launch('win11-chrome-stable-1080p', { engine: 'lite' });
await page.setContent(`<style>@layer a { p { color: red } } p { color: rgb(0 128 0 / 50%) }</style><p>x</p>`);
expect(await page.evaluate(() => getComputedStyle(document.querySelector('p')!).color)).toBe('rgba(0, 128, 0, 0.5)');
expect(await page.evaluate(() => CSS.supports('anchor-name: --a'))).toBe(true);    // Chrome 131 ships it
```
```sh
npx devicelab surface css chrome@131 --diff firefox@133     # gated CSS features between targets
```

**Performance.** Full style of 10,000 elements < 15 ms on 4 cores; a class toggle restyling one subtree of 50 elements < 0.3 ms; memory < 300 bytes per element for shared styles.

**Testing and acceptance.** WPT `css/css-cascade/`, `css/selectors/`, `css/css-variables/`, `css/css-nesting/`, `css/css-contain/container-queries/`, `css/cssom/`: at least 99% agreement. `getComputedStyle` of every property on the reference suite: 100% string match with full mode.

### Animation
**Expected behaviour.** CSS transitions and animations, the Web Animations API, scroll-driven animations and view transitions, all on the frame loop and the shared clock, with events in the target's order.

**How it works.** Stylo's animation support computes interpolated values; devicelab's animation timeline runs per document on the frame loop; scroll timelines read scroll offsets from layout; view transitions capture old and new states as paint layers and animate pseudo-elements. Animations whose properties are compositor-friendly (`transform`, `opacity`, `filter`) run in the compositor between main-thread frames, as browsers do.

**Usage.**
```ts
await page.locator('.menu-button').click();
await env.clock.runFor(150);    // halfway through a 300 ms transition
expect(await page.evaluate(() => getComputedStyle(document.querySelector('.menu')!).opacity)).toBe('0.5');
```

**Testing and acceptance.** WPT `css/css-transitions/`, `css/css-animations/`, `web-animations/`, `scroll-animations/`, `css/css-view-transitions/`: at least 97% agreement; mid-animation screenshots under the virtual clock within the screenshot threshold.

## Layout

### Layout modes
**Expected behaviour.** Block and inline formatting contexts (line breaking, bidi, vertical alignment, `text-wrap` modes including `balance` and `pretty`, ruby), floats and clearance, flexbox, grid (including subgrid and masonry where the target ships it), tables (both layout algorithms, border collapsing), absolute, fixed and sticky positioning, anchor positioning, multi-column, writing modes and logical properties, replaced elements and intrinsic sizing (`aspect-ratio`, `object-fit`, `contain-intrinsic-size`), `display: contents`, list markers and counters, generated content, `content-visibility`.

**Components.**
| Layout area | Component |
|---|---|
| Flexbox, grid, block | Taffy fork (generic numeric type, subgrid and masonry added) |
| Inline formatting, ruby, bidi reordering | devicelab (`crates/lite-layout/inline`) on HarfBuzz and ICU |
| Floats and clearance | devicelab exclusion-area model |
| Tables | devicelab, implementing the CSS Tables 3 algorithm and each engine's legacy rules |
| Positioning, anchor positioning | devicelab |
| Multi-column and fragmentation | devicelab fragmentation engine |

**Architecture.**
```text
 styled DOM mirror ─► box tree builder (display, anonymous boxes, pseudo-elements, list markers)
                              │
                              ▼
   formatting-context dispatch ─┬─ block (Taffy) ──┬─ inline (devicelab): items ─► shaping ─► line breaking ─► lines
                                ├─ flex (Taffy)    ├─ floats: exclusion areas shared with inline
                                ├─ grid (Taffy)    ├─ table (devicelab)
                                └─ positioned / anchor / multicol / fragmentation (devicelab)
                              │
                              ▼
                     fragment tree (engine units) ─► geometry APIs, hit testing, paint, a11y
```

**How it works.**
- **Box tree.** Built from computed styles: `display` resolution, anonymous block and table wrappers, `display: contents`, pseudo-elements, list markers and counters.
- **Taffy integration.** Taffy's `LayoutPartialTree` traits are implemented over the box tree; for children that establish their own formatting context (inline content, tables, positioned and multicol boxes), Taffy calls back into devicelab's measure functions, so nested layouts compose.
- **Inline layout.** Inline items are collected per block container (text runs, atomic inlines, floats, out-of-flow placeholders); text is itemised by script, font and bidi level (ICU `ubidi`), shaped with HarfBuzz, and broken into lines with ICU's line breaker plus the target's rules for `word-break`, `line-break`, `overflow-wrap`, hyphenation and `text-wrap`; lines are aligned, justified and vertically aligned with the target's baseline and line-height rules.
- **Floats.** An exclusion-area structure per block formatting context gives each line its available inline range; clearance follows CSS 2.2.
- **Fragmentation.** A fragmentainer-aware pass breaks block and inline content across columns and pages with `break-*` properties, orphans and widows, and repeated table headers, used by multi-column and by printing.
- **Engine-exact arithmetic.** Layout runs in each target engine's own fixed-point units: Blink's and WebKit's `LayoutUnit` (1/64 px, saturating 32-bit) for Chromium and Safari profiles, Gecko's app units (1/60 px) for Firefox profiles. The Taffy fork and devicelab's layout are generic over a `Unit` type with those two implementations; the rounding and pixel-snapping rules of each engine (border-box snapping, `getBoundingClientRect` returning unsnapped fractions, `offsetWidth` rounding) are applied at the same points.

**Usage.**
```ts
const env = await launch('macos15-safari-m2-retina', { engine: 'lite' });
await page.setContent(`<div style="display:grid;grid-template-columns:repeat(3,1fr);width:100px"><i></i><i></i><i></i></div>`);
const widths = await page.evaluate(() => [...document.querySelectorAll('i')].map(i => i.getBoundingClientRect().width));
expect(widths).toEqual([33.328125, 33.328125, 33.34375]);   // WebKit LayoutUnit distribution at 1/64 px
```
The report gives per-mode status and the units in use:
```json
"area.layout.grid": { "status": "exact", "mechanism": "implementation", "mechanismDetail": "taffy-fork, LayoutUnit(1/64)", "verifiedBy": ["wpt", "parity"] }
```

**Performance.**
| Workload | Budget |
|---|---|
| Full layout, 1,000 block and inline boxes | < 4 ms |
| Full layout, 10,000 boxes, mixed flex and grid | < 35 ms |
| Incremental relayout after a text change in one paragraph | < 0.5 ms |
| Line breaking and shaping, 100 KB of Latin text | < 20 ms |

**Technical constraints.** Each family's layout is an independent implementation, so exact geometry is reached and proven area by area through the parity harness.

**Testing and acceptance.** WPT `css/css-flexbox/`, `css/css-grid/`, `css/CSS2/` (block, inline, floats), `css/css-tables/`, `css/css-position/`, `css/css-anchor-position/`, `css/css-multicol/`, `css/css-writing-modes/`, `css/css-sizing/`, `css/css-text/`, `css/css-ruby/`: at least 99% agreement at the parity bar; geometry within 1 CSS pixel on at least 99.5% of reference-suite elements.

### Scrolling
**Expected behaviour.** Scroll containers, scrollbars from the profile's native theme, scroll snap, smooth scrolling with the target's curve, scroll anchoring, `scrollIntoView` options, overscroll behaviour, `scrollend`, and the visual viewport for pinch zoom on touch profiles.

**How it works.** Scroll offsets live in the native core per scroll container; classic scrollbars reduce the content box by the theme's thickness, overlay scrollbars don't; smooth scrolling runs on the frame loop with the target family's animation curve and duration; scroll anchoring selects anchors by the CSS Scroll Anchoring algorithm; scroll events fire once per frame in the rendering steps.

**Usage.**
```ts
await page.mouse.wheel(0, 300);
await env.clock.runFor(500);
expect(await page.evaluate(() => scrollY)).toBe(300);
await env.update({ input: { touch: true } });
await page.touchscreen.pinch({ x: 200, y: 300 }, 2.0);   // visual viewport scale 2
```

**Testing and acceptance.** WPT `css/css-scroll-snap/`, `css/css-scroll-anchoring/`, `css/cssom-view/` scrolling tests: at least 98% agreement; wheel-sequence suite offsets identical to full mode per frame.

### Fragmentation and print
**Expected behaviour.** Page and column fragmentation, `@page` rules (size, margins, margin boxes), `print` media for `page.pdf()` and print emulation.

**How it works.** Printing re-lays out the document with `print` media into page fragmentainers sized from `@page` and the print options, paints each page into a Skia PDF document (`SkPDF`), and embeds the profile's fonts as subsets.

**Usage.**
```ts
const pdf = await page.pdf({ format: 'A4', printBackground: true });
await env.update({ media: { type: 'print' } });          // print emulation for screenshots
```

**Testing and acceptance.** WPT `css/css-page/` and `css/css-break/`: at least 97% agreement; page count and page-break positions identical to full mode on the print suite.

### Geometry APIs
**Expected behaviour.** `getBoundingClientRect`, `getClientRects`, offsets, client and scroll sizes, `elementFromPoint`, `elementsFromPoint`, `caretPositionFromPoint`, `checkVisibility`, `getBoxQuads` where the target ships it, ResizeObserver and IntersectionObserver entries.

**How it works.** Each API is a host call that ensures layout is clean, reads the fragment tree, applies transforms and the target's rounding, and returns values in CSS pixels; observers compute entries in the rendering steps.

**Usage.**
```ts
const rects = await page.evaluate(() => [...document.querySelector('span')!.getClientRects()].map(r => r.toJSON()));
```

**Testing and acceptance.** WPT `css/cssom-view/`, `resize-observer/`, `intersection-observer/`: at least 99% agreement; geometry within 1 CSS pixel on at least 99.5% of elements.

## Text and fonts

**Expected behaviour.** HarfBuzz shaping with the profile's exact font files, OpenType features, variable fonts, color fonts (COLRv1, SVG, bitmap) and emoji; ICU line breaking, word breaking and bidi matching the target's ICU version; hyphenation dictionaries per language; font matching and fallback per script from the profile's fallback chains; `@font-face` loading with `font-display` timing on the shared clock; the `FontFace` API and `document.fonts`; rasterization identical to the profile's OS.

**Components.**
| Component | Role | Version tracking | Licence |
|---|---|---|---|
| HarfBuzz (`harfbuzz-sys`) | Shaping | The release the target browser bundles | Old MIT |
| ICU4C (`rust_icu`) with the target's ICU data file | Segmentation, bidi | The target browser's ICU version | Unicode-3.0 |
| Skia font managers (`SkFontMgr` custom data manager) and Skia's scalers | Glyph outlines, rasterization | The profile's Skia milestone | BSD-3-Clause |
| Hyphenation dictionaries (Hunspell-format `hyph_*.dic`, Chromium's and Firefox's) | Hyphenation | Per browser version | Per dictionary |
| Every OS's font files | Font data | Per OS version, with a hash manifest | Per font |

**How it works.**
- **Font set.** The `FontProvider` loads the profile's font set (every OS version's fonts ship with devicelab, verified against a manifest of file hashes per OS version) and builds a family table, generic-family defaults (`serif`, `sans-serif`, `monospace`, `system-ui`, `ui-*`, `emoji`, `math`) and fallback chains per script and language.
- **Matching.** CSS Fonts 4 matching (stretch, style, weight) over the family table; `@font-face` sources load through the fetch layer with `font-display` periods on the shared clock; `unicode-range` subsetting picks faces per character.
- **Shaping.** Runs are itemised by script, bidi level, font and features; HarfBuzz shapes each run with the CSS `font-feature-settings`, `font-variation-settings`, `font-kerning` and `font-variant-*` features applied.
- **Rasterization.** Glyphs come from the profile OS's own rasterizer through the glyph service. Lite's Skia is a strike client (`SkStrikeClient`, Skia's remote glyph cache, the mechanism Chromium uses to rasterize glyphs outside the process that draws them). It sends strike requests (font file hash, size, transform, rendering parameters) to a strike server (`SkStrikeServer`) running on a host of the profile's OS with Skia's DirectWrite, Core Text or FreeType font manager, the profile's font files and the OS rendering parameters the browser sets for each text context (ClearType or grayscale mode, gamma, contrast and pixel geometry on Windows; font smoothing and subpixel positioning on macOS; hinting, LCD filter and stem darkening from fontconfig on Linux). On a host of the profile's OS the server runs in-process. Glyph masks, metrics and paths are cached by content (font hash, size, parameters) in a local strike cache shared across sessions and CI runs, and prewarmed caches for the reference corpus and the top 10,000 glyph-size pairs per OS ship as data packs, so most sessions rasterize with no round trip.

**Usage.**
```json
"fonts": { "ref": "fonts/windows-11-26100" }
```
```ts
expect(await page.evaluate(() => document.fonts.check('16px "Segoe UI"'))).toBe(true);
expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toBe('"Times New Roman"');   // default serif on Windows
```
```sh
npx devicelab fonts verify --profile win11-chrome-stable-1080p     # every file's hash against the manifest
npx devicelab fonts fallback --profile win11-chrome-stable-1080p --text "שלום 你好 🙂"   # chosen face per script
```

**Performance.** Shaping cache hit < 1 µs per word; cold shaping 10,000 words < 8 ms; glyph atlas raster of a 1080p text-heavy page < 6 ms.

**Testing and acceptance.** WPT `css/css-fonts/`, `css/css-text/`, `css/css-text-decor/`, `css/css-font-loading/`: at least 99% agreement. Text-metric corpus (advances and line breaks for 40 scripts): identical to the OS-matched full-mode reference. Text scenes: SSIM ≥ 0.995 against the OS-matched reference on every host.

## Paint, compositing and images

### Painting and compositing
**Expected behaviour.** Skia painting of backgrounds, borders (all styles and radii), shadows, outlines and focus rings, text decorations, gradients, filters and backdrop filters, masks and clip paths, blend modes, transforms (2D and 3D with `preserve-3d`), opacity and stacking contexts; form controls painted from the native-theme data harvested for the profile's OS.

**Architecture.**
```text
 fragment tree ─► paint walk (stacking contexts, CSS paint order) ─► display list (per layer)
                                                                        │
           layerization (3D transforms, will-change, video, canvas, ─►  layer tree
           backdrop-filter, animations on transform/opacity, overflow scroll)
                                                                        │
                               damage tracking ─► tiles (256×256) ─► Skia raster (CPU, or GPU on the GpuBackend)
                                                                        │
                                                   compositor: transforms, opacity, clips, filters ─► frame
```

**How it works.** The paint walk follows CSS 2.2 Appendix E paint order per stacking context and records Skia drawing commands into display lists (`SkPicture`). Layerization follows Chromium's compositing reasons so layer boundaries (and their effect on anti-aliasing and blending) match the target. Damage tracking re-rasterizes only tiles whose display items changed. The compositor composes layer tiles with transforms, opacity, clips and filters; compositor animations update only layer properties. Raster runs on the CPU (deterministic across hosts) for `gpu: 'swiftshader'` and through Skia's GPU backend on the session's GPU device for `gpu: 'host'` and `gpu: 'farm'`.

**Usage.**
```ts
await page.screenshot({ path: 'card.png', clip: { x: 0, y: 0, width: 400, height: 300 } });
await page.locator('.dialog').screenshot({ path: 'dialog.png' });
```

**Performance.** Paint and CPU raster of a 1920×1080 viewport < 12 ms cold, < 2 ms for a small damage rect; compositing a frame < 1 ms; screenshot PNG encoding of 1920×1080 < 15 ms.

**Testing and acceptance.** WPT reftests in `css/css-backgrounds/`, `css/css-masking/`, `css/filter-effects/`, `css/compositing/`, `css/css-transforms/`: at least 98% agreement. Reference-suite screenshots within the agreed threshold of full mode on SwiftShader on at least 98% of pages at the parity bar.

### Color management
**Expected behaviour.** sRGB, Display P3 and wider gamuts; image color profiles; HDR content where the profile's display has it; CSS Color 4 and 5 spaces in styles.

**How it works.** The output color space is the profile display's (sRGB, Display P3, Rec. 2020); skcms converts embedded image profiles; CSS colors in wide-gamut spaces are converted with the target's gamut-mapping rules; HDR images and video use Skia's HDR color spaces when the profile's display reports `dynamic-range: high`.

**Usage.**
```json
"display": { "ref": "display/macbook-pro-14-xdr", "colorGamut": "p3", "dynamicRange": "high" }
```
```ts
expect(await page.evaluate(() => matchMedia('(color-gamut: p3)').matches)).toBe(true);
```

**Testing and acceptance.** WPT `css/css-color/` reftests: at least 98% agreement; color-profile image scenes within ΔE2000 < 1 of full mode.

### Images
**Expected behaviour.** Decoding with the formats that browser version supports (PNG and APNG, JPEG, GIF, WebP, AVIF, JPEG XL where shipped, BMP, ICO, SVG), animated images on the shared clock, `decode()`, lazy loading, `srcset` and `sizes` selection from the profile's scaling factor, `image-orientation` from EXIF.

**Components.**
| Format | Decoder | Licence |
|---|---|---|
| JPEG | libjpeg-turbo | BSD-3-Clause and IJG |
| PNG, APNG | `png` crate | MIT or Apache-2.0 |
| GIF | `gif` crate | MIT or Apache-2.0 |
| WebP | libwebp | BSD-3-Clause |
| AVIF | libavif with dav1d | BSD-2-Clause |
| JPEG XL | libjxl | BSD-3-Clause |
| BMP, ICO | `image` crate decoders | MIT or Apache-2.0 |
| SVG as image | devicelab's own SVG rendering (the same DOM, style, layout and paint, in a restricted document) | — |

**How it works.** Decoding runs on a background thread pool; images decode at the size they're drawn (downscaled decoding for JPEG), with a decoded-image cache sized from the profile's memory; animated images advance frames on the shared clock with the browser's minimum frame delay rules; `loading="lazy"` uses the target's distance thresholds per connection type.

**Usage.**
```ts
await env.update({ display: { scaleFactor: 2 } });
await page.goto('https://app.test/gallery');
expect(await page.evaluate(() => (document.querySelector('img') as HTMLImageElement).currentSrc)).toMatch(/@2x/);
```

**Performance.** Decoding a 12-megapixel JPEG < 60 ms; a 1080p AVIF < 40 ms.

**Testing and acceptance.** WPT `html/semantics/embedded-content/the-img-element/` and image-decoding tests: at least 99% agreement; decoded-pixel comparison with full mode: identical for lossless formats, PSNR ≥ 50 dB for lossy formats.

### Screenshots
**Expected behaviour.** Screenshots of the viewport, the full page or an element, at the profile's device pixel ratio, with the same scrollbar, caret and animation state as full mode's screenshot command.

**Usage.**
```ts
await page.screenshot({ path: 'full.png', fullPage: true, animations: 'disabled', caret: 'hide' });
```

**Testing and acceptance.** Screenshot dimensions identical to full mode for every profile; pixel content as for painting above.

## Graphics

### Canvas 2D
**Expected behaviour.** Skia, including OffscreenCanvas in workers, ImageBitmap, Path2D, text metrics, filters, color spaces and `willReadFrequently`, `toBlob` and `toDataURL` with the browser's encoder settings, context loss and restore.

**How it works.** Each canvas owns a Skia surface: a CPU raster surface, or a GPU surface on the session's `GpuBackend` device, chosen by the browser's own rules (canvas size thresholds, `willReadFrequently`, readback heuristics); text uses the same font stack as page text.

**Usage.**
```ts
const data = await page.evaluate(() => {
  const c = new OffscreenCanvas(100, 50); const g = c.getContext('2d')!;
  g.font = '16px sans-serif'; g.fillText('devicelab', 4, 30);
  return g.measureText('devicelab').width;
});
```

**Testing and acceptance.** WPT `html/canvas/`: at least 99% agreement; canvas scene library pixels within threshold of full mode on the matching backend.

### WebGL 1 and 2
**Expected behaviour.** Real drawing through ANGLE, on SwiftShader with limits configured to the profile's GPU, on the host GPU (`gpu: 'host'`), or on a real GPU of the profile's exact model in the render farm (`gpu: 'farm'`), so pixels come from the profile's own GPU. Limits, extensions, precision formats, context attributes and renderer strings come from the profile.

**How it works.** WebGL calls go through generated bindings to ANGLE's GLES entry points on the selected backend (Direct3D 11 for Windows profiles on Windows hosts, Metal for macOS profiles on Mac hosts, Vulkan or OpenGL on Linux, SwiftShader's Vulkan everywhere). `getParameter` limits, the extension list and shader precision formats come from the profile's GPU data; SwiftShader is configured to honour those limits. ANGLE's shader translator validates shaders with the target's rules, so compile errors and info logs match. For `farm`, GLES calls are serialised into a command stream to a farm host running ANGLE on the profile's GPU, and readbacks and presented frames come back over the same channel.

**Usage.**
```ts
await launch('win11-chrome-stable-1080p', { engine: 'lite', gpu: 'swiftshader' });
const r = await page.evaluate(() => {
  const gl = document.createElement('canvas').getContext('webgl2')!;
  const ext = gl.getExtension('WEBGL_debug_renderer_info')!;
  return [gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)];
});
// [16384, 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Laptop GPU (0x00002560) Direct3D11 vs_5_0 ps_5_0, D3D11)']
await env.devices.gpu.loseContext({ reason: 'gpu-reset' });   // test recovery paths
```

**Testing and acceptance.** The Khronos WebGL conformance tests at the profile's limits: identical results to full mode on the matching backend.

### WebGPU
**Expected behaviour.** Real adapters and devices through Dawn (or wgpu for Firefox profiles), locally or over Dawn's wire protocol to the render farm, with the profile's limits, features and adapter info.

**How it works.** `navigator.gpu` bindings call Dawn's `webgpu.h` API on the selected backend (Direct3D 12, Metal, Vulkan, SwiftShader); adapter info, limits (with Chromium's limit tiers) and features come from the profile; for `farm`, Dawn's wire client serialises commands to a Dawn wire server on a farm GPU of the profile's model; for Firefox profiles, wgpu provides the same API with Firefox's validation and error messages.

**Usage.**
```ts
await launch('linux-firefox-stable-1080p', { engine: 'lite', gpu: 'wgpu' });
const limits = await page.evaluate(async () => (await (await navigator.gpu.requestAdapter())!.requestDevice()).limits.maxBufferSize);
```

**Testing and acceptance.** The WebGPU CTS (gpuweb/cts) at the profile's limits: identical results to full mode on the matching backend.

### WebNN
**Expected behaviour.** Machine-learning graphs on the profile's backend class (CPU, GPU, NPU) through LiteRT, DirectML and Core ML, with the profile's supported operators and data types.

**How it works.** `MLContext` creation picks the backend for the profile's device class; graphs build through the WebNN graph builder and compile to the backend's model format; operator support and data types follow the profile's browser version.

**Usage.**
```json
"ml": { "deviceTypes": ["cpu", "gpu", "npu"] }
```
```ts
const ok = await page.evaluate(async () => !!(await navigator.ml.createContext({ deviceType: 'npu' })));
```

**Testing and acceptance.** WPT `webnn/` conformance: at least 97% agreement with full mode on the same backend class.

## Networking and storage

### Fetch semantics and the transport boundary
**Expected behaviour.** The Fetch standard with CORS, CORP, COEP, CSP, mixed content, HTTPS upgrades, HSTS (with the preload list of that browser version), referrer policy, client hints, `Sec-Fetch-*`, Private Network Access and service-worker interception, per browser version; every profile on its own browser family's network stack (Chromium's, Firefox's or Apple's), with HTTP/1.1, HTTP/2, HTTP/3, WebSocket, EventSource and WebTransport.

**Architecture.**
```text
 fetch() / navigation / <img> / WebSocket / EventSource / WebTransport
            │
            ▼
 fetch layer (@devicelab/lite-net, per browser version, from data)
   request setup: client hints, Sec-Fetch-*, Accept, Accept-Language, Referer, cookies, Signature headers
   policy: CSP, mixed content, HTTPS upgrade, HSTS, CORS preflight cache, CORP/COEP, PNA, SameSite
   service-worker interception ─► ServiceWorkerGlobalScope 'fetch' event
   HTTP cache (partitioned by network isolation key)
            │ TransportRequest
            ▼
 NetTransport ─┬─ cronet           (Chromium //net: BoringSSL, QUIC, HTTP/2, cert verifier, HSTS preload)
               ├─ gecko-components (Firefox's Necko with neqo and NSS, in devicelab-necko-host per Firefox release)
               ├─ apple            (URLSession, Network.framework in the devicelab-net-apple helper)
               └─ node             (undici HTTP/1.1+HTTP/2, node:tls, node:quic)
```

**How it works.** The fetch layer implements the Fetch standard's main fetch, HTTP fetch and HTTP-network-or-cache fetch, with every version-dependent rule (when a family started upgrading mixed images, partitioning caches, defaulting `SameSite=Lax`) read from data for the profile's browser version. Requests leave the fetch layer as `TransportRequest`s to the transport chosen by the `transport` option (`cronet` through `crates/lite-net-cronet`; `gecko-components` over IPC to `devicelab-necko-host`, an `xpcshell`-based process built per Firefox release that runs Firefox's own Necko, neqo and NSS; `apple` over IPC to the `devicelab-net-apple` helper; `node` in-process): each transport performs DNS, connection pooling, TLS, certificate verification, ALPN and Alt-Svc on its family's own code and returns headers, body stream, negotiated protocol, TLS parameters and connection timing, which feed `PerformanceResourceTiming` (`nextHopProtocol`, `secureConnectionStart`). Failures carry the family's own error names (`net::ERR_*`, `SEC_ERROR_*`/`SSL_ERROR_*`, `NSURLErrorDomain` codes). When the profile's `automation.agentSignature.enabled` is true, the fetch layer signs outgoing requests with HTTP Message Signatures (RFC 9421), adding `Signature-Input`, `Signature` and the Web Bot Auth `Signature-Agent` header with the configured key.

**Usage.**
```ts
const env = await launch('win11-chrome-stable-1080p', { engine: 'lite', transport: 'cronet', netlab: true });
const site = await env.netlab!.serve({ host: 'h3.app.test', http: ['h3'], altSvc: true });
await page.goto(site.url); await page.reload();
expect(await page.evaluate(() => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).nextHopProtocol)).toBe('h3');
expect(env.netlab!.lastHandshake(site).clientHello.summary).toBeDefined();   // JA4-style summary for diagnostics
```
```json
"automation": { "agentSignature": { "enabled": true, "keyRef": "env:DEVICELAB_AGENT_KEY", "signatureAgent": "https://qa.example/.well-known/http-message-signatures-directory" } }
```

**Performance.** Fetch-layer overhead per request < 50 µs; Cronet transport request overhead < 200 µs above the network; HTTP cache lookup < 20 µs.

**Testing and acceptance.** WPT `fetch/`, `cors/`, `content-security-policy/`, `mixed-content/`, `referrer-policy/`, `client-hints/`: at least 99% agreement. Every network lab scenario: the same success or failure, the same error name, the same `nextHopProtocol` and the same negotiated parameters as full mode for the family's transport.

### Cookies
**Expected behaviour.** `SameSite` defaults per version, prefixes, partitioned cookies (CHIPS), third-party cookie settings, `document.cookie` and the Cookie Store API, cookie size and count limits per family.

**How it works.** A cookie jar per browser context in `crates/lite-net` implements RFC 6265bis with the family's parsing quirks and limits from data; partitioned cookies key on the top-level site; third-party blocking follows the profile's `browser.settings.thirdPartyCookies`.

**Usage.**
```json
"browser": { "settings": { "thirdPartyCookies": "blocked" } }
```
```ts
await ctx.addCookies([{ name: 'sid', value: 'x', domain: 'app.test', path: '/', sameSite: 'Lax' }]);
expect(await ctx.cookies('https://app.test')).toHaveLength(1);
```

**Testing and acceptance.** WPT `cookies/`, `cookie-store/`: at least 99% agreement; the cookie corpus from full mode parsed identically.

### Storage
**Expected behaviour.** localStorage, sessionStorage, IndexedDB, the Cache API, the Storage API (quotas from the profile's disk and browser rules, `persist()`, `estimate()`), the origin private file system, Web Locks and BroadcastChannel; all partitioned per the browser version's rules (storage keys of top-level site plus origin, with the ancestor-chain bit in Chromium), and ephemeral or persisted per session.

**Components.** SQLite (bundled through `rusqlite`) in `crates/lite-storage` for IndexedDB, the Cache API metadata and Web Storage; a content-addressed blob directory for Cache API bodies, IndexedDB blobs and OPFS files.

**How it works.** IndexedDB keys encode with an order-preserving binary encoding per the IndexedDB key ordering rules; object stores and indexes are SQLite tables with transactions mapped to IndexedDB's scopes and durability; values are serialised with the realm host's structured-clone serializer (V8 `ValueSerializer` in V8 hosts, SpiderMonkey's structured clone, JavaScriptCore's serializer) with host-object hooks for `Blob`, `File`, `ImageBitmap` and `CryptoKey`. Ephemeral sessions use SQLite in-memory databases; persisted sessions use files under the session's profile directory. Quota follows the family's rules from data (Chromium: an origin can use up to 60% of the profile's disk size), so `estimate()` reports the profile device's numbers.

**Usage.**
```json
"storage": { "persist": true, "diskGB": 256, "dir": ".devicelab/state/app-test" }
```
```ts
const { quota } = await page.evaluate(() => navigator.storage.estimate());
expect(quota).toBe(Math.floor(256e9 * 0.6));     // Chromium rule for the profile's disk
const state = await ctx.storageState();           // export for reuse
```

**Performance.** IndexedDB `put` of 1,000 small records in one transaction < 15 ms; `getAll` of 10,000 records < 20 ms.

**Testing and acceptance.** WPT `IndexedDB/`, `webstorage/`, `service-workers/cache-storage/`, `storage/`, `fs/`, `web-locks/`, `webmessaging/broadcastchannel/`: at least 99% agreement; partitioning suite (third-party iframes across top-level sites) identical to full mode.

### Navigation
**Expected behaviour.** Page loads with the full lifecycle, `history` and the Navigation API, `location`, fragment navigation, the back/forward cache with its eligibility rules, `beforeunload`, `pagehide` and `pageshow`, `visibilitychange`, iframes (including `srcdoc` and sandboxing), `window.open` with popup rules, `postMessage`, downloads.

**How it works.** A session-history model per traversable follows HTML's navigation and traversal algorithms; documents are created in realms chosen by agent-cluster keys; the back/forward cache keeps documents frozen with the target family's eligibility rules (from data: unload handlers, open connections, `Cache-Control: no-store`); popups open as new pages subject to the profile's popup-blocking setting and user activation.

**Usage.**
```ts
await page.goto('https://app.test/a'); await page.goto('https://app.test/b');
await page.goBack();
expect(await page.evaluate(() => (performance.getEntriesByType('navigation')[0] as any).type)).toBe('back_forward');
expect(await page.evaluate(() => (window as any).__restoredFromBfcache)).toBe(true);
const [popup] = await Promise.all([page.waitForEvent('popup'), page.click('#open')]);
```

**Testing and acceptance.** WPT `html/browsers/`, `navigation-api/`, `html/semantics/document-lifecycle/`: at least 98% agreement; bfcache eligibility suite identical to full mode.

### Workers
**Expected behaviour.** Dedicated, shared and service workers, and audio and paint worklets, with the target's lifecycle, message ordering, module workers, `importScripts`, and service-worker update, idle termination and navigation preload.

**How it works.** Under `node-v8`, each dedicated worker is a `worker_threads` `Worker` with its own isolate and the worker global's bindings; `postMessage` uses structured clone with transfer, and `SharedArrayBuffer`s are shared when the agent cluster allows it. Shared workers are one thread per (constructor origin, name, storage key) per session, connected to every client by `MessagePort`s. Service workers keep a registration store per storage key, run install, activate and fetch events on their own thread, intercept requests in the fetch layer's handle-fetch step, update by the byte-for-byte check, and terminate after the family's idle timeout (Chromium: 30 seconds idle). Audio worklets run on the Web Audio render thread; paint worklets run on a paint thread with the CSS Painting API.

**Usage.**
```ts
await page.goto('https://app.test/');   // registers /sw.js
await page.evaluate(() => navigator.serviceWorker.ready);
await env.update({ network: { offline: true } });
await page.reload();                    // served by the service worker
const sw = page.workers().find(w => w.kind === 'service')!;
```

**Performance.** Dedicated worker start (`node-v8`) < 8 ms; message round trip < 50 µs.

**Testing and acceptance.** WPT `workers/`, `service-workers/`, `webaudio/the-audio-api/the-audioworklet-interface/`, `css/css-paint-api/`: at least 98% agreement.

## Input and accessibility

### Input and hit testing
**Expected behaviour.** The `Page` API sends trusted input through hit testing against real layout: mouse, pointer, touch (multi-touch and gestures), pen, wheel, and keyboard with the profile's layout and IME composition. Focus management, sequential focus navigation, `:focus-visible` heuristics, text selection, drag and drop (including files), file choosers, pointer capture and pointer lock, fullscreen.

**Architecture.**
```text
 Page API (mouse.click, touchscreen.tap, keyboard.type, pen.draw)
     │ input events in screen coordinates
     ▼
 input router ─► hit test (fragment tree, stacking order, transforms, pointer-events, touch-action)
     │
     ▼
 event generation per target family: pointerdown/mousedown/focus/…/click, coalesced and predicted events,
 click count from the OS double-click interval, default actions (focus, selection, scrolling, form submit)
```

**How it works.** Hit testing walks the fragment tree in reverse paint order with inverse transforms and clip regions; event sequences, their properties (`buttons`, `pressure`, `tiltX`, `twist`, `pointerType`, `detail`) and default actions follow the target family, from traces recorded in full mode; events are dispatched as user-agent events with `isTrusted: true`; keyboard events map through the profile's keyboard layout (`key` and `code` for QWERTZ, AZERTY, JIS and others), dead keys and IME composition sessions (`compositionstart`, `compositionupdate`, `compositionend`) with a modelled candidate window positioned at the caret.

**Usage.**
```json
"input": { "touch": true, "pointer": "coarse", "hover": false, "keyboardLayout": "de-DE" }
```
```ts
await page.keyboard.press('KeyY');                        // German layout: key === 'z'
await page.touchscreen.tap(120, 300);
await page.keyboard.imeSetComposition('にほん', { selection: [3, 3] });
await page.keyboard.imeCommit('日本');
```

**Performance.** Hit test on a 10,000-box page < 50 µs; a click (hit test, events, default actions) < 0.5 ms of engine time.

**Testing and acceptance.** WPT `pointerevents/`, `uievents/`, `html/interaction/focus/`, `html/editing/dnd/`: at least 98% agreement; interaction suite event logs identical to full mode.

### Dialogs
**Expected behaviour.** `alert`, `confirm`, `prompt` and `beforeunload` are surfaced to the test through the `Page` API, as in full mode.

**Usage.**
```ts
page.on('dialog', d => d.accept('devicelab'));
await page.click('#rename');
```

### Accessibility tree
**Expected behaviour.** The accessibility tree is built from the DOM and layout with the target browser's role and name computation, so role-based locators find the same elements as in full mode, and the tree can be exposed to platform accessibility APIs.

**Components.** devicelab's tree builder implementing WAI-ARIA 1.2/1.3, HTML-AAM, SVG-AAM and AccName 1.2; AccessKit for platform exposure (UI Automation on Windows, NSAccessibility on macOS, AT-SPI on Linux).

**How it works.** Roles come from HTML-AAM mappings and ARIA attributes, with each family's deviations (implicit roles, `generic` pruning, name-from-content rules) recorded from full mode's accessibility trees (CDP `Accessibility.getFullAXTree`, BiDi and WebKit equivalents); names and descriptions follow AccName's algorithm over the DOM and computed styles (hidden content, `::before`/`::after` content); states (`checked`, `expanded`, `disabled`, `focusable`) come from DOM state; bounds come from layout. When platform exposure is on, AccessKit publishes the tree as a native window's accessibility tree, so screen-reader automation can read it.

**Usage.**
```ts
await page.getByRole('button', { name: 'Sign in' }).click();
const tree = await page.accessibilityTree({ interestingOnly: true });
await launch(p, { engine: 'lite', accessibility: { platform: true } });   // expose through UIA / NSAccessibility / AT-SPI
```

**Testing and acceptance.** WPT `accname/`, `html-aam/`, `wai-aria/`: at least 99% agreement; full accessibility trees on the reference suite identical to full mode.

## Media and devices

### Audio and video
**Expected behaviour.** Audio and video elements with real decoding of every codec the browsers support, built in, plus host OS decoders; Media Source Extensions, WebCodecs, playback timing on the shared clock, and `canPlayType` and Media Capabilities answers from the profile.

**Components.**
| Component | Role | Licence |
|---|---|---|
| FFmpeg libavcodec, libavformat | H.264, HEVC, AAC, MP3, FLAC, Vorbis decoding; MP4, WebM, Ogg, WAV demuxing | LGPL-2.1+ |
| dav1d | AV1 decoding | BSD-2-Clause |
| libvpx | VP8 and VP9 decoding and encoding | BSD-3-Clause |
| libopus | Opus decoding and encoding | BSD-3-Clause |
| Media Foundation, VideoToolbox, VA-API | Hardware decoding and encoding for profiles whose GPU has it | OS components |

**How it works.** The media pipeline demuxes, decodes on a media thread, and presents frames on the frame loop and audio through the Web Audio output, synchronised to the shared clock; hardware paths decode through the host OS framework when the profile reports hardware decode for that codec. MSE buffers with each family's eviction and coded-frame-processing rules; WebCodecs `VideoDecoder`, `VideoEncoder`, `AudioDecoder` and `AudioEncoder` use the same decoders, with `isConfigSupported` answering from the profile's codec data; `VideoFrame`s import into canvas, WebGL and WebGPU (`importExternalTexture`).

**Usage.**
```ts
expect(await page.evaluate(() => document.createElement('video').canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"'))).toBe('probably');
expect(await page.evaluate(async () => (await navigator.mediaCapabilities.decodingInfo({
  type: 'media-source', video: { contentType: 'video/webm; codecs="av01.0.05M.08"', width: 1920, height: 1080, bitrate: 4e6, framerate: 30 } })).powerEfficient)).toBe(true);
await env.clock.runFor(10_000);   // ten seconds of playback under the virtual clock
```

**Performance.** 1080p AV1 software decode at ≥ 60 fps on a 4-core host; frame presentation jitter < 1 ms under the real clock.

**Testing and acceptance.** WPT `media-source/`, `webcodecs/`, `media-capabilities/`, `html/semantics/embedded-content/media-elements/`: at least 98% agreement; decoded frames identical (bit-exact) to the same decoder in full mode.

### Web Audio
**Expected behaviour.** Web Audio through a native implementation, with the profile's sample rate and output latency.

**How it works.** node-web-audio-api (the Rust `web-audio-api` crate) provides the audio graph, render thread and `AudioWorklet`; the profile sets `sampleRate`, `baseLatency` and `outputLatency`; under the virtual clock the render thread runs in lockstep with the clock and writes output to a buffer instead of a device.

**Usage.**
```json
"audio": { "sampleRate": 48000, "baseLatency": 0.01, "outputLatency": 0.04 }
```
```ts
expect(await page.evaluate(() => new AudioContext().sampleRate)).toBe(48000);
const wav = await env.devices.speakers('default').capture({ seconds: 2 });   // rendered output for assertions
```

**Testing and acceptance.** WPT `webaudio/`: at least 97% agreement; rendered output of the audio scene suite within −90 dBFS difference of full mode on the same sample rate.

### Encrypted Media Extensions
**Expected behaviour.** Encrypted Media Extensions with every key system: Clear Key, and Widevine, PlayReady and FairPlay through licensed CDM integration.

**How it works.** `requestMediaKeySystemAccess` answers from the profile's key-system data; Clear Key decrypts CENC (`cenc` AES-CTR and `cbcs` AES-CBC with patterns) in `crates/lite-media`; commercial key systems load the vendor's CDM through its CDM interface under the licence the integration holds.

**Usage.**
```ts
const access = await page.evaluate(() => navigator.requestMediaKeySystemAccess('org.w3.clearkey', [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }] }]).then(a => a.keySystem));
```

**Testing and acceptance.** WPT `encrypted-media/` Clear Key tests: 100% agreement.

### WebXR and Web Speech
**Expected behaviour.** WebXR through the WebXR test API's simulated headsets and controllers; Web Speech recognition and synthesis with the profile's voices.

**How it works.** `navigator.xr` uses a simulated device implementing the WebXR Test API's `FakeXRDevice` with the profile's headset resolution, field of view and refresh rate, rendering through the session's `GpuBackend`; speech synthesis lists the profile's OS voices and renders through an offline synthesizer into the audio output; recognition reads audio from the virtual microphone and returns results from a scripted transcript or an on-device recogniser model.

**Usage.**
```json
"devices": { "xr": ["xr/quest-3"], "voices": { "ref": "voices/windows-11-en-US" } }
```
```ts
await env.devices.xr.headset('quest-3').setViewerPose({ position: [0, 1.6, 0] });
await env.devices.microphone('array').speak('fixtures/hello.wav', { transcript: 'hello' });
```

**Testing and acceptance.** WPT `webxr/` and `speech-api/`: at least 97% agreement; behaviour identical in both engines on the device contract tests.

### Permissions and simulated devices
**Expected behaviour.** Permissions from the profile; simulated devices (cameras, microphones, authenticators, sensors, geolocation, gamepads, Bluetooth, USB, HID, serial) modelled on the browsers' own testing hooks, so lite and full mode agree.

**How it works.** A permission store per browser context answers `navigator.permissions.query()` and gates APIs; prompts surface through `page.ui`. Simulated devices implement the same models as the browsers' testing hooks: virtual authenticators (resident keys, user verification, PRF, large blobs), sensor readings, geolocation positions and routes, gamepads with the standard mapping, Bluetooth peripherals with GATT services, USB, HID and serial devices with descriptors and transfer handlers, and media capture streams from files or synthetic patterns.

**Usage.**
```json
"permissions": { "geolocation": "granted", "camera": "prompt" },
"devices": { "cameras": ["camera/integrated-hd"], "authenticators": [{ "transport": "internal", "residentKey": true }] }
```
```ts
await env.devices.geolocation.set({ latitude: 52.52, longitude: 13.405, accuracy: 10 });
const usb = await env.devices.usb.attach({ vendorId: 0x2341, productId: 0x0043, onTransferIn: () => new Uint8Array([1, 2]) });
page.ui.on('permission-prompt', p => p.accept());
```
Each simulated device appears in the report with status `simulated`.

**Testing and acceptance.** Device contract tests run in both engines with identical results; WPT `permissions/`, `webauthn/`, `geolocation/`, `orientation-event/`, `gamepad/`, `webusb/`, `webhid/`, `serial/`, `web-bluetooth/`: at least 97% agreement.

## Browser UI and extensions

### Browser UI models
**Expected behaviour.** Browser UI surfaces as objects in the `Page` API: permission prompts (accept, deny, dismiss), infobars, the download bubble, the print preview with exact pagination, authentication dialogs, certificate interstitials, and an address-bar model with the browser's own typed-URL handling (HTTPS-first, search fallback, autocompletion of schemes).

**How it works.** Each surface is a state machine with the browser family's decisions (when a prompt is shown, quiet-UI rules, how many dismissals lead to auto-block, which certificate errors are bypassable) from data recorded in full mode; the address-bar model implements the family's URL fix-up and HTTPS-first upgrade rules.

**Usage.**
```ts
page.ui.on('permission-prompt', p => p.dismiss());
await page.ui.addressBar.type('app.test/login');          // → https://app.test/login under HTTPS-first
const dl = await page.ui.waitForDownload(() => page.click('#export'));
expect(dl.suggestedFilename).toBe('report.csv');
```

**Testing and acceptance.** The UI-decision suite (prompt sequences, URL fix-up corpus, interstitial cases) identical to full mode per browser version; every surface reported `simulated`.

### Extension runtime
**Expected behaviour.** Chrome's Manifest V3 APIs and Firefox's WebExtensions APIs (content scripts, service-worker backgrounds, `declarativeNetRequest`, storage, messaging, `tabs`, `scripting`, `webRequest` in Firefox), so pages can be tested with the extensions their users run, inside lite mode.

**How it works.** `@devicelab/extensions` loads the extension's manifest, runs its background service worker or event page as a worker with the `chrome.*` or `browser.*` API bindings, injects content scripts into isolated worlds at the declared run points, evaluates `declarativeNetRequest` rulesets in the fetch layer with Chromium's rule-priority semantics, and routes `runtime` messaging between contexts.

**Usage.**
```json
"browser": { "extensions": [{ "path": "extensions/my-blocker", "kind": "mv3" }] }
```
```ts
await page.goto('https://ads.app.test/');
expect(await page.locator('.ad').count()).toBe(0);
```

**Testing and acceptance.** The extension contract suite (API calls, event order, DNR matching corpus) identical to full mode with the same extension.

## Profile values
**Expected behaviour.** Navigator, screen, `devicePixelRatio`, client hints, media queries (with change events when the profile changes during a test), Intl and time from the profile, the Network Information API from the shaping preset, and everything else the probe page reads.

**How it works.** Values come from the resolved profile at realm creation; `env.update()` changes them and fires the browser's change events (`change` on `MediaQueryList`, `resize`, `orientationchange`, `languagechange`, `change` on `navigator.connection`); Intl uses the realm host's ICU at the target's version with the profile's locale and time zone.

**Usage.**
```ts
await env.update({ display: { orientation: 'landscape-primary' }, locale: 'fr-FR', timezone: 'Asia/Tokyo' });
expect(await page.evaluate(() => new Date(0).toLocaleString())).toBe('01/01/1970 09:00:00');
```

**Testing and acceptance.** The probe page (more than 300 values in the page, an iframe and every worker type) returns exactly the same values as full mode: 100% for every profile.

## Performance APIs
**Expected behaviour.** Performance timeline entries with the target's timer resolution: navigation and resource timing (with real negotiated protocols and phases), paint timing, Largest Contentful Paint, Layout Instability, Event Timing and Interaction to Next Paint, Long Tasks and Long Animation Frames, user timing, `measureUserAgentSpecificMemory`.

**How it works.** Entries are produced by the same subsystems that do the work: the transport's connection timing feeds resource timing; the paint step reports first paint, first contentful paint and LCP candidates; layout reports shifts with the Layout Instability algorithm; the event loop reports long tasks and long animation frames with script attribution; timestamps are coarsened to the profile's resolution.

**Usage.**
```ts
const lcp = await page.evaluate(() => new Promise<number>(r => new PerformanceObserver(l => r(l.getEntries().at(-1)!.startTime)).observe({ type: 'largest-contentful-paint', buffered: true })));
```

**Testing and acceptance.** WPT `performance-timeline/`, `resource-timing/`, `navigation-timing/`, `paint-timing/`, `largest-contentful-paint/`, `layout-instability/`, `event-timing/`, `long-animation-frames/`: at least 98% agreement; entry types and order identical to full mode on the reference suite.

## Instrumentation, with no automation indicator reaching the page
**Expected behaviour.** Lite mode sets `navigator.webdriver` to `false`, with the property descriptor and prototype location of the profile's browser, in every realm, so that nothing code running inside the session can observe distinguishes it from a non-automated install; the applied report, available only on the launching side, lists it and every other automation indicator that would otherwise have been present, in the `automation` section. `@devicelab/instrumentation` drives lite mode through the same `Instrumentation` API as full mode, so init scripts, isolated worlds and target auto-attach work identically.

**How it works.**
- **Indicators.** The `automation` section — on the launching side only, never reachable from a realm the page or its workers run in — lists the protocol (`lite`, or `cdp` and `webdriver-bidi` when external tools attach), `navigator.webdriver: { pageVisibleValue: false, sessionIsAutomated: true }`, the session behaviour, the variations state, and agent signing.
- **Session behaviour.** `automation.sessionBehaviour: 'ordinary'` makes lite mode model an ordinary user's session defaults for the profile's browser (background timer throttling, first-run state, prompts); `'automation-defaults'` models the defaults automation launch switches set. Neither setting makes an indicator appear to the page; the report lists each page-visible difference from an ordinary session in `deltasFromOrdinary`.
- **Variations.** With `automation.variations: 'seed'`, lite mode reads the feature state recorded in full mode for the given `variationsSeed`, so platform-surface and CSS gating include the features that seed enables.
- **Init scripts and isolated worlds.** `addInitScript` runs before page scripts in the selected realms; `world: 'isolated'` runs in a separate realm sharing the DOM with the page, as browsers' isolated worlds do.
- **Agent signing.** With `automation.agentSignature.enabled` — off by default — the fetch layer signs requests with RFC 9421 HTTP Message Signatures and the Web Bot Auth `Signature-Agent` header, for servers that choose to check it.

**Usage.**
```json
"automation": { "protocol": "cdp", "sessionBehaviour": "ordinary", "variations": "seed", "variationsSeed": "seeds/chrome-131-stable.bin",
                "agentSignature": { "enabled": false } }
```
```ts
await env.instrumentation.addInitScript(`window.__probe = []`, { world: 'isolated', realms: ['window', 'iframe'] });
expect(await env.page.evaluate(() => navigator.webdriver)).toBe(false);
const a = env.report().toJSON().automation;   // only reachable here, on the launching side
expect(a.indicators).toContainEqual(expect.objectContaining({ name: 'navigator.webdriver', pageVisibleValue: false, sessionIsAutomated: true }));
```

**Testing and acceptance.** The automation-indicator suite compares lite mode's page-visible indicator state with a non-automated install's, for every profile and setting: identical; and compares lite mode's full, launching-side `automation` section and `deltasFromOrdinary` with full mode's: identical. Signed requests, where agent signing is turned on, verify against the published key directory in the network lab.

## DevTools and debugging

### The CDP endpoint
**Expected behaviour.** A Chrome DevTools Protocol endpoint (`@devicelab/lite-cdp`) serves the Browser, Target, Page, Runtime, Debugger, Profiler, HeapProfiler, DOM, CSS, DOMSnapshot, Overlay, Network, Fetch, Emulation, Input, Accessibility, Storage, Log, Performance and Tracing domains, so Chrome DevTools, Puppeteer and Playwright's `connectOverCDP` can attach to a lite session; a WebDriver BiDi endpoint serves the `session`, `browsingContext`, `script`, `network`, `input`, `storage`, `log`, `emulation` and `permissions` modules over the same internals.

**Architecture.**
```text
 DevTools / Puppeteer / Playwright ──ws──► lite-cdp router ─┬─ Runtime, Debugger, Profiler, HeapProfiler ─► realm host inspector
                                                            ├─ DOM, CSS, DOMSnapshot, Overlay ─► DOM + native core
                                                            ├─ Network, Fetch ─► fetch layer events and interception
                                                            ├─ Page, Target, Browser ─► browsing-context manager
                                                            ├─ Input, Emulation ─► Page API, profile updates
                                                            └─ Accessibility, Storage, Tracing ─► a11y tree, storage, trace
```

**How it works.** Each lite page, iframe and worker is a CDP target with its own session; `Target.setAutoAttach` with `waitForDebuggerOnStart` pauses new targets until the client resumes them; `Runtime` and `Debugger` messages pass to the realm host's inspector; DOM node ids map to mirror node ids; `CSS.getMatchedStylesForNode` reads Stylo's rule tree; `Overlay` draws highlights into a separate compositor layer of the screencast; `Page.startScreencast` streams composited frames.

**Usage.**
```ts
const env = await launch(p, { engine: 'lite', devtools: true });
console.log(env.endpoints!.cdp);      // ws://127.0.0.1:9333/devtools/browser/<token>
const browser = await chromium.connectOverCDP(env.endpoints!.cdp);
```
```sh
npx devicelab launch linux-chrome-stable-1080p --engine lite --devtools   # opens Chrome DevTools on the lite session
```

**Testing and acceptance.** Puppeteer's and Playwright's protocol test suites for the served domains pass against lite mode; DevTools' Elements, Console, Sources, Network and Performance panels work on the reference suite.

### Traces
**Expected behaviour.** Traces in the same format as full mode, so the same trace viewer works for both.

**Usage.**
```ts
await env.tracing.start({ screenshots: true, categories: ['devtools.timeline', 'v8'] });
await page.goto('https://app.test/');
await env.tracing.stop({ path: 'trace.json' });    // opens in Chrome's Performance panel and Perfetto
```

## Determinism controls

### Virtual time and seeded randomness
**Expected behaviour.** Virtual time, seeded `Math.random` and `crypto.getRandomValues` (opt-in), frozen animations, and network replay from recorded sessions, so a lite test can run identically every time.

**How it works.** Under `clock: 'virtual'`, every time source (`Date`, `performance.now()`, timers, rAF, media, animations, the network shaper) reads the `Clock`, which advances only when the event loop is idle or the test calls `runFor`; seeded randomness replaces each realm's random source with a per-realm stream derived from the session seed; network replay serves responses from a recorded log.

**Usage.**
```ts
const env = await launch(p, { engine: 'lite', clock: 'virtual', determinism: { seed: 42, animations: 'frozen', network: 'replay:fixtures/session.erlog' } });
await env.clock.runUntilIdle();
```
Seeded sources appear in the report as `simulated`.

**Testing and acceptance.** The determinism suite runs each reference page 20 times: identical DOM, screenshots and event logs every run.

### Snapshots
**Expected behaviour.** A whole environment (realm heaps, DOM, native-core state, storage, clock) is captured after setup, so tests start from a warm snapshot in a few milliseconds and can branch from any point.

**How it works.** A snapshot is two parts: an engine image of the freshly initialised environment (a V8 startup snapshot holding the bindings and DOM for the profile's browser version in `pinned-v8`; the bindings bundle's V8 code cache in `node-v8`; a pre-initialised global for SpiderMonkey and JavaScriptCore) plus the session's record-and-replay log up to the named checkpoint, with copies of the SQLite storage files and cookie jar at that point. Restore boots from the engine image and replays the log under the virtual clock at CPU speed (network bodies, timer firings and inputs come from the log, so nothing waits), then verifies the restored state's hash against the checkpoint's hash. Branching restores the same snapshot into several sessions in parallel.

**Usage.**
```ts
const env = await launch(p, { engine: 'lite', clock: 'virtual', record: true });
await signIn(await env.newPage());
const ref = await env.snapshot('signed-in');
const [a, b] = await env.snapshots.branch(ref, 2);   // two independent sessions from the same state
```
```sh
npx devicelab snapshot ls
npx devicelab snapshot describe signed-in      # size, profile hash, engine versions, checkpoint hash
```

**Performance.** Fresh environment from the engine image < 20 ms; restoring a typical sign-in checkpoint (≈2,000 logged events) < 100 ms; snapshot size < 5 MB plus storage.

**Technical constraints.** Restore time grows with the amount of work replayed up to the checkpoint; GPU contexts and sockets are re-created from their recorded descriptors during replay.

**Testing and acceptance.** For every reference flow, the restored state (DOM hash, layout hash, storage hash, clock) equals the checkpoint state: 100%.

### Record and replay
**Expected behaviour.** Every input, network response, timer and random value is recorded, so any failing run replays exactly, step by step, with time-travel debugging in DevTools.

**How it works.**
- **What is logged:** every source of nondeterminism at the boundary of the environment: clock reads, random values, network responses (headers, body chunks and their timing), DNS answers, user input from the `Page` API, task-selection decisions, message delivery order between threads, worker and service-worker lifecycle events, GPU readbacks, file-chooser answers, device readings, and `Atomics` wake-ups between threads sharing memory.
- **Format:** an append-only log (`.erlog`) of length-prefixed MessagePack records with a header (profile hash, engine and component versions), zstd-compressed in 1 MB frames, with large bodies stored as content-addressed blobs and periodic checkpoint records carrying the DOM, layout and storage hashes.
- **Replay:** the environment runs with every logged source served from the log and the scheduler following the logged decisions; at each checkpoint the live hashes are compared with the logged ones, and the first divergent record is reported with the event index, the realm and a DOM diff.
- **Time travel:** DevTools' debugger can jump to any event index; devicelab restores the nearest snapshot and replays forward to that index.

**Usage.**
```ts
const env = await launch(p, { engine: 'lite', record: { path: 'artifacts/run.erlog' } });
```
```sh
npx devicelab replay artifacts/run.erlog                # replays headless and checks for divergence
npx devicelab replay artifacts/run.erlog --devtools     # step and time-travel in DevTools
```
A failing parity or accuracy issue carries its `.erlog` attachment, so it reproduces exactly.

**Performance.** Recording overhead < 10% of runtime; log size < 1 MB per minute of interactive testing excluding bodies; replay at ≥ 5× real time.

**Testing and acceptance.** Every reference flow recorded and replayed 10 times with zero divergence; the divergence detector finds injected nondeterminism at the first divergent event in 100% of seeded fault cases.

## Test-runner integration
**Expected behaviour.** Vitest, Jest and `node:test` environments for component tests, selected with one line of config, with each profile available as a preset; for page-level tests, `launch(profile, { engine: 'lite' })` returns the same `Page` API as full mode, so the same test file runs on either engine.

**How it works.** The `devicelab` environment creates one lite session per test file (or per worker with `isolate: false`), installs the Window realm's globals as the test's globals, and tears the session down after the file; profile presets resolve by id; a matrix option runs one file across many profiles.

**Usage.**
```ts
// vitest.config.ts
export default {
  test: {
    environment: 'devicelab',
    environmentOptions: { profile: 'win11-chrome-stable-1080p', realm: 'node-v8', clock: 'virtual' },
  },
};
```
```js
// jest.config.js
module.exports = { testEnvironment: 'devicelab/jest', testEnvironmentOptions: { profile: 'linux-firefox-stable-1080p' } };
```
```ts
// node:test
import { test } from 'node:test';
import { withDeviceLab } from 'devicelab/node-test';
test('renders', withDeviceLab({ profile: 'macos15-safari-m2-retina' }, async ({ page }) => { /* … */ }));
```

**Performance.** A component test starts in under 50 ms; a page-level test in under 150 ms.

**Testing and acceptance.** Each runner integration passes its own example suite on all three host OSes.

## Performance budgets by layer
| Layer | Measure | Budget |
|---|---|---|
| Session | Component-test start (`node-v8`, warm caches) | < 50 ms |
| Session | Page-level test start (`node-v8`) | < 150 ms |
| Session | Page-level test start (`pinned-v8` realm process) | < 200 ms |
| Realm | New Window realm with bindings | < 5 ms |
| Boundary | Host call / 1,000-mutation flush | < 200 ns / < 0.3 ms |
| Parse | 1 MB HTML | < 25 ms |
| Style | Full style, 10,000 elements (4 cores) / incremental class toggle | < 15 ms / < 0.3 ms |
| Layout | Full layout, 1,000 boxes / 10,000 boxes / incremental text edit | < 4 ms / < 35 ms / < 0.5 ms |
| Paint | 1920×1080 CPU raster cold / damage only | < 12 ms / < 2 ms |
| Screenshot | 1920×1080 PNG | < 30 ms end to end |
| Memory | Blank page (`node-v8`) / 10,000-node page | < 25 MB / < 120 MB |
| Network | Fetch-layer overhead per request | < 50 µs |
| Replay | Recording overhead | < 10% |

**Usage.** `npx devicelab bench lite --profile linux-chrome-stable-1080p` runs the budget suite and prints each measure against its budget; CI fails on a regression of more than 10%.

## Parity phases
- **L1, platform and DOM (M2):** the generated platform surface with secure-context gating, builtin and CSS feature gating, profile values, `matchMedia`, Intl, the clock, the event loop, the HTML parser and DOM, basic page loading over the `node` transport, and the shared `Page` API. The full-mode probe page passes in lite mode.
- **L2, CSS and layout (M3):** the Stylo cascade and computed styles; every layout mode listed above; text shaping with the profile's fonts; native-theme metrics; geometry APIs, observers and scrolling.
- **L3, rendering and graphics (M4, v1.0):** painting, compositing, images, color management and screenshots; Canvas 2D; WebGL through ANGLE and WebGPU through Dawn, on SwiftShader with profile-matched limits, on the host GPU, or in the render farm; WebNN.
- **L4, platform services (after v1.0):** the family network transports and complete fetch semantics, storage, navigation and the back/forward cache, iframes and origins, workers and service workers, input and focus, media with every codec and key system, WebXR and Web Speech, simulated devices, the accessibility tree, browser UI surfaces, the extension runtime, snapshots, record and replay, and the CDP and BiDi endpoints.
- **L5, parity hardening (after v1.0):** differential fuzzing, where generated pages and scripts run in both engines and every difference becomes a bug with a minimal reproduction; raising web-platform-tests agreement directory by directory; checking the parity bar profile by profile.
- **L6, engine families (after v1.0, alongside L4 and L5):** the `pinned-v8`, `spidermonkey` and `javascriptcore` realm hosts for every browser version, wgpu for Firefox-profile WebGPU, and the Firefox and Apple network transports, so Firefox and Safari profiles reach the same parity as Chromium ones.

### Acceptance numbers per phase
| Phase | Criteria |
|---|---|
| L1 | Probe values 100% match; WPT `dom/`, `html/syntax/`, `webidl/`, `idlharness` agreement ≥ 95%; surface probe 100% on `http:`, `https:`, loopback and treated-as-secure origins; component-test start < 50 ms |
| L2 | WPT CSS cascade, selectors, flexbox, grid, block, inline, tables and media queries agreement ≥ 90%; geometry within 1 CSS px on ≥ 95% of elements; text metrics identical on the Linux profiles |
| L3 | Screenshots within threshold on ≥ 80% of reference pages; WPT `html/canvas/` ≥ 90%; Khronos and WebGPU CTS identical to full mode on the matching backend at profile limits |
| L4 | Every network lab scenario identical with `cronet` for Chromium profiles; WPT fetch, storage, workers, navigation ≥ 97%; event-order logs identical on the interaction suite; replay divergence zero on reference flows |
| L5 | Every M1 profile meets the parity bar |
| L6 | test262 100% agreement per pinned host; the first Firefox and Safari profiles meet the parity bar |

**Usage.** `npx devicelab parity --phase L2 <profile>` runs exactly the suites of a phase; the dashboard shows each phase's criteria per profile.

## Measuring parity
- A differential harness runs each reference page, network scenario and included web-platform-test in lite mode and full mode with the same profile, with full mode on an OS-matched reference host for OS-dependent areas.
- It compares DOM snapshots, computed styles, geometry, the accessibility tree, event logs, probe values, performance entries, network outcomes (including the lab's ClientHello summaries and negotiated parameters) and screenshots. Software rendering is compared with full mode on SwiftShader; host-GPU rendering with full mode on the same host GPU.
- Every mismatch is filed automatically with a minimal reproduction (delta debugging on the page, the style sheet and the script) and its record-and-replay log.
- The parity score for each profile and area is published on the dashboard and tracked over time.

**Usage.**
```sh
npx devicelab parity win11-chrome-stable-1080p --areas css-layout,rendering --reference-host grid
npx devicelab parity win11-chrome-stable-1080p --file reference/pages/layout/grid-07.html --explain   # per-element diff
```
```ts
import { runParity } from '@devicelab/validate';
const r = await runParity('linux-chrome-stable-1080p', { suites: ['probe', 'wpt:css/css-flexbox', 'reference:layout'] });
expect(r.score.areas.cssLayout).toBeGreaterThanOrEqual(0.99);
```

## The parity bar (when full mode becomes optional)
A profile meets the parity bar when all of these hold. The numbers are a first proposal; ADR 6 fixes them.
- 100% of probe values match.
- At least 99% agreement with full mode on the included web-platform-tests.
- Geometry within 1 CSS pixel on at least 99.5% of elements in the reference suite.
- Screenshots within the agreed threshold on at least 98% of reference pages.
- Identical event-order logs on the interaction suite.
- Identical outcomes on every network lab scenario.
- No open high-severity parity bug.

**Usage.** When a profile meets the bar, `launch(profile)` with no `engine` option defaults to lite mode, and the report's `engine.defaultReason` says so; until then the default is full mode, with the unmet criteria listed. `npx devicelab parity <profile> --bar` prints each criterion as met or unmet.

## Exit criteria
- **At v1.0 (end of L3):** at least 90% web-platform-tests agreement with full mode in DOM, CSSOM, CSS flexbox, grid and block layout, media queries and Canvas 2D; geometry within 1 CSS pixel on at least 95% of elements; screenshots within threshold on at least 80% of reference pages; 100% probe value match; a component test starts in under 50 ms and a page-level test in under 150 ms.
- **After L5:** every M1 profile meets the parity bar.
- **After L6:** the first Firefox and Safari profiles meet the parity bar.

## Duration
L1 to L3 run from M2 to v1.0, about 26 weeks. L4 and L5 follow v1.0 and are estimated at 6–12 months for a small team, with L6 alongside. This is the biggest piece of devicelab, and the parity score turns it into steady, visible progress.
