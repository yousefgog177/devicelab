# ADR 0010: The applied report: statuses, mechanisms and verification evidence

- Status: accepted (owner, 2026-12-25; drafted the same day). Open questions inside take their recommended options
- Implemented: 2026-12-25 in @devicelab/schema (`report.ts`: statuses, basis, `fidelityOf()`, reason codes, mechanisms, `ReportEntry`, `AppliedReport`, applied-report.schema.json), @devicelab/graphics, @devicelab/full, @devicelab/profiles (`basisAt`), devicelab and the CLI. Three reason codes were added to §3: `mechanism-limited`, `unknown-input`, `host-workaround` (owner decision 7); `browser-modified` followed on 2026-12-26 (Brave in full mode). The evidence store followed on 2026-12-26 in @devicelab/evidence: content-addressed records (`ev_<sha256>`) under `<cache root>/evidence` (`DEVICELAB_CACHE`, else `~/.cache/devicelab`), queried by subject and profile hash; `isCurrent()` for the §4 rule; `applyStoredEvidence()`, which makes unverified planned-`exact` entries `exact` from current stored evidence and marks entries whose only evidence is stale `approximate` / `stale-evidence`; `persistSessionEvidence()`, which stores a report's `ev_session_<n>` records. `EvidenceRecord` gained an optional `profile` id, and its JSON Schema is exported (evidence-record.schema.json). On 2026-12-26 `launch()` calls the store for both engines when the opt-in configuration key `evidence` is set (`evidence: { store: true | <dir>, reuse }`, `DEVICELAB_EVIDENCE_STORE`, `devicelab launch --evidence-store <dir>`; off by default): every session report reuses current stored evidence for entries the session could not verify and marks entries whose only stored evidence is stale `stale-evidence`, then stores the session's read-back and GPU capture records and cites the stored ids; the report's `storedEvidence` lists the entries that used stored evidence. `devicelab evidence show <id>` and `devicelab evidence list [--profile <id>]` read the store. Not yet done: signed records (plans/08 `attestation`), `devicelab evidence verify`, and `close` and `measurements` producers. `simulated` is produced since 2026-12-26 (full mode fake media devices)
- Records: what the statuses mean, what counts as evidence, and how evidence is stored and reused (plans/02-architecture.md "ADRs", row 10).

## Context

Five vocabularies describe support level or data quality today, and they overlap.

| Where | Terms | Defined in |
|---|---|---|
| Plans: report `status` | `exact`, `approximated`, `simulated`, `unsupported` | plans/02-architecture.md "The applied report" and its schema sketch; plans/09-developer-experience-and-release.md (the field table: `simulated` is "an opt-in test double"); plans/08-validation.md "Result store and the evidence model" (stale evidence → `approximated`) |
| Code: `FieldStatus` | `exact`, `reported`, `approximate`, `unsupported` | `packages/full/src/types.ts` (`FieldStatus`, `PlanEntry`); `packages/full/src/report.ts` (its header defers the final enum to this ADR); `packages/full/src/plan/*.ts` (44 `status:` sites); `packages/full/src/session/lifecycle.ts`. The same union is declared in `packages/graphics/src/types.ts`, but that package was being written during this draft and was not otherwise read |
| GPU fidelity | `exact`, `close`, `approximate`, `predicted` | research/gpu-identity-options.md §19 (reporting rule), §20 (H2: predicted values "never reported as backed"), §21.2–§21.3 |
| GPU dataset provenance | `measured`, `public`, `inferred` (plus confidence band and score) | research/gpu-dataset/phase0-plan.md §3.1 and §3.3; `packages/schema/src/common.ts` (`ProvenanceLabel`, `Confidence`) |
| Data verification state | `unverified`, `needs-probe`, `needs-device`, `blocked-licence` (dataset); `documented`, `needs-probe`, `needs-device`, `unverified`, `unsupported`, `not-applied`, `not-in-data` (mechanism data) | `packages/schema/src/common.ts` (`VerificationStatus`); `packages/full/src/types.ts` (`DataStatus`) |

**Other mismatches:**
- **When `exact` is awarded.** plans/02 says `exact` needs at least one evidence link from the session or from the evidence store (same profile hash, engine and component versions). In `@devicelab/full`, plan entries are written with `status: 'exact'` before launch. After the run, `lifecycle.ts` only **lowers** statuses (read-back mismatch, version mismatch, policy not applied, missing delegate). An entry that nothing read back stays `exact` with no evidence.
- **Mechanisms.** plans/02 has `real-component`, `native-hook`, `data`, `implementation`, `script-override` and `host`. `@devicelab/full` `ReportMechanism` has `native-hook`, `script-override`, `host` and `none`.
- **`verifiedBy`.** plans/02 has `probe`, `wpt`, `parity`, `netlab` and `real-device`. plans/09 adds `contract` and `automation`. `@devicelab/full` emits only `probe`.
- **`evidence`.** In plans/02 it is an array of URIs. In plans/08 and plans/09 it is an array of evidence-record ids (`ev_…`). In `@devicelab/full`, `PlanEntry.evidence` holds research file paths, which are citations for the mechanism, not verification, and it is not copied into the report.
- **Report shape.** plans/04-full-engine.md examples read `env.report().fields[…]` with `via`. plans/02 uses `entries` and `mechanismDetail`, as `report.ts` does.

The GPU terms describe how close a value is to the **real card**. The report statuses describe how faithfully the **session delivers the profile**. These are different comparisons, and one enum cannot carry both without losing information. For example, a value inferred for an uncaptured card can be delivered natively and verified by read-back: the session matches the profile exactly, but the profile is only a prediction of the card.

## Decision

### 1. Four fields per entry, each answering one question

| Field | Question | Values |
|---|---|---|
| `status` | Does the session deliver the profile's value or behaviour? | `exact`, `close`, `reported`, `approximate`, `simulated`, `unsupported` |
| `basis` | Where did the profile's value come from? | `measured`, `public`, `inferred`, `authored`, `none` |
| `fidelity` (derived, never written by hand) | How close is the session to the real target device? | `exact`, `close`, `approximate`, `predicted`, `none` |
| `dataStatus` (optional) | What is still unverified in the research or data behind it? | The existing dataset and mechanism-data terms, unchanged |

### 2. `status` definitions (rank order, highest first)

| Status | Meaning | Required with it |
|---|---|---|
| `exact` | The page observes the profile's value or behaviour, delivered by a mechanism that backs it (PLAN.md principle 4), in every realm the entry lists | At least one current evidence id (§4) whose observation equals `requested` |
| `close` | The behaviour is within a measured bound of the target on a named corpus: pixels, numerics, timing | `measurements` with the corpus id, the metric and the bound, plus current evidence. The thresholds belong to ADR 5 and ADR 6 |
| `reported` | The page reads the profile's value, but what executes does not deliver or enforce it: a script overlay on a path that is not wrapped, precision formats, identity on a stock browser | `mechanismDetail`. A probe can confirm the value is reported. Nothing can make a `reported` entry `exact` |
| `approximate` | Present, but different from the profile, or not yet verified | `reason` (§3) and, where it is known, `deviation` |
| `simulated` | An opt-in test double stands in for the feature (plans/09) | The launch option that turned it on |
| `unsupported` | Nothing applies. The feature behaves as in a build of the target browser without it (plans/02 "Error model") | `reason`, and `mechanism: none` |

- **Spelling.** `approximate`, not `approximated`, to match `exact` and the code.
- **Plan time.** Plan entries carry `expected` (the same enum) instead of `status`. The report's `status` is set only after the run. `expected` stays in the report, so "expected `exact`, not verified" stays visible.
- **Several entries for one field.** When several plan entries cover one field, the lowest-ranked status wins, as `entriesFromPlan()` does today. The rank order is the table order.

### 3. Reason codes for `approximate` and `unsupported`
`reason` is a stable code plus optional free text. The codes:

| Code | Meaning |
|---|---|
| `host-limited` | Clamped to the executing device's ceiling (ADR 8) |
| `readback-mismatch` | Read-back differs from the profile |
| `version-mismatch` | The running browser is not the planned version |
| `no-evidence` | Planned `exact`, but nothing verified it in this session or the store |
| `stale-evidence` | Evidence exists for a different profile hash, engine configuration or component version (plans/08) |
| `data-version-mismatch` | The mechanism data was extracted for another browser version (`mechanismDataMatchesVersion: false`) |
| `not-applied` | The mechanism exists but did not take effect, for example a policy with no session-scoped writer |
| `delegate-missing` | The package that must act is not part of the session |
| `no-mechanism` | No mechanism exists at this version (for example D-007) |
| `browser-modified` | The browser itself changes the value pages see, per session or per site (for example Brave's fingerprinting protection), so it can't be `exact` even when a read-back happens to match. Added 2026-12-26 |

### 4. Evidence: what counts, where it lives, when it is reused
- **What counts.** An evidence record as defined in plans/08 "The evidence record": `kind`, `subject`, `profileHash`, `engineConfig`, the component versions, `realms`, `expected` and `observed`. The kinds are the `verifiedBy` values: `probe`, `wpt`, `parity`, `netlab`, `real-device` and `contract`. Whether plans/09's `automation` kind is kept is left to the ADR that owns that area.
- **Not evidence.** Research citations. They move to a separate `sources` field (file paths or URLs), which explains the mechanism and never awards a status.
- **`evidence`** is an array of evidence-record ids, not URIs. `devicelab evidence show <id>` resolves them.
- **Current evidence** has the same profile hash, engine configuration (browser name, version and executable hash, or the lite realm, GPU backend and transport) and component versions as the session.
  - It may come from the session itself, or from the evidence store (plans/08 "Result store").
  - Evidence that differs in any of these is stale: the entry becomes `approximate` with `stale-evidence` until a new run renews it.
- **Before the evidence store exists,** the session writes its own records into a `evidence` array of the report (ids `ev_session_<n>`). The report is then self-contained.

### 5. `basis` and the derived `fidelity`
- **`basis`** comes from the profile's provenance chain (ADR 2). It is the label of the labelled entry that applies to the value (`provenanceAt()` in `@devicelab/profiles`).
  - `authored` means the value was written by hand without a labelled record.
  - `none` means the entry has no requested value, as for feature-area entries.
- **`fidelity`** is computed by `@devicelab/schema`, never stored by hand:

| `basis` | `status` | `fidelity` |
|---|---|---|
| `inferred` (no validated transfer recorded) | any except `unsupported` | `predicted` |
| `measured`, `public`, `authored`, or `inferred` with a validated transfer | `exact` | `exact` |
| same | `close` | `close` |
| same | `reported`, `approximate` | `approximate` |
| any | `simulated`, `unsupported` | `none` |

- **What this means for inferred values.** research/gpu-dataset/phase0-plan.md §3.3 requires that inferred values are "never reported as backed". It is met through `fidelity: predicted`, which the HTML report, the CLI table and the dashboard show next to the status, rather than by forbidding `status: exact`. A test can still assert that the session applied the profile exactly, and a reader still sees that the profile is a prediction.

### 6. Mechanisms
- The enum is `real-component`, `native-hook`, `data`, `implementation`, `script-override`, `host` and `none`. `none` is allowed only with `unsupported`.
- `mechanismDetail` keeps the `<kind>:<reference>` form `@devicelab/full` already uses (`switch:--lang`, `policy:QuicAllowed`, `cdp:Emulation.setTimezoneOverride`). A hook of the devicelab Chromium build is `native-hook` with `devicelab-chromium:<hook>` (ADR 15).
- **Mapping from `@devicelab/full` `MechanismKind`:**
  - `switch`, `policy`, `preference`, `local-state`, `cdp` → `native-hook`;
  - `acquisition`, `browser-default` → `real-component`. The stock browser does it itself. This changes the plans/04 §2.3 example, which shows `native-hook`;
  - `script-override` → `script-override`;
  - `host`, `os-user`, `resource-control`, `grid` → `host`;
  - `none` → `none`.

### 7. Mapping table

| Existing term | Where | Becomes |
|---|---|---|
| `exact` | plans/02, 08, 09 | `status: exact` (unchanged meaning) |
| `approximated` | plans/02, 08, 09, 13 | `status: approximate` |
| `simulated` | plans/02, 09 | `status: simulated` |
| `unsupported` | everywhere | `status: unsupported` |
| `exact` (plan time) | `@devicelab/full`, `@devicelab/graphics` | `expected: exact`. Becomes `status: exact` only with evidence, else `approximate` / `no-evidence` |
| `reported` | `@devicelab/full`, `@devicelab/graphics` | `status: reported` (unchanged meaning) |
| `approximate` | `@devicelab/full`, `@devicelab/graphics`, GPU research | `status: approximate`. GPU fidelity `approximate` = derived `fidelity: approximate` |
| `close` | GPU research §19, §21 | `status: close` with `measurements`. Derived `fidelity: close` |
| `exact` (fidelity) | GPU research §19, §21 | Derived `fidelity: exact` (status `exact` and basis not unvalidated-inferred) |
| `predicted` | GPU research §20, §21.3; phase0-plan §3.3 | Derived `fidelity: predicted` (basis `inferred`) |
| `measured`, `public`, `inferred` | GPU dataset, `@devicelab/schema` | `basis` (same words) |
| `unverified`, `needs-probe`, `needs-device`, `blocked-licence` | dataset `status` | `dataStatus` (not a report status) |
| `documented`, `needs-probe`, `not-in-data`, … | `@devicelab/full` `DataStatus` | `dataStatus` (not a report status) |
| `identity`, `native`, `hardware` | GPU tiers | `engine.gpu.tier` (not a status) |
| `"limits": "exact"` shorthand | plans/06 Part M | Full entries with `status`, `mechanism`, `verifiedBy` and `evidence` |
| `report().fields[…]`, `via` | plans/04 examples | `report().entry(…)`, `mechanismDetail` |

## Alternatives considered
- **One merged enum** (`exact`, `close`, `reported`, `approximate`, `predicted`, `simulated`, `unsupported`). It forces a choice between "the session matches the profile" and "the profile is a prediction" for an inferred value that is delivered natively. Rejected: tests need the first, readers need the second.
- **Keep `exact` at plan time and add `verified: boolean`.** Smaller code change, but it contradicts plans/02 and plans/08 ("exact only when current evidence verifies it"), and consumers who read only `status` would over-trust unprobed entries.
- **A separate `unverified` status** instead of `approximate` / `no-evidence`. It is a clearer word, but it adds a status that says nothing about the value. `expected: exact` together with the `no-evidence` reason carries the same information.
- **Keep `approximated`.** It costs a rename in all code and every report consumer, for no gain in meaning. The code and the GPU research already use `approximate`.
- **Drop `reported` and use `mechanism: script-override` instead.** It would not cover reported-only values delivered natively (precision formats in the devicelab build; chromium-patches/PLAN.md §2.2). Status and mechanism stay separate.

## Consequences
- **Reports get stricter.** Full-mode reports will show far fewer `exact` entries until the probe covers more fields, because unprobed planned-exact entries become `approximate` / `no-evidence`. Coverage becomes visible rather than assumed.
- **Shared schema.** The applied report schema moves into `@devicelab/schema` (`AppliedReport`, with JSON Schema export, as ADR 1 does for profiles). `@devicelab/full` and `@devicelab/graphics` stop declaring their own status unions.
- **Report schema version.** The applied report `schemaVersion` stays `"1"`: no report has shipped. After the first release, this kind of change would need a major version (plans/02 "Versioning").

**Code that must change:**
1. `packages/schema/src/`: add `report.ts`, exported from `index.ts`, with:
   - `ReportStatus` (six values), `ReportMechanism` (seven values), `VerifiedBy`, `Basis`, `Fidelity` and `ReasonCode`;
   - the `ReportEntry` (`requested`, `applied`, `observed`, `expected`, `status`, `mechanism`, `mechanismDetail`, `verifiedBy`, `evidence`, `sources`, `basis`, `measurements`, `deviation`, `reason`, `realms`, `dataStatus`) and `AppliedReport` schemas;
   - `fidelityOf()` and `STATUS_RANK`;
   - a JSON Schema export.
2. `packages/full/src/types.ts`:
   - replace `FieldStatus` with `ReportStatus` from `@devicelab/schema`;
   - rename `PlanEntry.status` to `expected` and `PlanEntry.evidence` to `sources`;
   - turn `reason` into `{ code: ReasonCode; detail?: string }`.
3. `packages/full/src/plan/*.ts`:
   - `status:` → `expected:` (44 literal sites: 31 in `chromium.ts`, 11 in `gpu-fallback.ts`, 2 in `index.ts`, plus any computed ones);
   - free-text reasons → codes (`host-limited` in `gpu-fallback.ts`, `no-mechanism` for D-007 fields, `data-version-mismatch` from `resolveBrowser`).
4. `packages/full/src/report.ts`:
   - use the schema types;
   - `reportMechanism()` maps `acquisition` and `browser-default` to `real-component`;
   - `toReportEntry()` copies `expected` and `sources`, and starts `status` as `approximate` / `no-evidence` for anything expected `exact` or `close`;
   - `entriesFromPlan()` and `summarise()` use `STATUS_RANK` and the six-value keys.
5. `packages/full/src/session/lifecycle.ts`:
   - write a session evidence record for every probe check;
   - set `status: exact` only for a matching check on an entry expected `exact` (`reported` stays `reported`);
   - attach the evidence ids;
   - replace the four free-text demotions with `version-mismatch`, `readback-mismatch`, `not-applied` and `delegate-missing`;
   - fill `basis` from the resolved profile's provenance.
6. `packages/full/src/session/probe.ts`: return realm-qualified observations, so evidence can list `realms`.
7. `packages/graphics/src/types.ts` and `mechanisms.ts` (in progress at the time): import `ReportStatus` instead of declaring `FieldStatus`. Planner output uses `expected`.
8. `packages/profiles/src/provenance.ts`: add `basisAt(resolved, path)`. It returns the label of the applying labelled entry, else `authored`.
9. Tests: `packages/full/test/plan.test.ts`, `session.test.ts` and `smoke.test.ts`, and the graphics tests, for the renamed field and the stricter `exact`.

**Documents the owner may want to align (not edited here):**
- plans/02 schema sketch: the status enum, `evidence` as ids, the new fields, and `EB_INTEGRITY` / `EB_NETWORK` in the error model (ADR 3);
- plans/08 line 165 (`approximated`);
- plans/09 lines 27 and 453;
- plans/13 line 585;
- plans/04 report examples (`fields`, `via`, `native-hook` for `browser.version`);
- plans/06 Part M;
- research/gpu-identity-options.md §21 and research/gpu-dataset/phase0-plan.md §3.3: wording only. Their rules hold through `fidelity`.

## Open questions
1. **Two axes or one.** Accept `status` plus a derived `fidelity`, or prefer one merged enum with `predicted` as a status?
2. **Unprobed `exact`.** Is `approximate` / `no-evidence` acceptable for planned-exact entries that nothing read back? The alternative is a separate `unverified` status.
3. **Validated transfers.** What qualifies an inferred value for `fidelity: exact` or `close`? The research's "validated transfer" needs a dataset field (for example `transfer: { rule, holdOut, validatedAt }`), because labels never change in place.
4. **`close` outside graphics.** Should `close` be used for layout geometry and timing too, with ADR 5 and ADR 6 thresholds, or kept for GPU layers only?
5. **`reported` and evidence.** A probe that reads a `reported` value back: record it as evidence, which shows the overlay works, while the status stays `reported`? Proposed yes.
6. **The `automation` verifier kind** in plans/09. Kept, renamed or dropped? Deferred to the ADR that owns that area.
7. **Reuse across hosts.** Should store evidence be reused across host GPUs of the same model and driver, or must `engineConfig` include the host GPU too, for GPU entries in particular?
