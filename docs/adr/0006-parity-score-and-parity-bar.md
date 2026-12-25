# ADR 0006: Parity score and parity bar definition

- Status: accepted (owner, 2026-12-25; drafted the same day). Open questions inside take their recommended options
- Records: how the eight parity areas are scored, and the parity-bar numbers (plans/02-architecture.md "ADRs", row 6; PLAN.md open decision "The exact numbers in the parity bar").
- Scope: the parity score P(p), which compares lite mode with full mode on the same profile; the parity bar, which decides when full mode becomes optional for a profile; and the inputs each needs. The checks in plans/08 "Automation and instrumentation validation" are not parity areas or bar conditions, and they are outside this ADR. That covers the automation-indicator checks and the detection-compatibility harness, which are neither designed nor evaluated here.
- Implementation: `packages/validate/src/scores.ts`: `PARITY_WEIGHTS`, `PARITY_AREA_CHECKS`, `parityScore`, `parityBar` and `ParityBarInputs`. The weights are tagged `PARITY_WEIGHTS_VERSION = 'plans/08@draft'`. `packages/devicelab/src/launch.ts` and `config.ts` hold the `engine: 'auto'` default, which today is always full mode.
- **Proposals are marked.** Every number or rule that the plans do not state is labelled **Proposal** and needs the owner's decision.

## Context

- **Plan.**
  - plans/08-validation.md:
    - "Engines, profiles and terms": the parity areas and the parity bar;
    - "The parity score": the definition, the area table and weights, and the dashboard showing the score and the bar side by side;
    - "Comparison methods" and "The screenshot metric set" (ADR 5 §3);
    - "web-platform-tests": lite-against-full agreement, flake handling, the stable baseline and the scope;
    - "The probe suite";
    - "Contract tests";
    - "Differential fuzzing", step 3: the severity table;
    - "Reference suite".
  - plans/05-lite-engine.md:
    - "Parity phases" and "Acceptance numbers per phase" (L1–L6);
    - "Measuring parity";
    - "The parity bar": "The numbers are a first proposal; ADR 6 fixes them", plus the usage rule that lite becomes the default engine for a profile that meets the bar;
    - "Exit criteria";
    - the per-feature WPT numbers in each "Testing and acceptance" paragraph (97–100%).
  - plans/09-developer-experience-and-release.md: the parity bar restated, and lite as the default engine once a profile meets it.
  - PLAN.md: "Parity, measured" (the eight areas), and the open decision "The exact numbers in the parity bar".
- **Research.** research/gpu-identity-options.md §19 calls its per-layer GPU sub-scores a "parity score". They compare against a **real card**, so ADR 5 §7 places them under accuracy. In this ADR, the rendering area compares lite with full mode on the same backend.
- **Related ADRs.** ADR 5 holds the shared formula form, intervals, McNemar and the comparison thresholds. ADR 10 says that `close` needs a measured bound from ADR 5 or ADR 6.

## Decision

### 1. Formula (plans/08, implemented as written)

- Area score: Q_a(p) = Σ_i c_i · m_i / Σ_i c_i over the parity checks of area a. m_i = 1 when lite equals full mode under the comparison method of the check (ADR 5 §3).
- Overall: P(p) = 100 · Σ_a v_a · Q_a(p).
- Shared with the accuracy score (`weightedScore`):
  - coverage C_a ≥ 0.9 for publication, with `incomplete` otherwise;
  - a Wilson 95% interval per area, using the effective n;
  - a stratified bootstrap with 1,000 resamples for P;
  - McNemar at p < 0.01 across releases.

  ADR 5 §4–§6 and §8 apply unchanged, including the bootstrap-by-page amendment (ADR 5 §9 A4).
- **Full-mode baseline.** Only checks that are stable in full mode on the same profile enter Q_a. This is the plans/08 WPT rule, extended to every check kind. **Proposal:** a check that gives more than one result in two full-mode runs is excluded and listed, as in the plans/08 fuzzing "determinism filter".
- **Backend match.** Software rendering is compared with full mode on SwiftShader, and host-GPU rendering with full mode on the same host GPU (plans/05 "Measuring parity"). Full mode runs on an OS-matched reference host for OS-dependent areas.

### 2. The eight areas: weights, checks and how each is scored

The weights (version 1) sum to 1.00.

| Area (code key) | v_a | Checks (plans/08) | Comparison and pass rule | Check unit (**Proposal**) | Feature thresholds in plans/05 |
|---|---|---|---|---|---|
| Platform surface (`platform-surface`) | 0.15 | Globals, members, descriptors, exception types, CSS feature support | Exact equality of own property names, descriptors and prototype chains; exception names; `CSS.supports` answers | One check per global or interface object per realm kind; one per CSS feature query. WPT `dom/`, `webidl/`, `idlharness`, `html/syntax/` subtests | Surface probe 100% per pinned host; `dom/` ≥ 99% |
| Profile values (`profile-values`) | 0.15 | Probe values in every realm | Exact, unless a reviewed tolerance is declared | One check per probe key × realm | Probe 100% |
| CSS and layout (`css-layout`) | 0.20 | Computed styles, geometry, WPT agreement in CSS directories | String equality; ≤ 1 CSS px per edge; equal normalised subtest status | One check per reference page per kind: geometry passes when every compared element passes, styles when every listed property is equal. One per WPT subtest | WPT layout directories ≥ 99%; cascade and selectors ≥ 99%; animations ≥ 97%; scrolling ≥ 98% |
| Rendering (`rendering`) | 0.15 | Screenshots, Canvas, WebGL, WebGPU, images, colour | Screenshot metric set by category; scene thresholds (plans/06 L4, ADR 5 §3); lossless images identical and lossy PSNR ≥ 50 dB; colour ΔE2000 < 1; CTS identical | One check per page or scene per capture kind; one per WPT reftest or CTS case | Reftests ≥ 98%; `html/canvas/` ≥ 99%; images ≥ 99% |
| Events and timing (`events-timing`) | 0.10 | Event-order logs, the frame loop, observers, performance entries | Sequence equality; entry types and order identical; timing ratios within 10% | One check per interaction script; one per page for performance-entry order; one per WPT subtest | Event loop and timers 100%; input ≥ 98%; performance timeline ≥ 98% |
| Networking and storage (`networking-storage`) | 0.10 | Netlab outcomes, fetch semantics, storage, navigation | (outcome, error name, `nextHopProtocol`, negotiated parameters) equal; WPT status equality; partitioning and bfcache suites identical | One check per netlab scenario; one per WPT subtest; one per suite case | Fetch, cookies, storage ≥ 99%; navigation, workers ≥ 98% |
| Media and devices (`media-devices`) | 0.05 | Media answers and playback, simulated devices | Equal support answers; decoded frames bit-exact on the same decoder; audio within −90 dBFS; device contract tests identical | One check per media query or decode case; one per device contract test | Media ≥ 98%; Web Audio ≥ 97%; Clear Key 100%; devices ≥ 97% |
| Developer experience (`developer-experience`) | 0.10 | Contract tests, the accessibility tree, the report, DevTools | Contract tests pass on both engines; tree equality; report equality on subject and requested value; CDP endpoint domain tests | One check per contract test; one per reference page's accessibility tree; one per report subject; one per CDP domain test | Accessibility ≥ 99%; contract 100% |

- **Mapping WPT directories to areas (Proposal).** `validation/wpt/scope.yaml` gives each included directory an `area`, using the mapping in the table, and each directory keeps its plans/05 threshold. A directory with no plans/05 number gets 97%.
- **Report parity (Proposal).** `status` and `mechanism` differ between the engines by design: a native hook in full mode is an implementation in lite. So the report check compares the set of report subjects and each entry's `requested` value. It does not compare `status`, `mechanism` or `evidence`.
- **Component balance (Proposal; open question 2).** When an area mixes WPT subtests with reference-page checks, the raw counts let WPT dominate: about 60,000 subtests at v1.0 against about 400 pages. This draft proposes normalising each component (WPT, reference suite, scene library, suite cases) to an equal share of the area's weight. c_i = 2 for representative pages stays inside its component. This changes the plan's single pass rate into a mean of component pass rates, so it needs the owner's approval.

### 3. The parity bar

The bar is a set of hard conditions. The score is a weighted number, and the bar does not use it: no parity-score threshold is part of the bar. Both are shown side by side (plans/08). `parityBar()` evaluates the seven plan conditions and returns null for any input that has not been measured. A profile meets the bar only when every condition is met.

**Plan numbers.** plans/05, plans/08 and plans/09 agree on all seven numbers, and `parityBar()` implements them:

| # | Condition | Plan number | `ParityBarInputs` field |
|---|---|---|---|
| 1 | Probe values match | 100% | `probeMatchRate` ≥ 1 |
| 2 | WPT agreement with full mode on the included tests | ≥ 99% | `wptAgreement` ≥ 0.99 |
| 3 | Geometry within 1 CSS px, over reference-suite elements | ≥ 99.5% | `geometryWithin1pxRate` ≥ 0.995 |
| 4 | Screenshots within the threshold, over reference pages | ≥ 98% | `screenshotPassRate` ≥ 0.98 |
| 5 | Identical event-order logs on the interaction suite | all | `eventLogsIdentical` |
| 6 | Identical outcomes on every network lab scenario | all | `netlabIdentical` |
| 7 | No open high-severity parity bug | 0 | `openHighSeverityParityBugs` = 0 |

**What the plans leave open, and the proposed numbers (all Proposals).** The plan numbers stay. The proposals define the denominators and add floors, so that no condition can be met by averaging.

| # | Left open | **Proposed definition and numbers** |
|---|---|---|
| 1 | Which realms count; tolerances; the minimum probe size | The denominator is every (probe key × realm) pair, over the page, a same-origin iframe, a cross-origin iframe and every worker type (plans/08 "Engines, profiles and terms"). The probe has at least 300 keys. Numeric tolerances are allowed only for keys on a reviewed list, each citing the spec text that allows variation. Nothing else is excluded. Required: 100% |
| 2 | The scope; per-directory spread; flakes | The denominator is the full-mode-stable subtests of the directories in `validation/wpt/scope.yaml`, after 2 retries, with normalised status equality (plans/08). The scope must include at least the v1.0 directories: `dom/`, `css/cssom/`, `css/cssom-view/`, flexbox, grid, `css/CSS2/`, `css/mediaqueries/` and `html/canvas/`. It must also include every directory lite mode implements for the profile. Required: **≥ 99.0% overall, and every included directory at or above its plans/05 number (97% where plans/05 gives none)**. Flake-excluded subtests ≤ 2% of the scope; above that, the condition is "not measurable" |
| 3 | The suite size; masking by one bad page | The denominator is every `capture.elements` element on the applicable reference pages, compared on max(\|Δleft\|, \|Δtop\|, \|Δwidth\|, \|Δheight\|) ≤ 1 CSS px. Required: **≥ 99.5% of elements, and no single page below 95% of its own elements**. The suite has at least 300 scored pages applicable to the profile, with coverage ≥ 0.9 |
| 4 | Viewport or full page; backend; overrides | A page passes only if **both** the viewport and the full-page screenshot meet all three metrics of its category, against full mode on the same backend (SwiftShader for `swiftshader`, the same host GPU for `host`). Required: **≥ 98% of applicable pages**. Category overrides ≤ 2% of pages, each listed |
| 5 | Which suite; nondeterminism | The suite is the 120-script event-order suite (plans/05, event loop) plus every reference page that has an `interactions` step file. Sequences are compared on (type, target path, key fields); timestamps are not compared for the bar. Required: **100% of scripts identical**. Scripts that the full-mode determinism filter rejects are excluded and listed, ≤ 2% of the suite |
| 6 | Which scenarios; which transport | Every netlab scenario applicable to the profile, run on the profile family's transport (`cronet` for Chromium profiles, `gecko-components` for Firefox, `apple` for Safari), compared on the network-outcome tuple. Required: **100%**. A profile that can only run on the `node` transport does not meet condition 6, because plans/08 validates `node` on outcomes only and labels its handshake as Node's own |
| 7 | What counts as high severity; whose bugs | The plans/08 triage table: platform-surface, probe and network-outcome differences, and crashes. Counted: open issues labelled high that are filed against the profile, or against its engine configuration with no profile restriction. Fuzzing findings count once triaged. Required: **0** |

**Additional conditions (Proposals; not in any plan).**

| # | Condition | Why |
|---|---|---|
| 8 | Every parity area has coverage C_a ≥ 0.9, so P(p) is publishable | Prevents meeting the bar while whole areas (media, developer experience) are unmeasured |
| 9 | 100% of contract tests pass on both engines | Already a plans/08 acceptance criterion and a CI gate. Making it explicit keeps `launch()` behaviour identical when the default engine flips |
| 10 | Stability: conditions 1–9 hold, on the components a release ships, in each of the last 3 nightly runs before that release | The bar flips the default engine for users (plans/05 "Usage"). A one-night pass must not do that. A release that fails any condition on its own components ships the profile as not meeting the bar |

**Statistical treatment (Proposal).** The bar uses point values over the complete suites. The suites are the population being certified, not a sample of it. A Wilson lower bound can never reach the 100% conditions, and for the rate conditions it would only shift the threshold slightly. Noise is handled by the full-mode stability filter (§1), the retry rules, and condition 10. The parity score keeps its intervals.

**Interim phases.** The L1–L4 numbers in plans/05 ("Acceptance numbers per phase") and the v1.0 lite targets stay as they are: 90% WPT agreement, 95% geometry and 80% screenshots. They are phase gates, not the bar. L5 is "every M1 profile meets the parity bar".

### 4. Effect of the bar

- With `engine` unset or `'auto'`, `launch()` uses lite mode for a profile that meets the bar in the installed release, and the report's `engine.defaultReason` says so. Otherwise it uses full mode and lists the unmet conditions (plans/05 "The parity bar", plans/09).
- **Proposal:** the bar status per profile ships as release data, together with the evidence ids for each condition. `launch()` never computes it at run time.
- `npx devicelab parity <profile> --bar` prints each condition with its current value, its threshold, and met, unmet or "not measured".

### 5. Inputs: what exists and what does not

| Input | Feeds | State on 2026-12-25 |
|---|---|---|
| `parityScore()`, `parityBar()`, `ParityBarInputs` | Score and bar | Implemented. Every input is undefined, so every condition is `null` and `meetsBar` is false (test "is a typed skeleton over the eight areas") |
| Lite engine | Everything | Not part of this release (`packages/devicelab/src/launch.ts`: `auto` is always full mode) |
| Probe, lite against full, in every realm | Profile values; condition 1 | Does not exist. Full mode has a window-realm read-back self-check only (`packages/full/src/session/probe.ts`), not the 300-key multi-realm probe |
| Platform-surface probe | Platform surface | Does not exist |
| wptrunner `devicelab_full` / `devicelab_lite` products, `validation/wpt/scope.yaml`, expectations | CSS and layout, other areas; condition 2 | Do not exist (no `validation/` directory) |
| Reference suite (about 400 pages, `meta.yaml`, capture pipeline) | CSS and layout, rendering, events, DX; conditions 3–5 | Does not exist. `reference/scenes/manifest.json` defines 32 scenes, all with empty captures |
| Screenshot comparators (pixelmatch, SSIM, ꟻLIP) | Rendering; condition 4 | Not implemented |
| Event-order suite (120 scripts), interaction step files | Events and timing; condition 5 | Does not exist |
| Network lab and scenario files | Networking and storage; condition 6 | Does not exist |
| Issue tracker with parity severity labels; fuzzers | Condition 7 | Do not exist |
| Contract suite on both engines | DX; condition 9 | Full-mode tests exist in packages; a shared two-engine contract suite does not |
| Evidence store and nightly runs | Condition 10 | Do not exist |

## Alternatives considered

- **A score threshold instead of hard conditions** (for example P ≥ 95). It is simpler, but a weighted mean can hide a total failure in a low-weight area. Rejected: the plans define hard conditions, and this draft adds coverage (8) to cover the areas the seven conditions do not touch.
- **Lower confidence bounds for the rate conditions.** Rejected for the bar (§3 "Statistical treatment"), kept for the score.
- **Raising the seven numbers to 100% everywhere.** Pixel and geometry rounding differences between engine stacks are expected even with the same components. A 100% geometry or screenshot rule would block every profile on a handful of sub-pixel cases. Rejected: the plan's 99.5% and 98%, with per-page and per-directory floors, keep the tail bounded.
- **Lowering the numbers for the first profiles.** For example, using the v1.0 targets as the bar. Rejected: the bar flips the default engine, and the interim phase gates already exist for progress tracking.
- **Including `node`-transport profiles in condition 6 on outcomes alone.** Rejected as a proposal. A user who relies on lite mode as a stand-in for full mode needs the family's network stack. The owner may decide otherwise (open question 5).

## Consequences

- **No profile can meet the bar today.** The lite engine, the probe comparison, the WPT products, the reference suite, the event-order suite, the netlab and the tracker labels are all missing (§5). `engine: 'auto'` stays full mode for every profile.
- **Floors make the bar harder than the plan numbers alone.** The per-directory WPT floors and the per-page geometry floor are stricter than the overall rates. Profiles that meet 99% overall but have one weak directory do not meet the bar.
- **Condition 10 delays the engine flip.** It adds at least 3 nightly runs on frozen components before a release, and the release process needs a bar-status artefact per profile.
- **Dashboard shape.** The dashboard and `devicelab score` gain conditions 8–10, and every condition shows "not measured" separately from "unmet".
- **Versioning.** On acceptance, set `PARITY_WEIGHTS_VERSION = 'adr-0006/v1'`. The weights, the check units, the component balance (if accepted) and the bar numbers are versioned together. A change recomputes historical P(p), as for ADR 5.

## Open questions

1. **The seven plan numbers.** Confirm 100% / 99% / 99.5% / 98% / identical / identical / 0 as final.
2. **Component balance inside an area** (§2). Equal component shares, the plan's raw pass rate, or explicit component weights?
3. **Floors.** Accept the per-directory WPT floors (plans/05 numbers, else 97%), the 95% per-page geometry floor, and the 2% caps on flake exclusions, overrides and nondeterministic scripts?
4. **Additional conditions 8–10.** Adopt all, some or none? Is 3 nightly runs the right stability window?
5. **The `node` transport** (condition 6). May a profile meet the bar on `node` for networking-light use, perhaps as a labelled "bar met except transport" state, or never?
6. **Report parity** (DX area). Is comparing subjects and `requested` values the right check, or should `basis` also be compared (ADR 10)?
7. **Severity scope** (condition 7). Do engine-wide high-severity bugs block every profile on that engine configuration, as proposed, or only the profiles that reproduce them?
8. **Suite minimums.** Are at least 300 probe keys and at least 300 applicable reference pages the right floors before the bar may be evaluated?
