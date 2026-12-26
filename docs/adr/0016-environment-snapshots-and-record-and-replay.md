# ADR 0016: Environment snapshots and record-and-replay

- Status: proposed (drafted 2026-12-26, needs owner review). Nothing in it is implemented. There is no `@devicelab/snapshots` package and no `crates/` directory (so no `crates/replay`). `launch()` refuses the `snapshot` and `record` options with `EB_COMPONENT_MISSING` (`packages/devicelab/src/launch.ts`, `NOT_AVAILABLE` and `rejectUnavailableOptions()`), and the error codes `EB_SNAPSHOT` and `EB_REPLAY_DIVERGED` are reserved (`packages/devicelab/src/errors.ts`; docs/errors.md). The pieces this ADR builds on do exist: lite's virtual clock, the profile hash and the content-addressed evidence store
- Records: the snapshot format, what the replay log records, and how divergence is detected (plans/02-architecture.md "ADRs", row 16).
- Scope: deterministic test runs and reproducible failures. Nothing in this ADR concerns hiding automation or detection. Full-mode user-data fixtures (plans/13-lastplan.md §7.5) belong to the ordinary-session work, which is out of scope (docs/OWNER-QUESTIONS.md item A.10), and are not covered.

## Context

- **Plans.**
  - plans/02-architecture.md "Packages → `@devicelab/snapshots`": environment snapshots and record-and-replay, called through `env.snapshot()`, `launch(…, { snapshot, record })` and `devicelab replay`. "Rust crates": `crates/replay` holds the log format, writer, reader and divergence checker. "Core interfaces → `launch()` and the session": `snapshot?: string | SnapshotRef`, `record?: boolean | RecordOptions`, `Session.snapshot(name)`. "Core interfaces → `SnapshotStore`": `save(session, name)`, `restore(ref, into)`, `branch(ref, n)`, `describe(ref) → { sizeBytes, profileHash, engineVersions, createdAt }`. "Core interfaces → `Clock`": `runFor`, `runUntilIdle`, `pause`, `resume`, `setDilation`.
  - plans/05-lite-engine.md "Determinism controls":
    - "Virtual time and seeded randomness": every time source reads the `Clock`; seeded `Math.random` and `crypto.getRandomValues` per realm from the session seed; network replay from a recorded log (`determinism: { seed, animations: 'frozen', network: 'replay:fixtures/session.erlog' }`); seeded sources are reported `simulated`; the determinism suite runs each reference page 20 times with identical DOM, screenshots and event logs.
    - "Snapshots": a snapshot is an **engine image** of the freshly initialised environment (a V8 startup snapshot in `pinned-v8`, the bindings bundle's code cache in `node-v8`, a pre-initialised global for SpiderMonkey and JavaScriptCore) **plus the record-and-replay log up to a named checkpoint**, with copies of the SQLite storage files and the cookie jar. Restore boots the image, replays the log under the virtual clock at CPU speed and checks the restored state's hash against the checkpoint's. Budgets: fresh environment < 20 ms, a ≈2,000-event sign-in checkpoint < 100 ms, < 5 MB plus storage. Acceptance: restored DOM, layout and storage hashes and clock equal the checkpoint on 100% of reference flows. CLI: `devicelab snapshot ls`, `devicelab snapshot describe <name>`.
    - "Record and replay": the log holds every source of nondeterminism at the environment boundary (clock reads, random values, network responses with chunk timing, DNS answers, `Page` API input, task-selection decisions, cross-thread message order, worker and service-worker lifecycle, GPU readbacks, file-chooser answers, device readings, `Atomics` wake-ups). Format: an append-only `.erlog` of length-prefixed MessagePack records with a header (profile hash, engine and component versions), zstd in 1 MB frames, large bodies as content-addressed blobs, and periodic checkpoint records with DOM, layout and storage hashes. Replay compares hashes at each checkpoint and reports the first divergent record with event index, realm and a DOM diff. Time travel restores the nearest snapshot and replays forward. Budgets: recording overhead < 10%, < 1 MB per minute without bodies, replay ≥ 5× real time. Acceptance: zero divergence over 10 replays of every reference flow; injected nondeterminism found at the first divergent event in 100% of seeded fault cases.
  - plans/05 "Parity phases": snapshots and record-and-replay are phase **L4** (after v1.0). Acceptance L4 includes "replay divergence zero on reference flows".
  - plans/09-developer-experience-and-release.md "`launch(profile, options)`": `seed` (both engines), `snapshot` (lite), `record: boolean | { path }` (**both** engines), `clock: 'virtual'` in full mode "through the browser's virtual-time support". "DevTools and tracing" and "CLI": `devicelab replay <recording>` with `--devtools` and `--step`, a recording named `recording.ebr`, and `devicelab snapshot save|list|rm`.
  - plans/07-performance.md G3: lite virtual time; full-mode Chromium virtual time through `Emulation.setVirtualTimePolicy`; Firefox and Safari have none. Report: `performance.clock = { kind: 'virtual', dilation }`.
  - plans/08-validation.md "CI automation → Schedules and gates" and "Triage and filing reproductions": every parity and accuracy issue carries its record-and-replay trace; `devicelab repro <id>` "fetch[es] and replay[s] in both engines".
  - plans/02 "Security model of devicelab itself": reports and HAR files redact `Authorization`, `Cookie`, `Set-Cookie` and `Proxy-Authorization`; secrets are referenced by `keyRef`.
- **Conflicts between the plans.**
  - File extension: `.erlog` (plans/05) and `.ebr` (plans/09).
  - Engines: plans/05 describes record-and-replay inside lite only. plans/09 offers `record` in both engines, and plans/08 replays a finding in both.
  - CLI: `snapshot ls|describe` (plans/05) and `snapshot save|list|rm` (plans/09).
  - API: plans/02 has `SnapshotStore.branch()`; plans/05's usage calls `env.snapshots.branch(ref, 2)`.
- **Code (read 2026-12-26).**
  - `packages/devicelab/src/launch.ts`: `LaunchOptions.snapshot?: string` and `record?: boolean | { path: string }` are typed; any value throws `EB_COMPONENT_MISSING` naming "@devicelab/snapshots (environment snapshots)" or "(record and replay)". `seed` is refused the same way, naming @devicelab/instrumentation. `clock: 'virtual'` throws in full mode.
  - `packages/devicelab/src/errors.ts` and docs/errors.md: `EB_SNAPSHOT` (exit code 3, environment error) and `EB_REPLAY_DIVERGED` (exit code 1, validation or gate failure), both `raisedBy: ['reserved']`.
  - `packages/lite/src/clock.ts`: `VirtualClock`, installed by `launch()` for `clock: 'virtual'` (`packages/devicelab/src/lite.ts`). It drives timers (HTML timer model, nesting clamp), `Date`, `performance.now()` and `requestAnimationFrame` at 60 Hz, with `install`, `advance(ms)`, `runAll(limit)` and `pending()`. Its own header notes that `Intl.DateTimeFormat.prototype.format()` without a date reads V8's clock, not the virtual one. There is no seeded randomness: nothing in `packages/lite/src` replaces `Math.random` or `crypto.getRandomValues`.
  - Lite phase L1 runs on jsdom 31.3.0 in the test's own Node.js process (`node-v8`). Network traffic leaves through three separate paths: navigations (`packages/lite/src/page.ts`, Node's `fetch`), subresources (jsdom's resource loader with lite's request-header interceptor, `page.ts`) and `window.fetch` (`packages/lite/src/fetch.ts`, Node's `fetch`). jsdom's own `XMLHttpRequest` is a fourth path, not read for this ADR. Cookies are a jsdom `CookieJar` per session.
  - `packages/devicelab/src/profile-ref.ts` `profileHash()`: `sha256:` over the canonical JSON of the resolved profile. `packages/evidence/src/store.ts`: content-addressed records under the devicelab cache root (`DEVICELAB_CACHE`, else `~/.cache/devicelab`), written to a temporary file and renamed, verified against their hash on read. `packages/evidence/src/canonical.ts` holds the canonical JSON and SHA-256 helpers.
  - Node 24.16.0 on this PC has `zlib.zstdCompressSync` and `v8.startupSnapshot`. No MessagePack library is installed in the workspace.
- **Related ADRs.** ADR 7 (realm hosts; `pinned-v8` contexts from a per-surface startup snapshot; `engineFlags` carry devicelab's determinism seeds). ADR 9 (`NetTransport`: one boundary every request crosses). ADR 10 (`simulated` status; evidence records; profile hash and component versions as the currency key). ADR 11 (the lite CDP endpoint that `--devtools` time travel would attach to).

## Decision (proposed)

### 1. One log, two uses
- The **replay log** is the primary artefact. A snapshot is an engine image plus a log prefix ending at a named checkpoint, as plans/05 says. There is no separate heap-serialisation format: realm heaps, DOM and native-core state are **reconstructed** by replaying, not dumped. This keeps one format, one writer and one divergence checker, and it works for every realm host, including `node-v8` and jsdom, which cannot serialise a live heap.
- The log is written in TypeScript in `@devicelab/snapshots` first. `crates/replay` (plans/02) is created when the native core exists and must read and write the same format byte for byte. **(deviation from plans/02,** which puts the format only in Rust.)

### 2. The log format (`.erlog`, version 1)
- **Extension.** `.erlog`, as plans/05 specifies. plans/09's `.ebr` is replaced. The `e` prefix is legacy naming, like the `EB_` error codes (open question 1).
- **Container.** A fixed header, then zstd frames of at most 1 MB of uncompressed records, each frame independently decodable so a reader can seek to a checkpoint. Each record is length-prefixed MessagePack `[seq, kind, realm?, payload]`. `seq` is a gap-free event index from 0.
- **Header.** `formatVersion`, `profileHash` (`profileHash()` above), `profile` id, `engine` (`lite` | `full`), realm host id and version, browser version of the surface, component versions (the same map evidence records carry, ADR 10), devicelab version, seed, clock mode and start time, and `redactions` (which header names were redacted, §5).
- **Bodies.** A response body over 64 KiB is stored as a blob `blobs/<sha256>` beside the log (a directory or a `.erlog.zip` bundle) and referenced by hash. Smaller bodies are inline.
- **Checkpoints.** A `checkpoint` record carries `{ name?, domHash, layoutHash?, storageHash, cookieHash, clock }`. One is written every 500 events and at every `env.snapshot(name)`. `layoutHash` is absent until lite has layout (phase L2); a missing hash is skipped, never treated as equal.

### 3. What the log records, by phase
The record kinds are those plans/05 lists. Each kind is recorded only once the engine has a single choke point for it; a kind without one is listed in the header as `unrecorded`, so a replay never claims coverage it does not have.

| Kind | Choke point | Available |
|---|---|---|
| Clock reads and timer firings | `VirtualClock` (`clock.ts`) | Now (lite, `clock: 'virtual'` only) |
| Random values (`Math.random`, `crypto.getRandomValues`) | A per-realm seeded source (plans/05), still to be written | With `seed` |
| `Page` API input (navigation, evaluate, keyboard, pointer, file-chooser answers) | The lite `Page` | Now (lite) |
| Network requests and responses, DNS answers | Today three or four paths (navigation, subresources, `window.fetch`, XHR); later the `NetTransport` dispatcher (ADR 9) | Partial until ADR 9; complete with it |
| Device readings and profile updates (`env.update()`) | The lite device plan and runtime update | Now (lite) |
| Task selection, cross-thread message order, worker lifecycle, `Atomics` wake-ups | The native event loop and worker host (plans/05) | Phase L4 |
| GPU readbacks | `GpuBackend.readback` (ADR 8) | Phase L3 |

Recording requires `clock: 'virtual'` in lite. With a real clock, the log can serve inputs and network responses but cannot promise a deterministic replay, so `record: true` with `clock: 'real'` is refused with `EB_CONFIG_INVALID` naming the fix (open question 3).

### 4. Replay and divergence detection
- **Exact replay** (same engine, realm host, browser surface version and component versions as the header): every recorded source is served from the log, the scheduler follows the logged decisions, and at each checkpoint the live hashes are compared with the logged ones. The first mismatch throws `EB_REPLAY_DIVERGED` with `{ seq, kind, realm, checkpoint, which hash }` and, for a DOM mismatch, a serialised DOM diff (the plans/08 DOM-snapshot normalisation, ADR 5). A request, input or read that the log does not have at that point is also a divergence, reported at the first unmatched record.
- **Version mismatch.** If the header's versions differ from the running ones, exact replay refuses to start (`EB_REPLAY_DIVERGED` with reason `version-mismatch`) unless `--input-only` is given.
- **Input replay** (`--input-only`, and every replay in full mode): inputs, network responses and the seed are served; nothing else is controlled. Checkpoint hashes are compared and reported as differences, not errors. This is what plans/08's "replay in both engines" means: a lite log driving full mode, or the reverse, shows where the engines differ, and the divergence report is the parity finding.
- **Hash definitions.** `domHash`: SHA-256 of the canonical DOM serialisation of every document in tree order, frames included. `storageHash`: SHA-256 over sorted storage entries (localStorage, sessionStorage, later IndexedDB and Cache API). `cookieHash`: over the jar's sorted serialisation. Exact definitions live in the format spec in `@devicelab/snapshots`.

### 5. Privacy of logs
A log holds full request and response bodies and cookies. Header values named in plans/02's redaction list are replaced by a stable placeholder plus a keyed hash, so replay still matches requests but the secret is not stored. Bodies are not redacted (that would break replay); the docs say plainly that a log of a signed-in flow contains that session's data, and logs are written only where the test asks (`record: { path }`, or `artifactsDir`). Replaying a redacted log sends the placeholder, so a server that checks the real credential will diverge; this is expected for logs replayed against live servers and does not arise in exact replay, where responses come from the log.

### 6. Snapshots
- `env.snapshot(name)` writes a checkpoint and closes the current log segment. The snapshot is `{ manifest.json, engine image reference, log prefix, storage and cookie copies }` in the snapshot store: `<cache root>/snapshots/<name>/` by default, content-addressed blobs shared with logs. `describe()` returns the plans/02 fields plus the checkpoint hashes.
- **Engine image per realm host.** `pinned-v8`: the per-surface V8 startup snapshot of ADR 7. `node-v8`: Node's code cache for the bindings bundle; there is no heap image, so restore always replays from a fresh environment. SpiderMonkey and JavaScriptCore: a pre-initialised global, as plans/05 says. In phase L1 (jsdom), no engine image exists at all; a "snapshot" is a log prefix replayed into a fresh session.
- **Restore** checks `profileHash` and the versions first, then replays under the virtual clock at CPU speed and verifies the checkpoint hashes (100% acceptance, plans/05). A mismatch throws `EB_SNAPSHOT`.
- **Branching** restores the same snapshot into `n` independent sessions. The API is plans/02's `SnapshotStore.branch(ref, n)`, reachable as `env.snapshots` on the session.
- **CLI.** `devicelab snapshot list|describe|rm` (union of the two plans, `ls` as an alias of `list`). Saving stays an API call, since a snapshot needs a running session.

### 7. Full mode
- `seed` and `record` are offered in full mode, as plans/09 says, with what CDP allows: Chromium virtual time (`Emulation.setVirtualTimePolicy`, plans/07 G3), an init script that seeds `Math.random` and `crypto.getRandomValues`, network responses captured and served through the CDP `Fetch` domain, and `Page` API input. Full-mode replay is always **input replay** (§4): the browser's scheduler, threads and GPU are not controlled. Firefox and Safari profiles get no virtual time, so their logs are input-only from the start.
- Full mode has no environment snapshots. `snapshot` stays lite-only (plans/09).

### 8. Report
- `performance.clock` records the clock mode, as plans/07 G3 says. Seeded random sources are `simulated` (plans/05; ADR 10).
- A replayed session's report carries `replay: { log, mode: 'exact' | 'input', divergences }`, so a report read later says whether it came from a replay.

## Alternatives considered
- **Serialise live heaps** (V8 heap snapshots, or CRIU-style process checkpoints) instead of replaying a log. Restore would be constant time regardless of how much work led up to the checkpoint. Rejected: V8 cannot deserialise a heap snapshot into a running isolate with host objects attached, a process checkpoint is Linux-only and captures sockets and GPU state badly, and neither works for SpiderMonkey, JavaScriptCore or jsdom. Restore time growing with replayed work is accepted (plans/05 "Technical constraints").
- **HAR as the network part of the log.** HAR is readable and tools exist, but it has no chunk timing, no ordering against other event kinds and no checkpoints. HAR stays an export (plans/09 `har`), generated from the log.
- **A JSON Lines log.** Simpler to read, but bodies and binary payloads inflate it, and the < 1 MB per minute budget would not hold. MessagePack plus zstd keeps the size; `devicelab replay --dump` prints a log as JSON Lines for reading.
- **Record without the virtual clock.** Easier to adopt, but timing-dependent pages would replay differently, and a "replay" that diverges at random would erode trust in the divergence report. Refused instead (§3).
- **Rust-only format from the start (plans/02 `crates/replay`).** No Rust code exists in the repository yet (ADR 4 spike pending), so the format would wait for the native core. Rejected for now; the format spec is language-neutral and the crate follows.

## Consequences
- **Lite needs single choke points before recording is complete.** Network recording is partial until the `NetTransport` dispatcher (ADR 9) replaces the three or four paths of phase L1. The log header's `unrecorded` list makes that visible.
- **Seeded randomness becomes a prerequisite.** `seed` must be implemented (per-realm streams from the session seed) before `record` can promise anything. Today it throws with @devicelab/instrumentation named as its package; the ADR moves it to `@devicelab/snapshots` together with `record` (open question 4).
- **Virtual-clock gaps matter.** `Intl.DateTimeFormat.prototype.format()` without a date reads V8's clock (`clock.ts` header). The log must cover it, or the lite `Intl` wrapper must route it through the clock, before exact replay can pass on pages that format "now".
- **Error codes stay as reserved today.** `EB_SNAPSHOT` and `EB_REPLAY_DIVERGED` keep their codes and exit codes; their `causes` change when the package lands.
- **Plan updates.** plans/09 (`.ebr` → `.erlog`; `record` in full mode is input-only; snapshot CLI), plans/05 (the API name `env.snapshots`; phase L1 snapshots have no engine image), plans/02 (`crates/replay` follows a TypeScript implementation).
- **Artefact size.** Logs with bodies can be large. CI keeps them only for failing runs (plans/08 "Traces"), with the blob store deduplicating repeated bodies across runs.

## Open questions
1. **Extension.** Keep `.erlog` (recommended: plans/05 is the detailed spec, and the legacy prefix matches `EB_`), adopt plans/09's `.ebr`, or rename to a devicelab-named extension in both plans?
2. **Engine of the first implementation.** Build record-and-replay on phase L1 (jsdom), accepting partial network coverage and no engine image, or wait for phase L4 as plans/05 schedules it? Recommended: the format, writer, reader and checker plus clock, input, seed and network recording on L1 now, because CI repro (plans/08) benefits at once; snapshots wait until an engine image exists.
3. **`record` with a real clock.** Refuse it (recommended), or allow it and mark the log `input-only` in its header?
4. **Home of `seed`.** Move `seed` to `@devicelab/snapshots` with `record` (recommended), or keep it in @devicelab/instrumentation as `launch.ts` names it today?
5. **Full-mode recording.** Offer input-only `record` in full mode as plans/09 says (recommended), or keep `record` lite-only as plans/05 describes it?
6. **Redaction.** Redact plans/02's four headers with a keyed hash (recommended), or add an opt-in to keep them for private logs replayed against live servers?
7. **Snapshot store location.** `<cache root>/snapshots/` shared with the evidence store's cache root (recommended), or per project under `artifactsDir`?
8. **Checkpoint interval.** Every 500 events (recommended starting point, to be tuned against the < 10% overhead budget), or time-based?
