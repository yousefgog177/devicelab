# ADR 0011: The lite-mode CDP endpoint and which domains it serves

- Status: proposed (drafted 2026-12-26, needs owner review). No endpoint exists: `@devicelab/lite-cdp` is not created, lite mode is phase L1 on jsdom, and `launch()` has no `devtools` option. The current code only records the absence: the lite report lists `automation` as `unsupported` with the reason "lite L1 serves no CDP or BiDi endpoint (lite-cdp)" (`packages/lite/src/platform.ts` line 1029)
- Records: the CDP domains and WebDriver BiDi modules lite mode serves, how each maps to lite internals, and how the endpoint is exposed and reported (plans/02-architecture.md "ADRs", row 11).
- Scope: an endpoint for debugging and for attaching standard tools to a lite session. Nothing in this ADR concerns hiding automation or detection. The plans/05 section "Instrumentation, with no automation indicator reaching the page", plans/13 §6–§8 and ADRs 17, 20 and 21 are out of scope (docs/OWNER-QUESTIONS.md, the paragraph on automation-hiding work).

## Context

- **Plans.**
  - plans/02-architecture.md "Packages" (`@devicelab/lite-cdp`, lines 189–193): a CDP endpoint so DevTools, Puppeteer and Playwright's `connectOverCDP` can attach to a lite session, plus a WebDriver BiDi endpoint "over the same internals". Turned on by `launch(…, { devtools: true })` or `devicelab launch --engine lite --devtools`. `@devicelab/instrumentation` lists `@devicelab/lite-cdp` among its callers (line 143).
  - plans/02 "Core interfaces → `launch()` and the session": `devtools?: boolean` ("lite: serve CDP and BiDi endpoints", line 380) and `Session.endpoints?: { cdp?, bidi? }` (line 398).
  - plans/02 "Core interfaces → `Instrumentation` and `ProtocolAdapter`" (lines 677–714): `Instrumentation.protocol` includes `'lite'`; `ProtocolAdapter.transport` is `'pipe' | 'websocket' | 'in-process'`. "Lite mode answers the same calls in-process and through `@devicelab/lite-cdp`."
  - plans/02 "Process model": the worker-process diagram (lines 864–874) places `@devicelab/lite-cdp` in the test process, with realm processes behind framed IPC. "IPC channels" (line 905): CDP and BiDi endpoints for external tools are WebSockets "bound to loopback with a random token in the path", about 100 µs per round trip. "Security model of devicelab itself" (line 950) repeats the loopback-and-token rule.
  - plans/05-lite-engine.md "DevTools and debugging → The CDP endpoint" (lines 1086–1111): 20 CDP domains (Browser, Target, Page, Runtime, Debugger, Profiler, HeapProfiler, DOM, CSS, DOMSnapshot, Overlay, Network, Fetch, Emulation, Input, Accessibility, Storage, Log, Performance, Tracing) and 9 BiDi modules (`session`, `browsingContext`, `script`, `network`, `input`, `storage`, `log`, `emulation`, `permissions`). A router diagram maps domain groups to the realm host inspector, the DOM and native core, the fetch layer, the browsing-context manager, the Page API and profile updates, and the accessibility tree, storage and trace. Acceptance: Puppeteer's and Playwright's protocol test suites for the served domains pass, and the DevTools Elements, Console, Sources, Network and Performance panels work on the reference suite.
  - plans/05 "Realm hosts → Inspector bridging" (line 208): `node-v8` uses `node:inspector` sessions (each `vm` context is a CDP execution context), `pinned-v8` a `v8_inspector` per isolate, `spidermonkey` maps the `Debugger` API onto CDP, `javascriptcore` maps Web Inspector's `Debugger` and `Runtime` onto CDP. "Every host therefore serves CDP `Runtime` and `Debugger` to the lite CDP endpoint."
  - plans/05 "Parity phases" (line 1238): the CDP and BiDi endpoints are part of **L4** (after v1.0).
  - plans/13-lastplan.md §2 (table, line 57): lite mode is an "in-process host, with a CDP endpoint for external tools". §2.1 lists the domains full mode uses and the flat-session auto-attach flow. §2.5: devicelab owns every `Emulation.*`, user-agent, `Fetch`, auto-attach and permission command, attached libraries get no context options, and a contract test audits interop sessions for overlapping overrides. §10 (line 969): `@devicelab/lite-cdp` reports a devicelab product name in `Browser.getVersion`, and every attachment is recorded in the report (`report().automation.interop`, with `exposeCdpEndpoint()` returning `wsEndpoint` in the §10 usage example).
  - plans/01-research.md R14: the `bidi-support` collector gives the BiDi module support matrix.
- **Research.**
  - research/emulation/cdp-protocol.json: protocol 1.3 from `devtools-protocol@0.0.1778351`, 59 domains, 682 commands, 232 events. research/emulation/cdp-protocol-versions.md: per-milestone stable, experimental and deprecated status for Chrome for Testing 115 to 161 (collector `tools/collectors/cdp-protocol`).
  - research/emulation/bidi-support.json: chromium-bidi 17.0.2, vendored in Chromium 159.0.8154.112 at `third_party/chromium-bidi`, maps BiDi onto CDP; per-module counts for Chromium and Firefox (collector `tools/collectors/bidi-support`).
  - research/decisions.md D-013 (feeds ADR 11): prebuilt rusty_v8 v158.1.0 carries V8 15.8.62.23 while Chrome 159 ships V8 15.9.128.73. The JavaScript engine version a lite session runs can therefore differ from the profile's browser.
- **Code (read 2026-12-26).**
  - `packages/lite` is phase L1 on jsdom 31.3.0 (`src/index.ts` header; `package.json`). It has no protocol server and no inspector bridge. `LitePage` offers `goto`, `evaluate`/`evaluateRaw`, cookies and `close` as function calls (`src/page.ts`).
  - `packages/devicelab/src/report.ts` lines 119–123 and 339: the lite report's `automation` block is `{ protocol: 'none', transport: 'in-process', launchSwitches: [] }`. The type allows only `'cdp' | 'none'`.
  - `packages/devicelab/src/launch.ts`: `LaunchOptions` has no `devtools` key, and `NOT_AVAILABLE` (lines 417–429) does not list it. A JavaScript caller passing `devtools: true` is therefore neither served nor refused (TypeScript callers get a type error). No unknown-option check was found; this reading is unverified by a test.
  - `packages/instrumentation` is client-side only: `CdpConnection`, `BidiClient`, target managers, `InitApplier`, and a `Transport` interface whose header says pipes, WebSockets and in-process fakes are interchangeable (`src/transport.ts` lines 3–6). `ProtocolClient.protocol` is `'cdp' | 'bidi'` (`src/protocol.ts`). Full mode runs its sessions on it (`packages/full/src/cdp/connection.ts` header).
- **Related ADRs.** ADR 4 fixes the lite engine base (Stylo, Taffy plus devicelab layout, Skia, html5ever, the engine-neutral DOM). ADR 7 fixes `RealmHost`, including `AgentCluster.inspector()` returning an `InspectorChannel` for CDP `Runtime` and `Debugger`. ADR 9 places the fetch layer, whose events and interception `Network` and `Fetch` would use. ADR 2 defines the `runtime` layer (`session.update()`). ADR 10 defines statuses and reasons.

## Decision (proposed)

### 1. One router, two front ends, off by default
- `@devicelab/lite-cdp` is a **protocol router in the test process**. It is the only place where CDP methods map to lite internals. Realm hosts in worker processes are reached through the existing framed IPC; the router never runs inside a realm process.
- **External front end.** With `devtools: true`, the router listens on a WebSocket bound to `127.0.0.1` on a random port (port 0, not the plans/05 example 9333), under a path containing a random 128-bit token: `ws://127.0.0.1:<port>/devtools/browser/<token>`. `/json/version` and `/json/list` are served only under the same token prefix, so `connectOverCDP` works with either the WebSocket or the HTTP form. `Session.endpoints.cdp` and `.bidi` carry the URLs. Without `devtools`, nothing listens.
- **In-process front end.** `env.instrumentation.raw()` in lite mode returns a `ProtocolAdapter` with `transport: 'in-process'` that calls the same router directly. devicelab's own Page API does **not** go through CDP; it keeps calling lite internals as functions (plans/13 §10), so the router is never on the hot path of a test that does not attach a tool.

### 2. Domains served and their mapping

| Tier | Domains | Lite internal | Earliest phase |
|---|---|---|---|
| Attach (required for `connectOverCDP` and Puppeteer `connect`) | `Browser`, `Target`, `Page` (lifecycle, navigation, `addScriptToEvaluateOnNewDocument`, `createIsolatedWorld`, screenshots, screencast), `Runtime`, `Log` | Browsing-context manager; realm host inspector (ADR 7); console capture | `Runtime` and `Log` after the realm host exists; screenshots and screencast after L3 |
| Test control | `Network`, `Fetch`, `Emulation`, `Input`, `Storage` | Fetch layer events and interception (ADR 9); profile runtime layer (§4); Page API input; storage layer | L4 (fetch layer, storage); `Emulation` and `Input` once the Page API has them |
| DevTools panels | `Debugger`, `Profiler`, `HeapProfiler`, `DOM`, `CSS`, `DOMSnapshot`, `Overlay`, `Accessibility`, `Performance`, `Tracing` | Realm host inspector; engine-neutral DOM mirror ids; Stylo rule tree (`CSS.getMatchedStylesForNode`); compositor overlay layer; accessibility tree; trace recorder | `Debugger` family with the realm host; `DOM`, `CSS`, `DOMSnapshot` after L2; `Overlay` after L3; `Accessibility` after L4 |

- The served set is the plans/05 list of 20 domains, no more. Domains full mode uses that plans/05 does not list (`WebAuthn`, `DeviceAccess`, `BluetoothEmulation`, `ServiceWorker`, `CacheStorage`, `IndexedDB`, `Security`, `Audits`; plans/13 §2.1) return "method not found" in lite until a later ADR adds them.
- **Per-milestone command set.** For a profile's browser milestone, the router accepts only commands and emits only events present in that milestone's protocol (research/emulation/cdp-protocol-versions.md). A command the milestone has but lite cannot serve returns a protocol error naming the missing phase or component, never a silent success. A command the milestone lacks returns Chrome's own "method not found" error. `protocolVersion` is `1.3`.
- **`Browser.getVersion`** reports what runs, as plans/13 §10 asks: `product` names devicelab lite and its version, `userAgent` is the profile's user agent (the value the page sees), and `jsVersion` is the realm host's actual engine version (D-013: it may differ from the profile browser's V8).
- **Targets.** Each lite page, iframe and worker is a target with its own flat session. `Target.setAutoAttach` with `waitForDebuggerOnStart` pauses new targets until `Runtime.runIfWaitingForDebugger`, as plans/05 and plans/13 §2.1 describe.

### 3. BiDi over the same router
- For Chromium-family profiles, the BiDi endpoint runs the chromium-bidi mapper of the profile's Chromium version on top of the in-process CDP front end, as Chromium itself does. The module set is whatever that mapper supports over the domains §2 serves, cut to the plans/05 list of 9 modules.
- For Firefox and Safari profiles (realm hosts `spidermonkey` and `javascriptcore`, phase L6), the BiDi module set must follow that family's own support matrix (research/emulation/bidi-support.json), not chromium-bidi's. How that is served is left to open question 3.

### 4. Ownership of profile-changing commands
- devicelab owns the profile. An external client's `Emulation.*`, `Network.setUserAgentOverride` or `Browser.setPermission` is applied as an ADR 2 **runtime update** when the target field is in `RUNTIME_FIELDS`, so the report and `env.profile` stay true. A command that targets a field outside that set, or that has no profile field, returns a protocol error. This follows plans/13 §2.5 (one owner per override) without letting an attached tool desynchronise the report.

### 5. Reporting
- With the endpoint off, the lite `automation` block stays as today (`protocol: 'none'`, `transport: 'in-process'`).
- With it on, the block adds `endpoints` (the URLs without the token) and `interop`: one record per attachment `{ client, front: 'cdp' | 'bidi', at, domains }`, where `client` is taken from the connection's user agent if present, else `unknown`. Every runtime update made through §4 carries the attachment as its source. The type of `automation.protocol` gains `'lite'` (plans/02 `Instrumentation.protocol`).

## Alternatives considered
- **Run devicelab's own Page API over CDP in lite mode too.** One code path for both engines, but every lite call would pay serialisation and the router would sit on the hot path that plans/05 budgets in microseconds. Rejected; the in-process `ProtocolAdapter` gives raw access without that cost.
- **Serve all 59 domains of the PDL.** Most have no lite internal, so they would answer with stubs that look like success. Rejected: it breaks principle 4 and makes DevTools misleading.
- **An interim endpoint on the L1 jsdom runtime.** It could serve `Target`, `Page` and `Runtime` through `node:inspector`, but `DOM` and `CSS` would describe jsdom, not the ADR 4 engine, and the code would be thrown away at L2. Not chosen; kept as open question 4.
- **A native BiDi server written for lite.** More direct, but duplicates chromium-bidi's mapping for Chromium profiles. Kept only for non-Chromium families (open question 3).
- **Expose the endpoint on all interfaces for remote debugging.** Rejected by plans/02 "Security model". Remote access goes through the grid's tunnelled streams (ADR 14).

## Consequences
- Nothing in this ADR can be built before the realm host (ADR 7) and the engine base (ADR 4) exist. The endpoint lands piece by piece with phases L1 to L4, and each domain's arrival is a visible change in the per-milestone error responses.
- `launch.ts` needs `devtools` added to `NOT_AVAILABLE` (or to the lite refusal list in `lite.ts`) so a JavaScript caller gets `EB_COMPONENT_MISSING` instead of a silently ignored option. That is a code change outside this ADR's drafting.
- `packages/devicelab/src/report.ts` must widen `automation.protocol` and add `endpoints` and `interop` when the endpoint ships; the applied-report JSON Schema changes with it.
- The contract tests need a lite target for Puppeteer's and Playwright's protocol suites restricted to served domains, plus an audit that no external command bypassed §4.
- chromium-bidi becomes a lite dependency for Chromium profiles; its licence is unverified here (believed Apache-2.0).

## Open questions
1. **Served domain set.** Keep exactly the plans/05 list of 20 (recommended), or add the device domains (`WebAuthn`, `DeviceAccess`, `BluetoothEmulation`) once lite simulated devices exist?
2. **External `Emulation.*` commands.** Map them to runtime updates within `RUNTIME_FIELDS` and refuse the rest (recommended), refuse them all, or apply them without touching the profile?
3. **BiDi for Firefox and Safari profiles.** Serve BiDi through chromium-bidi for every family and cut the module list to the family's matrix (recommended for a first version), or write a native lite BiDi server per family at L6?
4. **Interim endpoint on L1.** Build nothing until the ADR 7 realm host exists (recommended), or ship a `Target`/`Page`/`Runtime`/`Log` endpoint on jsdom now for debugging?
5. **Port.** Random port by default with an optional fixed `devtools: { port }` (recommended), or plans/05's fixed 9333?
6. **`Browser.getVersion.product`.** A devicelab product name as plans/13 §10 says (recommended), or the profile browser's product string? Some tools branch on `product`; the devicelab name keeps the response honest about what runs.
