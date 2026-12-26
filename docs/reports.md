# Reports

> devicelab is not ready for use yet. The report format can still change, and no score is publishable yet. This page follows the code on `main`; the design is in [ADR 0010](adr/0010-applied-report-statuses-mechanisms-evidence.md) (the applied report and evidence), [ADR 0005](adr/0005-accuracy-score-definition.md) (accuracy) and [ADR 0006](adr/0006-parity-score-and-parity-bar.md) (parity).

devicelab writes two kinds of report:

- the **applied report** of one session: what the session did with each profile value, and how sure it is;
- the **generated reports** in [`reports/`](../reports/README.md): parity, accuracy, the capability matrix and web-platform-tests agreement, across profiles and engines.

`devicelab` below stands for `node packages/cli/dist/bin.js` in a built checkout.

## The applied report

Every launch writes one, in both engines and in a dry run.

```ts
const env = await launch('example-win11-edge-rtx5070ti-1440p', { engine: 'lite' });
await env.newPage();
const report = env.report();
report.summary();                         // counts per status, per mechanism and per fidelity, and the total
report.entry('cpu.hardwareConcurrency');  // one entry
report.area('gpu');                       // every entry at or under a path
report.toJSON();                          // the versioned JSON document
report.toHTML();                          // a self-contained HTML page
report.diff(otherReport);                 // entries added, removed, and whose status changed
await env.close();
```

From the command line, `devicelab launch <profile> --dry-run` prints the planned report and `devicelab launch <profile> --engine lite` a lite session's report; add `--json` for the whole document (`{ plan, report }`).

### The document

| Key | Contents |
|---|---|
| `schemaVersion`, `kind`, `phase` | `"1"`, `devicelab-applied-report`, and `planned` (dry run) or `session` |
| `session` | Session id, start and end time, host OS and architecture |
| `profile` | Id, hash, the parts used (with versions), the layers, and the rule findings |
| `engine` | `full` or `lite`, how it was selected (`selectedBy`, `reason`), the browser, the GPU tier; for lite, the realm, DOM, GPU tier and transport |
| `config` | The resolved configuration and the layer each value came from |
| `entries` | One entry per profile field or feature area (below) |
| `evidence` | The evidence records the session wrote; entries cite them by id |
| `summary` | Count per status |
| `automation` | Protocol, transport and launch switches (lite: `none`, `in-process`) |
| `performance`, `performanceApplied` | The resource-shaping plan, and what `perf: { apply: true }` applied (full mode) |
| `captures` | GPU captures of the session (see [Session capture](#session-capture)) |
| `storedEvidence` | What the evidence store did, when it is on |
| `surface` | Lite: feature gating of the probed window |
| `notes`, `warnings` | Free text |

### Entries

Each entry answers four questions with four separate fields:

| Field | Question | Values |
|---|---|---|
| `status` | Does the session deliver the profile's value? | `exact`, `close`, `reported`, `approximate`, `simulated`, `unsupported` |
| `basis` | Where did the profile's value come from? | `measured`, `public`, `inferred`, `authored`, `none` |
| `fidelity` | How close is the session to the real device? Derived, never written by hand | `exact`, `close`, `approximate`, `predicted`, `none` |
| `dataStatus` | What is still unverified in the data behind it? Optional | `unverified`, `needs-probe`, `needs-device`, `blocked-licence`, `documented`, `unsupported`, `not-applied`, `not-in-data` |

Other fields: `requested` (the profile value), `applied` and `observed` (what was set and what the page read back), `expected` (the status the plan expected), `mechanism` and `mechanismDetail`, `verifiedBy` and `evidence`, `sources` (research citations; never evidence), `reason`, `deviation`, `measurements`, `realms` (where it was read back: `window`, `same-origin-iframe`, ...), `note`, `delegatedTo`, `source` (the layer that supplied the value, such as `part gpu/nvidia-rtx-5070-ti v1`) and `simulatedBy`.

### Statuses

Highest first. When several plan entries cover one field, the lowest status wins.

| Status | Meaning | Required with it |
|---|---|---|
| `exact` | The page observes the profile's value, delivered by a mechanism that backs it, in every realm the entry lists | At least one current evidence id whose observation equals `requested` |
| `close` | Within a measured bound of the target on a named corpus | `measurements` and current evidence |
| `reported` | The page reads the profile's value, but nothing delivers or enforces it (for example a script overlay, or GPU identity on a stock browser) | `mechanismDetail`. A read-back can confirm it; it never makes it `exact` |
| `approximate` | Present but different from the profile, or not verified | `reason` |
| `simulated` | An opt-in test double stands in for the feature (today: fake media devices, `full.mediaDevices: fake`) | `simulatedBy` |
| `unsupported` | Nothing applies; the feature behaves as in a build without it | `reason`, and `mechanism: none` |

`expected` is the plan's view; `status` is set after the run. A planned `exact` stays `approximate` with reason `no-evidence` until a read-back, a capture or the evidence store verifies it. In a dry run nothing is read back, so nothing is `exact`:

```text
entries: 0 exact · 109 reported · 66 approximate · 2 unsupported (planned: nothing is exact until a session reads it back)
  51 entries expected exact, awaiting read-back
```

**Not produced yet:** `close` (and `measurements`). No producer writes them, so no entry is `close` today.

### Basis and fidelity

`basis` is the provenance label of the profile value ([profiles.md](profiles.md#provenance-labels-and-confidence)): `authored` means written by hand or by a default, `none` means the entry has no requested value (feature areas). `fidelity` is computed from `status` and `basis` by `fidelityOf()` in `@devicelab/schema`:

| `basis` | `status` | `fidelity` |
|---|---|---|
| `inferred` | anything except `simulated`, `unsupported` | `predicted` |
| `measured`, `public`, `authored`, `none` | `exact` | `exact` |
| same | `close` | `close` |
| same | `reported`, `approximate` | `approximate` |
| any | `simulated`, `unsupported` | `none` |

So an inferred GPU value delivered and read back exactly is `status: exact` (the session matched the profile) and `fidelity: predicted` (the profile is only a prediction of the card). A test can assert the first; a reader sees the second.

### Reason codes

`reason` is `{ code, detail? }`. The codes:

| Code | Meaning |
|---|---|
| `host-limited` | Clamped to what the machine running the session can do |
| `readback-mismatch` | The value read back from the page differs from the profile |
| `version-mismatch` | The running browser is not the planned version |
| `no-evidence` | Expected `exact`, but nothing verified it in this session or the evidence store |
| `stale-evidence` | The only evidence was made with another profile hash, engine configuration or component version |
| `data-version-mismatch` | The mechanism data was extracted for another browser version |
| `not-applied` | The mechanism exists but did not take effect (for example a policy with no session-scoped writer) |
| `delegate-missing` | The package that must act is not part of the session |
| `no-mechanism` | No mechanism exists for this field at this version or in this engine |
| `mechanism-limited` | The mechanism cannot express the value; the nearest supported value applies (a snapped zoom step, a clamped device memory) |
| `unknown-input` | The plan depends on an input nobody supplied (host GPU count, host capabilities) |
| `host-workaround` | A reviewed stability workaround of the host GPU is kept on a cross-vendor profile |
| `browser-modified` | The browser itself changes the value pages see (for example Brave's per-site randomisation), so it can't be `exact` |

### Mechanisms and verifiers

`mechanism` says how a value is delivered: `real-component` (the browser does it itself), `native-hook` (switches, policies, preferences, protocol commands, or a hook of devicelab's Chromium build), `data`, `implementation` (lite's own code), `script-override`, `host` (OS or process level) and `none` (only with `unsupported`). `mechanismDetail` names it, as `<kind>:<reference>`: `switch:--lang`, `cdp:Emulation.setTimezoneOverride`, `lite:navigator.hardwareConcurrency`.

`verifiedBy` lists the kinds of evidence: `probe`, `wpt`, `parity`, `netlab`, `real-device`, `contract`. Sessions produce `probe` evidence today.

### Lite mode in the report

Lite mode is in phase L1 (on jsdom). Its report has the same shape, plus feature-area entries (`area.css`, `area.layout`, `area.paint`, `area.canvas2d`, ...) that are `unsupported` with reason `no-mechanism` until phases L2 and L3. Media-query values are `reported`: `matchMedia()` answers from the profile, but style sheet `@media` rules are not evaluated in L1.

### Runtime updates

Each `env.update(patch)` adds a record to the report's `runtimeUpdates` list (`report.runtimeUpdates()`). A record holds:
- the sequence number, time and source layer (`runtime:<n>`);
- the patch, and the changed fields with their old and new values;
- the entries rebuilt and the mechanisms and targets used;
- the new evidence ids (full mode) and any warnings.

Entries for changed fields name the runtime layer as their source.

## Evidence

An **evidence record** is one verification observation:

| Field | Meaning |
|---|---|
| `id` | `ev_session_<n>` (a session's read-back), `ev_capture_<n>` (a GPU capture), `ev_perf_<limit>` (a resource limit read back), or `ev_<sha256>` once stored |
| `kind` | One of the `verifiedBy` values |
| `subject` | The report field it is about |
| `profile`, `profileHash` | The profile it was made with |
| `engineConfig`, `components` | Browser name, version and build, or the lite realm, GPU backend and transport; component versions |
| `realms` | Where it was observed |
| `expected`, `observed`, `match` | What the profile asked for, what the page showed, and whether they agree |
| `at` | When |

A report is self-contained: it holds every record its entries cite.

**Current** evidence has the same profile hash, engine configuration and component versions as the session. Anything else is **stale**: an entry whose only evidence is stale is `approximate` / `stale-evidence` until a new run renews it.

### The evidence store

Off by default. Turn it on with any of:

| Layer | Setting |
|---|---|
| Configuration file | `evidence: { store: true \| '<dir>', reuse: true }` |
| Environment | `DEVICELAB_EVIDENCE_STORE`, `DEVICELAB_EVIDENCE_REUSE` |
| Command line | `devicelab launch <profile> --evidence-store <dir>` |
| `launch()` option | `evidence: { store: true }` |

`store: true` uses `<cache root>/evidence`, where the cache root is `DEVICELAB_CACHE` or `~/.cache/devicelab`. With a store, every session report:

1. reuses current stored evidence for planned-`exact` entries the session could not verify (they become `exact`), and marks entries whose only stored evidence is stale `stale-evidence` or disagrees `readback-mismatch` (skipped with `reuse: false`);
2. stores the session's read-back and capture records under content ids (`ev_<sha256>`) and cites those ids. `ev_perf_*` records are not stored;
3. gets a `storedEvidence` section: the store, the key, and which entries were `reused`, `stale` or `mismatched`.

A store error does not fail the session; the report gets a warning.

```bash
devicelab launch example-win11-edge-rtx5070ti-1440p --engine lite --evidence-store <dir>
devicelab evidence list --evidence-store <dir> --profile example-win11-edge-rtx5070ti-1440p
devicelab evidence show ev_<64 hex digits> --evidence-store <dir>
```

**Not implemented yet:** signed evidence records, `devicelab evidence verify`, and reuse across hosts. The generated reports in `reports/` do not consult the store.

## Session capture

A full-mode session can run the GPU capture kit (`research/gpu-dataset/capture-kit`) in one of its own pages and compare the result with the profile:

```ts
const env = await launch('example-win11-edge-rtx5070ti-1440p', { executablePath: '<path to msedge.exe>' });
const result = await env.capture({ out: 'capture.json', mode: 'quick' });
```

```bash
devicelab launch example-win11-edge-rtx5070ti-1440p --executable-path "<path to msedge.exe>" --capture capture.json
```

- The kit page is served on 127.0.0.1 and loaded in a page of the session, so the profile is applied when it runs. `mode` is `quick` (default) or `perf`; `scenes` (`--capture-scenes all|<id>,...`) also renders the DOM reference scenes.
- The capture is written in the dataset's capture format and redacted: no machine or user names, serials, or session paths.
- It is compared with the profile's GPU values, the comparison `devicelab compare` runs. The result goes into the report's `captures` section, with one `ev_capture_<n>` record per report entry it covers.
- An entry becomes `exact` only when it was planned `exact`, nothing else verified it, and every profile field of the entry was compared and matched. A mismatch lowers it to `approximate` (`readback-mismatch`, or `host-limited` when every difference is a confirmed host limit). `reported` and `unsupported` entries keep their status and only cite the evidence.
- The CLI exits 1 when the comparison fails. Lite mode has no capture.

## Generated reports

Each folder in `reports/` has a `README.md` summary and JSON files. All of them are indicators: **no score is publishable yet**, because most areas have no input. Each summary says what is measured, on what, and what is not.

| Report | Compares | Measures today | Does not measure |
|---|---|---|---|
| [Parity](../reports/parity/README.md) | Lite mode against full mode on the same profile (ADR 6) | Profile values both engines read back in the window realm; report parity (same subjects, same `requested` values); full-mode stability (unstable checks are excluded) | Platform surface, CSS and layout, rendering, events and timing, networking and storage, media and devices; other realms. P(p) stays null and no parity-bar condition can be evaluated |
| [Accuracy](../reports/accuracy/README.md) | Profiles and devicelab sessions against real hardware (ADR 5) | GPU dataset captures of one card (RTX 5070 Ti) on one host: APIs, graphics and, where gated, performance. Two evaluations: the profile's own browser on the card, and devicelab's Chromium build presenting the card | Layout, text, network and consistency. Inferred values are left out. It does not show that one card can be made to look like another. A(p, e) stays null |
| [Capability matrix](../reports/capability-matrix/README.md) | Per profile and engine, the status of every report field | Full mode planned (dry runs: expected statuses, not verified), lite sessions, and full-mode sessions on the installed Edge for the Edge profiles; reason codes per area | Evidence store results; full-mode sessions for non-Edge profiles |
| [web-platform-tests](../reports/wpt/README.md) | Lite mode against full mode on real Edge, per subtest | Agreement on `dom/` (top level and `dom/nodes/`) and `webidl/` at a pinned WPT revision | Most of WPT (`html/syntax/`, CSS and the rest); tests that need `wpt serve` features; retries and flake baselines. It does not judge which engine is right, only whether they agree |

### The scores

- **Accuracy** A(p, e) = 100 · Σ w_k · S_k over seven areas (layout 0.20, APIs 0.20, graphics 0.15, text 0.15, network 0.10, performance 0.10, consistency 0.10). S_k is the weighted pass rate of the area's checks.
- **Parity** P(p) = 100 · Σ v_a · Q_a over eight areas (platform surface 0.15, profile values 0.15, CSS and layout 0.20, rendering 0.15, events and timing 0.10, networking and storage 0.10, media and devices 0.05, developer experience 0.10).
- A score is computed only when every area has checks, and published only when every area's coverage (checks run / checks defined) is at least 0.9. Until then the reports show a **partial** score over the measured areas, which is never the published score.
- The **parity bar** is separate from the score: seven hard conditions (probe values 100%, WPT agreement ≥ 99%, geometry within 1 CSS px on ≥ 99.5% of elements, screenshots ≥ 98%, identical event logs, identical network-lab outcomes, no open high-severity parity bug). With `engine: 'auto'`, `launch()` would pick lite mode for a profile that meets it. No profile does, so `auto` is always full mode today.

### Regenerating

```bash
devicelab report accuracy                                      # reads research/gpu-dataset
devicelab report matrix                                        # dry runs and lite sessions for every composed profile
devicelab report matrix --executable-path "<path to msedge.exe>" --browser edge   # adds full-mode sessions
devicelab report parity --browser edge --executable-path "<path to msedge.exe>"
devicelab report wpt --executable-path "<path to msedge.exe>"  # needs the sparse WPT checkout in .cache/sources/wpt
```

Each command rewrites its folder under `reports/`. Pass profile ids to limit the run and `--out <dir>` to write somewhere else (for example `devicelab report accuracy example-win11-edge-rtx5070ti-1440p --out <dir>` writes `<dir>/accuracy/`). Real-browser runs use a fresh temporary user-data-dir per launch and remove it afterwards; no machine names, user names or paths are written. The parity run on the test suite's fake browser is regenerated through the tests: see [`reports/README.md`](../reports/README.md).
