# ADR 0007: The `RealmHost` interface, the engine-neutral DOM, and V8 version matching

- Status: proposed (drafted 2026-12-25, needs owner review). Nothing in it has been built. No realm host, no `crates/` directory and no `@devicelab/lite-realm` package exist yet. No engine has been built on this PC
- Records: the host-call boundary, how agent clusters are grouped, and how each engine is matched to its browser version (plans/02-architecture.md "ADRs", row 7).
- Scope: browser-environment emulation for testing. Nothing in this ADR concerns hiding automation or detection.

## Context

- **Plans.**
  - plans/02-architecture.md "Core interfaces → `RealmHost`": `id`, `engine { name, version, icu, cldr, tzdata }`, `placement` (`in-process` | `worker-thread` | `worker-process`), `createAgentCluster(init)`. `AgentClusterInit` holds the HTML agent cluster key `{ site, crossOriginIsolated }`, a `surface` (the bindings bundle for one browser version), process-level `engineFlags` and `limits`. `AgentCluster` has `createRealm`, `createWorkerAgent`, `inspector()`, `heapStatistics()` and `terminate()`. `RealmInit` lists seven global types, `origin`, `secureContext`, `crossOriginIsolated`, `hostCalls` (generated from `crates/lite-core/hostcalls.idl`) and `worlds` (`main` and `isolated`).
  - plans/02 "Packages": `@devicelab/lite-realm` holds the four hosts and is selected by the `realm` launch option. The crates are `crates/realm-pinned-v8` (on `rusty_v8`), `crates/realm-spidermonkey` (on `mozjs`) and `crates/realm-jsc` (on the JavaScriptCore C API), each linked with the native core. `crates/lite-core` holds the host-call dispatcher.
  - plans/02 "Process model": `node-v8` runs in the test's process by default. `isolation: 'worker-process'` moves it into a sandboxed realm process. The other three hosts always run in realm processes, one per agent-cluster group, with framed IPC (4-byte length, MessagePack header) and a shared-memory ring for pixels.
  - plans/05-lite-engine.md "Realm hosts":
    - `node-v8`: one `vm` context per realm, created with `DONT_CONTEXTIFY`. The bindings bundle is compiled once with a code cache. All contexts of an agent cluster live in Node's isolate, and workers run on `worker_threads`.
    - `pinned-v8`: one `v8::Isolate` per agent cluster and one `v8::Context` per realm, created from a startup snapshot that already holds that version's bindings.
    - `spidermonkey`: one `JSContext` per agent cluster, and one compartment and global per realm.
    - `javascriptcore`: one `JSContextGroupRef` per agent cluster and one `JSGlobalContextRef` per realm.
    - Builtin gating against the target's builtin list. Inspector bridging to CDP `Runtime` and `Debugger`.
    - Acceptance: test262 agrees 100 % with the same engine version's published results, and the platform-surface probe matches full mode 100 %, for every pinned host.
  - plans/05 "The native core": a single `hostcalls.idl` defines about 150 calls. A generator emits napi-rs functions (`node-v8`), V8 `FunctionTemplate`s, SpiderMonkey `JSNative`s and JavaScriptCore callbacks. Mutations go through a 64 KiB ring buffer with a string side arena. Nodes are identified by a 32-bit index plus a 16-bit generation, and are released through `FinalizationRegistry`. Synchronous geometry queries block on the document thread.
  - plans/05 "Technical constraints": under `node-v8`, syntax and JIT behaviour are Node's. V8 flags are per process, so per-realm engine settings need separate realm processes.
- **Research.**
  - research/lite-components.md "Version map": Chrome 159, Edge 159 and Brave 1.101 use **V8 15.9.128.73** (`ac27cdef9f6b`, `include/v8-version.h`), with ICU 78.2, CLDR 48 and tz 2026f. Firefox 162.0.1 uses the SpiderMonkey in its own tree, with ICU 78.3, CLDR 48 and tz 2026f (`intl/tzdata` overrides the 2026a in `intl/icu`). Edge's Chromium base is `unverified`. Brave's `.113` has the same component revisions as Chrome's `.112`.
  - research/decisions.md D-013 and research/components/v8.json: prebuilt **rusty_v8 v158.1.0 carries V8 15.8.62.23**, while **Chrome 159 ships V8 15.9.128.73**. research/components/spidermonkey.json: prebuilt **mozjs (`mozjs-sys-v153.9.0-0`) tracks Firefox ESR 153.9**, so Firefox 162 needs a build from `FIREFOX_162_0_1_RELEASE`. D-013 concludes that devicelab builds both engines itself, pinned per browser version.
  - research/components/javascriptcore.json: no version map (Safari is outside the M1 set). The licence is `LGPL-2.0-or-later AND BSD-2-Clause`, unverified file by file. macOS cells are `os-component`. D-010: the WebKit tag `WebKit-7625.2.8.18.3` is not yet mapped to a Safari release.
  - research/lite-components.md "What lite mode needs": an ICU data file per browser version, a time-zone override hook, and an out-of-process host with a message channel to Node.
  - Every engine record says `bindingBasis: design … not yet validated by a spike`, and every platform cell is `needs-build`.
- **Related ADRs.**
  - docs/adr/0004-lite-mode-engine-base.md (proposed today) keeps realm hosts, the generated host-call table and `pinned-v8` out of its M0 spike (P2 "Out of scope"). Its reasoning relies on "the engine-neutral DOM and the realm-host design (ADR 7)".
  - The ADR 15 Chromium 159 checkout at `C:\src\chromium\src` contains V8 at the Chrome 159 revision and a bundled `rustc 1.101.0` (ADR 4 "This PC").
  - ADR 10 defines the report statuses this ADR uses.

## Decision (proposed)

### 1. The interface
The plans/02 sketch is kept, with four changes:
- an explicit **engine identity** with the build revision;
- a **match result** computed before the first realm is created;
- a **host-call ABI hash**;
- a **single native-to-JavaScript entry point**.

```ts
export type RealmHostId = 'node-v8' | 'pinned-v8' | 'spidermonkey' | 'javascriptcore';

export interface EngineIdentity {
  name: 'v8' | 'spidermonkey' | 'javascriptcore';
  version: string;                 // '15.9.128.73'; a Firefox tag for SpiderMonkey; a WebKit tag for JSC
  revision: string;                // source commit the binary was built from ('ac27cdef9f6b…')
  icu: string; cldr: string; tzdata: string;
  buildId: string;                 // hash of the engine binary plus its ICU data file
}

export interface EngineTarget {    // from research/components/*.json versionMap for the profile's browser
  family: 'chromium' | 'gecko' | 'webkit';
  browserVersion: string;          // '159.0.8154.112'
  engine: Omit<EngineIdentity, 'buildId'>;
}

export type EngineMatch =
  | { level: 'exact' }                                         // §4 rule 1
  | { level: 'skew'; fields: (keyof EngineIdentity)[]; detail: string }  // §4 rule 2
  | { level: 'refused'; detail: string };                      // §4 rule 3

export interface RealmHost {
  readonly id: RealmHostId;
  readonly engine: EngineIdentity;
  readonly placement: 'in-process' | 'worker-thread' | 'worker-process';
  readonly hostCallAbi: string;    // hash of hostcalls.idl the host was generated from
  match(target: EngineTarget): EngineMatch;
  createAgentCluster(init: AgentClusterInit): Promise<AgentCluster>;
  close(): Promise<void>;
}

export interface AgentClusterInit {
  key: { site: string; crossOriginIsolated: boolean };   // HTML agent cluster key
  group: string;                                          // browsing context group id; §3
  surface: SurfaceId;                                     // bindings bundle for browser + version
  engineFlags: string[];                                  // process-level; §4
  limits: { heapMB?: number; stackKB?: number };
}

export interface AgentCluster {
  createRealm(init: RealmInit): Promise<RealmHandle>;
  createWorkerAgent(init: WorkerAgentInit): Promise<AgentHandle>;   // dedicated workers join this cluster
  inspector(): InspectorChannel;                                    // CDP Runtime and Debugger
  heapStatistics(): Promise<HeapStats>;
  terminate(reason?: string): Promise<void>;
}

export interface RealmInit {
  global: 'Window' | 'DedicatedWorkerGlobalScope' | 'SharedWorkerGlobalScope' | 'ServiceWorkerGlobalScope'
        | 'AudioWorkletGlobalScope' | 'PaintWorkletGlobalScope' | 'ShadowRealmGlobalScope';
  origin: string; secureContext: boolean; crossOriginIsolated: boolean;
  hostCalls: HostCallTable;        // must have hostCallAbi === host.hostCallAbi, or creation fails
  worlds: ('main' | 'isolated')[];
}
```

### 2. The engine-neutral DOM and the host-call boundary
**One DOM for every host.** The DOM, the generated bindings, the HTML parser driver, the event loop and the fetch layer are one TypeScript code base. It is compiled into a bundle per surface (browser + version) and runs unchanged on all four hosts. The rules for that code:
- **ECMAScript only.** No Node APIs, no V8-only APIs (`Error.captureStackTrace`, `%`-natives), and no SpiderMonkey or JSC extensions. A lint rule and the contract suite enforce this.
- **One syntax baseline.** The bundle is compiled down to the syntax level of the oldest engine in the supported version window, so every host parses it. The window itself belongs to plans/02 "Versioning and compatibility".
- **Captured intrinsics.** The DOM captures the built-ins it uses (`Array.prototype.push`, `Map`, `Reflect.apply` and so on) before page script runs. A page that redefines a built-in then cannot change DOM behaviour, as in a browser where the DOM is native code.
- **No engine handles.** DOM objects are ordinary JavaScript objects. Engine-specific behaviour (`[[IsHTMLDDA]]`, cross-origin `WindowProxy` and `Location`, microtask checkpoints) is reached through a small per-host **intrinsics hook** (`host.markUndetectable`, `host.crossOriginAccessCheck`, `host.performMicrotaskCheckpoint`). Each host implements it with its engine's own facility (plans/05).

**The host-call boundary (JavaScript ↔ native core).**
- **One source.** `crates/lite-core/hostcalls.idl` is the only definition. The generator emits the Rust dispatcher and one binding per engine, as plans/05 describes. `hostCallAbi` is the hash of the IDL file. A realm refuses a table whose hash differs.
- **Argument types are restricted** to `u32`/`i32`/`f64`/`bool`, node handles (32-bit index + 16-bit generation), strings passed as offsets into the side arena, and `ArrayBuffer` views. No JavaScript object, function or promise crosses the boundary. This is what lets four engines share one native core.
- **Three call kinds:**
  - **buffered:** tree and attribute mutations go into the ring buffer, flushed as plans/05 says;
  - **synchronous:** style, geometry and hit-test queries flush and then block on the document thread;
  - **asynchronous:** decode, raster and screenshot requests return a ticket id.
- **One way back.** The native core never calls page-visible JavaScript directly. Results for tickets, and native events (image decoded, font loaded, resize-observer data), arrive through a single `deliver(batch)` entry point that the event loop queues as tasks. Task ordering therefore stays in the engine-neutral event loop on every host.
- **Placement.** Under `node-v8`, host calls are napi-rs functions in the test process. In realm processes, the native core is linked into the same process and called directly from the engine callbacks, so no host call crosses IPC. Only test-process ↔ realm-process traffic (page commands, results, events, pixels) uses the plans/02 IPC framing.

### 3. Agent clusters and their grouping
- **Key.** An agent cluster is keyed by HTML's agent cluster key: the site, or the origin when `crossOriginIsolated` or origin-keyed. Same-site windows in one browsing context group share one cluster. Dedicated workers belong to their owner's cluster. Shared workers, service workers and worklets get their own agents, as the plans/02 globals list implies.
- **Engine mapping.**

| Host | Agent cluster | Realm | Dedicated worker | Shared and service workers |
|---|---|---|---|---|
| `node-v8` (in-process) | a set of `vm` contexts in Node's isolate | `vm` context (`DONT_CONTEXTIFY`) | `worker_threads` isolate | `worker_threads` isolate |
| `pinned-v8` | `v8::Isolate` | `v8::Context` from the per-surface snapshot | isolate on a thread of the same process | isolate on a thread; its own process when its group differs |
| `spidermonkey` | `JSContext` | compartment + global | `JSContext` on a thread of the same process | as `pinned-v8` |
| `javascriptcore` | `JSContextGroupRef` | `JSGlobalContextRef` | context group on a thread of the same process | as `pinned-v8` |

- **Grouping into processes.** One realm process per **browsing context group**. All agent clusters of a group, and their workers, share the process, so `SharedArrayBuffer` and `Atomics.wait` work inside one address space (plans/02). Different groups (for example a `noopener` popup) get different processes.
- **Deviation under in-process `node-v8`.** Every agent cluster shares Node's one isolate, so separation between clusters exists only in devicelab's own cross-origin checks. Microtask queues are per context rather than per agent (plans/05). The report entry `engine.agentClusters` is `approximate` (ADR 10 reason `mechanism-limited`) when a session creates more than one cluster under in-process `node-v8`. With `isolation: 'worker-process'`, each group gets its own process, and the entry can be `exact`.

### 4. Engine version matching
**Targets come from data.** The `EngineTarget` for a profile is read from the component records' `versionMap` (research/components/v8.json, spidermonkey.json, javascriptcore.json) for the profile's browser version: engine version, revision, ICU, CLDR and tzdata.

**Rules.**
1. **`exact`.** The engine version, revision, ICU version and tzdata all equal the target's. Only then can the report's `engine.realm` entry be `exact`, and it still needs evidence (ADR 10 §2): the engine build manifest (`buildId`), plus a test262 and surface-probe run on that build.
2. **`skew`.** The engine is the same family and the same major.minor (V8) or the same release train (SpiderMonkey), with a different build number, patch or ICU/tzdata version. The session runs. `engine.realm` is `approximate` with reason `version-mismatch`, and `deviation` lists the differing fields. Builtin gating (plans/05) still applies.
3. **`refused`.** Anything further off is refused by `pinned-v8`, `spidermonkey` and `javascriptcore` with error `E_ENGINE_VERSION`, unless the launch option `allowEngineSkew: true` is set, in which case it is treated as `skew`. A pinned host that silently runs the wrong engine would defeat its purpose.
4. **`node-v8` never refuses.** It always reports its real engine (Node's V8) and is `exact` only in the unlikely case that Node's V8 equals the target. Otherwise it is `approximate` with reason `version-mismatch`. Builtin gating removes members the target lacks, and spec-conformant implementations supply the members it has (mechanism `implementation`), as plans/05 says. Syntax the target has and Node's V8 lacks cannot be supplied. It is listed in `deviation`.

**How each pinned engine is obtained.**
- **`pinned-v8`.** devicelab builds the `v8` crate (rusty_v8) from source with its V8 checkout set to the target revision. For Chrome 159 that is V8 15.9.128.73 at `ac27cdef9f6b`. Prebuilt rusty_v8 releases are used only when their README's V8 version equals the target. v158.1.0 (V8 15.8.62.23) does not (D-013). ICU data comes from `chromium/deps/icu` at the Chromium tag (ICU 78.2). Edge profiles use the Chrome pin and inherit its `unverified` status until Edge's Chromium base is probed (research/lite-components.md).
- **`spidermonkey`.** devicelab builds `mozjs-sys` with `js/src` taken from the Firefox release tag (`FIREFOX_162_0_1_RELEASE`), not the ESR 153.9 that prebuilt mozjs tracks. ICU 78.3 and tz 2026f come from the same tree.
- **`javascriptcore`.** Deferred until Safari enters the profile set. There is no version map yet, and the WebKit tag is unmapped (D-010). The macOS system framework is used only when its version equals the target, which for a Safari profile other than the installed one it will not.
- **Engine flags.** `engineFlags` carry only flags the target browser itself sets at startup, plus devicelab's determinism seeds (plans/05 "Determinism controls"). Which V8 flags Chrome 159 sets has not been researched (open question 5).
- **Distribution.** Built engines are per-version optional packages fetched by the component cache (`devicelab install v8@159`, plans/05), each with its `EngineIdentity` manifest.

### 5. What is behind each implementation

| Host | Engine and binding | Build source | Licence | Placement | Report `engine.realm` |
|---|---|---|---|---|---|
| `node-v8` | Node's V8 through `vm` contexts, napi-rs for host calls, a small addon for `MarkAsUndetectable` | the running Node | BSD-3-Clause (V8), MIT (Node) | `in-process`; `worker-process` with `isolation` | `approximate` (`version-mismatch`) for every current profile |
| `pinned-v8` | V8 through rusty_v8, `v8_inspector`, startup snapshot per surface | rusty_v8 built against the target V8 revision; ICU from the Chromium tag | MIT (crate), BSD-3-Clause (V8) | `worker-process` | `exact` on evidence when rule 1 holds |
| `spidermonkey` | SpiderMonkey through mozjs, `Debugger` API mapped to CDP | mozjs-sys with `js/src` from the Firefox tag | MPL-2.0 | `worker-process` | as `pinned-v8` |
| `javascriptcore` | JSC C API, Web Inspector protocol mapped to CDP | WebKit tag, JSCOnly port (Linux, Windows) or the framework (macOS) | LGPL-2.0-or-later and BSD-2-Clause (unverified) | `worker-process` | deferred |

### 6. First proof (after the ADR 4 spike)
A follow-on spike, reusing ADR 4's addon, must show:
- (R1) the same small DOM bundle drives the ADR 4 document API through generated host calls under `node-v8` and inside a `pinned-v8` realm process;
- (R2) a rusty_v8 build at V8 15.9.128.73 on this PC, ideally from the V8 copy in the ADR 15 checkout (unverified that rusty_v8's build can use it);
- (R3) `match()` reports `exact` for that build against the Chrome 159 target and `skew` against v158.1.0;
- (R4) test262 on the built engine agrees with published V8 15.9 results.

SpiderMonkey follows at the Firefox phase.

## Alternatives considered
- **Engine-specific DOMs** (for example native bindings per engine, as browsers have). Highest fidelity of object shapes, but four DOM implementations. Rejected: plans/05 rests on one DOM, and ADR 4 assumes it.
- **A single engine for every profile** (only Node's V8, or only pinned V8). Cheapest, but Firefox and Safari profiles would run V8 builtins, syntax and Intl output. Kept only as `node-v8`, the fast default, with honest `approximate` reporting.
- **Prebuilt rusty_v8 and mozjs at the nearest version.** No build cost, but always one minor version off for V8 (15.8 against 15.9) and nine releases off for SpiderMonkey (ESR 153 against 162) at the pins. Allowed only through `allowEngineSkew`, reported as `skew`.
- **Host calls over IPC from a separate native process for every host.** One native-core process for all engines would simplify linking, but every geometry query would cross IPC (20–80 µs against a < 2 µs budget, plans/02 and plans/05). Rejected: the core is linked into each realm process.
- **One realm process per agent cluster** instead of per browsing context group. Stronger isolation, but same-group clusters (a cross-site iframe and its opener) would need cross-process `WindowProxy` messaging for `postMessage` ordering. Deferred: it can be added later as a placement option.

## Consequences
- devicelab becomes a V8 and SpiderMonkey builder: one build per browser version per target (research/lite-components.md build-spike plan). This adds CI cost and disk space on this PC, where C: and D: are both 90 % full (ADR 4).
- The bindings generator must emit four engine bindings from `hostcalls.idl`, and a snapshot builder for `pinned-v8`.
- `node-v8` results for engine-dependent behaviour (syntax, Intl output, builtin edge cases) are never `exact` for current profiles. Tests that need them must choose a pinned host.
- MPL-2.0 (SpiderMonkey) and LGPL (JSC) components are linked only into realm-process executables. ADR 1's licence choice must allow distributing them.
- The `EngineTarget` data adds a dependency on research/components `versionMap` staying current (release-watch job).

## Open questions
1. **Skew policy.** Refuse cross-minor skew by default for pinned hosts (recommended), or warn and run?
2. **Process grouping.** One realm process per browsing context group (recommended), or per agent cluster from the start?
3. **In-process `node-v8` with several agent clusters.** Accept `approximate` (recommended), or put each cross-site cluster on its own `worker_threads` isolate? That costs synchronous cross-frame access.
4. **SpiderMonkey bindings.** mozjs's Rust bindings follow ESR. Building them against a non-ESR release tree (162) may need patches (unverified). Accept carrying those patches, or run Firefox release profiles on the ESR engine as `skew`?
5. **Chrome's startup V8 flags.** Research which V8 flags Chrome 159 sets (feature-driven flags, `--js-flags` defaults) before `pinned-v8` can be `exact`. Add to the research backlog?
6. **Syntax baseline** of the DOM bundle: which oldest browser version does lite support (plans/02 "Versioning")?
7. **JSC timing.** Keep `javascriptcore` deferred until Safari joins the profile set (recommended)?
8. **Using the ADR 15 checkout's V8** for rusty_v8 builds, to avoid a second V8 checkout on a full disk: try it in R2?
