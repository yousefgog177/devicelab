# ADR 0005: Accuracy score definition

- Status: accepted (owner, 2026-12-25; drafted the same day). Open questions inside take their recommended options
- Records: the measurements, weights and thresholds of the accuracy score (plans/02-architecture.md "ADRs", row 5).
- Scope: the accuracy score A(p, e), its sub-scores, coverage, intervals and release significance; the comparison thresholds that plans/08, plans/06 and plans/07 leave to ADR 5; and the GPU support-level rules. The checks in plans/08 "Automation and instrumentation validation" are not inputs to this score and are outside this ADR. That covers the automation-indicator checks and the detection-compatibility harness, which are neither designed nor evaluated here.
- Implementation: `packages/validate/src/scores.ts`, `stats.ts` and `holdout.ts`. The weights are tagged `ACCURACY_WEIGHTS_VERSION = 'plans/08@draft'`. The package has no README.

## Context

- **Plan.** plans/08-validation.md:
  - "Seven kinds of measurement" (accuracy against real devices, conformance, consistency);
  - "Comparison methods" and "The screenshot metric set": the pass thresholds per comparison;
  - "The accuracy score / Definition": S_k, A(p, e), areas and weights;
  - "Coverage, confidence and significance": C_k ≥ 0.9, Wilson and bootstrap intervals, McNemar p < 0.01, weights versioned in ADR 5;
  - "Accuracy against real devices": the device runs its browser unmodified, as the ground truth;
  - "web-platform-tests", comparison 1: emulated against unmodified, with the allowed-difference set;
  - "CI automation / Schedules and gates": the score-drop gates.
- **Numbers other plans place in ADR 5.**
  - plans/08 "The screenshot metric set": "Categories and their numbers are versioned in ADR 5".
  - plans/06-graphics.md Part L, "L4. Acceptance thresholds (ADR 5 records them)".
  - plans/07-performance.md, CPU calibration step 6: the weighted geometric mean of category rates, "with weights recorded in ADR 5".
- **Research.**
  - research/gpu-dataset/phase0-plan.md:
    - §3.1: the provenance labels `measured`, `public` and `inferred`;
    - §3.3: the confidence model and "Effect in the product" (inferred → `predicted`, never backed);
    - §3.4: leave-one-card-out hold-out and calibration.
  - research/gpu-identity-options.md:
    - §19: per-layer metrics and the reporting rule;
    - §20 H2: predicted values "never reported as backed";
    - §21.2: fidelity ceilings per layer.
  - tools/collectors/gpu-dataset/COMPARE.md "Metrics and gating": which GPU layer gates on which host.
- **Related ADRs.**
  - ADR 10 separates `status` (does the session deliver the profile?) from `basis` and `fidelity` (how close is it to the real device?). It leaves the `close` thresholds to ADR 5 and ADR 6, and its open question 4 asks whether `close` applies outside graphics.
  - ADR 8: a host-limited value is `lower`, not equal.
- **Data today.**
  - One measured card: the RTX 5070 Ti pilot (`research/gpu-dataset/records/nvidia-blackwell-pilot.json`), non-reference host.
  - GPU compare reports are the only real input to the score.
  - Cross-card hold-out error cannot be measured yet (phase0-plan §3.4 "Pilot").
  - `packages/rules` exists, but its findings are not yet turned into `consistency` checks.
  - No reference pages, device-farm captures, netlab or benchmark runs exist. `reference/scenes/manifest.json` defines 32 scenes, all with empty captures.

## Decision

The definition below is the plans/08 definition, and `packages/validate` implements it. §8 lists every place where the code chose something the plan does not state. §9 lists the changes this draft proposes. None of them is applied in code.

### 1. Formula

For profile p and engine configuration e (plans/08 "Definition"; `weightedPassRate`, `weightedScore`, `accuracyScore`):

- Sub-score: S_k(p, e) = Σ_i c_i · m_i / Σ_i c_i over the checks i of area k.
  - m_i ∈ {0, 1} is the check's result under §3.
  - c_i = 1 by default, and 2 for pages marked as representative of common real-world layouts (`REPRESENTATIVE_CHECK_WEIGHT = 2`).
- Overall: A(p, e) = 100 · Σ_k w_k · S_k(p, e).
- A is computed only when every area has at least one check. Otherwise `score` is null.
- A is published only when every area has coverage ≥ 0.9 (§4).

### 2. Areas and weights (version 1)

| Area k (code key) | Checks (plans/08) | w_k | Inputs today |
|---|---|---|---|
| Layout (`layout`) | Geometry and screenshots of layout pages against the real device | 0.20 | None |
| APIs (`apis`) | Probe values and feature detection against the real device; WPT regressions of emulated against unmodified | 0.20 | GPU layers A, C, E (§7) |
| Graphics (`graphics`) | Canvas, WebGL and WebGPU scenes against real-device renders; CTS results | 0.15 | GPU layers B, render (§7) |
| Text (`text`) | Typography pages and font resolution against the real device | 0.15 | None |
| Network (`network`) | Netlab outcomes against the real browser | 0.10 | None |
| Performance (`performance`) | Benchmarks within ±15% of the device | 0.10 | GPU layer D, informational only on the pilot (§7) |
| Consistency (`consistency`) | Rules-engine checks passed by the profile | 0.10 | `packages/rules` exists, not wired |

The weights sum to 1.00. The test `weights sum to 1` guards this.

### 3. Check results m_i: comparison methods and thresholds

From plans/08 "Comparison methods". m_i = 1 only when the comparison passes.

| Comparison | Metric | Pass |
|---|---|---|
| Screenshots | The metric set below; all three must pass | Per category |
| Geometry | Max absolute difference of left, top, width, height per element, CSS px | ≤ 1 CSS px per edge |
| Computed styles | String equality of the serialised computed value | Exact |
| Probe values | Exact for discrete values; a declared tolerance only where the spec allows variation | Exact unless declared |
| Event logs | Sequence equality of (type, target path, key fields) | Exact sequence |
| Accessibility trees | Tree equality of (role, name, states, child order) | Exact |
| DOM snapshots | Serialised DOM equality after whitespace-only text normalisation | Exact |
| Network outcomes | Equality of (outcome, error name, `nextHopProtocol`, negotiated parameters) | Exact |
| Performance | r = devicelab score / device score | \|r − 1\| ≤ 0.15 (`PERFORMANCE_RATIO_TOLERANCE`) |
| Timing distributions | Median and p90 ratios over 30 repetitions | Within 10% |

**Screenshot metric set, version 1.** All metrics are computed at device pixels:
- pixelmatch with `threshold: 0.1` and anti-aliasing detection, giving the mismatched-pixel ratio;
- mean SSIM on luma, with an 11×11 Gaussian window, σ = 1.5, K1 = 0.01 and K2 = 0.03;
- mean ꟻLIP in LDR mode, at a viewing distance of 0.7 m on a 0.7 m wide display of 3,840 px.

| Category | Mismatched-pixel ratio | SSIM | ꟻLIP |
|---|---|---|---|
| Layout, forms, text | ≤ 0.1% | ≥ 0.995 | ≤ 0.02 |
| Canvas 2D, WebGL, WebGPU on the same backend | ≤ 0.05% | ≥ 0.998 | ≤ 0.01 |
| Images and colour | ≤ 0.1% | ≥ 0.995 | ≤ 0.015 |

A page-level category override needs a reason and a reviewer, and the dashboard lists every override.

**Graphics scene thresholds (plans/06 L4), version 1.**
- Hardware path: `farm` against the real device with the same GPU and driver is byte-identical on ≥ 95% of scenes. This is an accuracy threshold.
- Software path: lite `swiftshader` against full mode on SwiftShader is byte-identical on ≥ 90% of WebGL and WebGPU scenes, with ꟻLIP mean ≤ 0.01 on the rest.
- Canvas 2D: ꟻLIP mean ≤ 0.005 against full mode on the same raster path, on ≥ 95% of scenes.

The last two are lite-against-full comparisons. They are recorded here because plans/06 says so, but they feed ADR 6's rendering area, not A(p, e).

**WPT regressions, as APIs checks** (gap filled; not implemented). One check per subtest that passes unmodified. m_i = 0 when the subtest fails emulated and is not in the profile's allowed-difference set (plans/08 "web-platform-tests", comparison 1).

**Result statuses** (gap filled; not implemented). `TIMEOUT`, `ERROR` and `CRASH` count as run, with m_i = 0. `NOTRUN` counts as not run, so it lowers coverage. `PRECONDITION_FAILED` counts as run, with m_i = 0, unless the unmodified browser also gives `PRECONDITION_FAILED`.

### 4. Coverage and publication

- C_k = checks run / checks defined for the profile (plans/08). In code: `min(1, checks / defined)`.
- C_k is null when the number of defined checks is unknown or zero.
- `publishable` is true only when every area has a known C_k ≥ 0.9 (`MIN_COVERAGE`). Otherwise the status is `incomplete`, and `incompleteAreas` lists the areas that fail.
- While areas are missing, `partialScore` = 100 · Σ w·S / Σ w over the areas that have checks. It is an indicator only and is never published.

### 5. Confidence intervals

- **Per sub-score:** a 95% Wilson score interval, z = 1.959964 (`Z_95`). n is the Kish effective sample size of the check weights, (Σc)² / Σc², which equals the count for unit weights.
- **Overall:** a 95% percentile interval from a stratified bootstrap. There are 1,000 resamples (default seed 1, mulberry32 PRNG). Checks are resampled with replacement within each area, and each resample recomputes 100 · Σ w_k · S_k.

### 6. Significance across releases and CI gates

- **Test:** a paired McNemar test over the checks two releases share. It uses the exact two-sided binomial on the discordant pairs, and a change is significant when p < 0.01; otherwise it is labelled "within noise" (`mcnemar`, `releaseSignificance`). Checks present in only one release are ignored.
- **Gate (plans/08 "Schedules and gates"):** a pull request fails when a sub-score drops by more than 1 point, or A drops by more than 0.5 points, and the McNemar result over the same checks is significant. The thresholds are recorded here; the gate itself is not implemented.

### 7. GPU checks and GPU support levels

**Checks from a GPU compare report** (`accuracyChecksFromGpuCompare`):
- There is one check per capture × field.
- Fields that are `not-comparable` are skipped. Fields that do not gate are skipped unless `includeInformational` is set.
- m_i = 1 only for `match`. A host-limited `lower` (ADR 8) fails the check, because it is not the device value.
- Layer to area (`GPU_LAYER_ACCURACY_AREA`): A, C and E go to `apis`; B and render go to `graphics`; D goes to `performance`; `meta` is not a check.
- Gating follows COMPARE.md:
  - A, C and E always gate;
  - B gates only on a host of the same architecture;
  - render gates only on a host of the same model;
  - D gates only on a host of the same model, with a reference measurement.

  So pilot D checks (non-reference) are informational.
- A gating D value matches when its relative error is ≤ 0.15 (`DEFAULT_PERF_TOLERANCE`).

**Per-layer sub-scores** (identity study §19; `gpuLayerSubScores`):

| Layer | Value | Target |
|---|---|---|
| A | share of queried values exactly equal (`exactMatchRate`) | 100% |
| B | share of numeric probes with equal output hashes (`hashEqualRate`) | none set |
| render | share of reference scenes with equal hashes (the plans/06 L2 metric set later) | none set |
| C | agreement of the workaround and feature-status lists | 100% |
| D | MAPE and worst relative error per microbenchmark | none set |
| E | agreement of support answers | 100% |

Jaccard means over list fields are reported alongside.

**Support level per layer** (`gpuSupportLevel`). The rules are applied in order:
1. **`predicted`** when any of these hold:
   - any comparable field of the layer has an `inferred` expected value (phase0-plan §3.3: one inferred value keeps the layer predicted);
   - the measurement basis is `none`, meaning not measured on a card of the profile's model, or on a held-out card of its architecture and driver branch with the transfer rule recorded (§19);
   - nothing was comparable.
2. **`exact`** when the sub-score is 1, or, for D, when the worst relative error is ≤ 0.15.
3. **`close`** otherwise.

The basis defaults to `same-model` when every capture ran on the profile's model, else `none`. The `held-out-same-architecture` basis is never inferred automatically: the caller passes it, together with the transfer rule.

**Inferred values are never backed.** A profile value whose basis is `inferred` is reported with fidelity `predicted` (ADR 10 §1; phase0-plan §3.3; identity study §20 H2). A native hook or a software backend that delivers the value does not change this (ADR 8 §5).

**Hold-out calibration** (phase0-plan §3.4; `runHoldOut`, `applyCalibration`):
- **Method.** Leave-one-card-out over the families with at least two measured cards. The inference function sees only the held-out card's identity, context and `public` fields.
- **Discrete rules.** Confidence = the exact-match rate. With fewer than 20 held-out cards (`WILSON_CARD_THRESHOLD`), it is the lower bound of the Wilson interval at z = 1.644854 (`Z_90`), computed with p̂ = the field exact-match rate and n = the number of held-out cards.
- **Performance rules.** Confidence = 1 − MAPE/0.5, clipped to [0.1, 0.9]. With no comparisons it is 0.1.
- **Cap.** Every inferred confidence is capped at 0.9 (`INFERRED_CONFIDENCE_CAP`).
- **Demotion.**
  - The hold-out rate is the exact-match rate for a discrete rule, and the share of predictions within ±15% for a performance rule.
  - A rule with a hold-out rate below 0.5 (`DEMOTION_RATE`) is demoted: it is reported as `predicted, low`, and its confidence is capped at 0.49 (`DEMOTED_CONFIDENCE_CAP`).
- **Bands.** High ≥ 0.8, medium ≥ 0.5, low otherwise (`bandOf`).
- **Which calibration applies.** A field takes its family's calibration for the rule, else the pooled calibration. Rules with no hold-out keep their default confidence.

### 8. Choices the implementation made that the plans do not state

| # | Topic | Plan text | Implementation | Recommendation |
|---|---|---|---|---|
| 1 | z for the calibration Wilson bound | "the lower 90% Wilson bound" (phase0 §3.4) | Lower end of the **two-sided** 90% interval, z = 1.6449. This is the same as a one-sided 95% bound | Keep, and write "lower end of the two-sided 90% interval (z = 1.645)" into phase0 §3.4. The alternative, a one-sided 90% bound (z = 1.2816), is laxer. See consequences |
| 2 | Wilson trials for calibration | Not stated | n = held-out **cards**, not field comparisons (`wilsonUnit: 'card'`). Fields of one card are correlated, because one feature level decides every D3D11 cap | Keep |
| 3 | Demotion test | "hold-out rate below 0.5" | Uses the raw exact-match rate, not the Wilson bound. A performance rule uses the share of predictions within ±15% | Keep |
| 4 | Demotion cap | "reported `predicted, low`" | Confidence capped at 0.49, so the band and score stay coupled, as the schema requires | Keep |
| 5 | Effective sample size for sub-score intervals | "95% Wilson score interval" | Kish n_eff = (Σc)² / Σc², which allows non-integer n. Example: 80 checks at weight 1 and 20 at weight 2 give n_eff = 90 | Keep |
| 6 | Bootstrap unit | "resamples of **pages** within each area" | Resamples **checks**, because `Check` has no page id | Amend (§9 A4) |
| 7 | Bootstrap details | 1,000 resamples | Percentile method, seed 1, mulberry32 | Keep. Record the seed with each published interval |
| 8 | Coverage edge cases | C_k = run / defined | Capped at 1. Unknown or zero defined gives null, which counts as incomplete | Keep |
| 9 | Partial score | Not stated | Renormalised over the areas that have checks. Indicator only | Keep. The dashboard labels it "partial" |
| 10 | McNemar form | "paired McNemar test" | Exact binomial on discordant pairs (valid for small counts). Checks in one release only are ignored | Keep |
| 11 | GPU layer to area | Not stated | A, C, E → `apis`; B, render → `graphics`; D → `performance` | Keep. Open question 3 asks about C and E |
| 12 | GPU check unit | Not stated | One check per capture × field, so 5 captures of one field are 5 checks | Amend: one check per field and engine configuration, which passes only if every capture matches. Repeated captures are agreement evidence, not separate checks |
| 13 | Host-limited values | Not stated | `lower` fails the accuracy check | Keep (ADR 8). The report shows them as `approximate`, with reason `host-limited` (ADR 10 §3) |
| 14 | Performance tolerance edge | \|r − 1\| ≤ 0.15 | Adds 1e-12 so that 115/100 passes; a device score of 0 fails | Keep |
| 15 | Held-out basis | §19 "held-out card of the same architecture and driver branch with the transfer rule recorded" | Only when the caller passes it. The compare report's `sameArchitecture` is not used for this | Keep: the transfer rule must be named by a person |

### 9. Proposed amendments (need owner decision; the code is unchanged)

- **A1. Inferred expected values are not accuracy checks.** *Applied 2026-12-25 in `packages/validate/src/scores.ts` (`includeInferred`, default false), because it enforces the owner rule that inferred values are never presented as backed.*
  - Today, `accuracyChecksFromGpuCompare` counts a field whose expected value is `inferred` as an accuracy check. The test fixture compares RTX 5070 Ti pilot captures with the inferred `gpu/nvidia-rtx-5080` profile and gets 143 A checks per capture under `apis`.
  - Those checks show that the session delivers the profile, which is ADR 10 `status`. They do not show that it matches a real RTX 5080.
  - Proposal: skip fields with `provenance: 'inferred'`, and count them as defined but not run, so that they lower coverage instead of raising the score.
  - Without this, an inferred profile can publish a high `apis` sub-score, against phase0-plan §3.3.
- **A2. Layer D tops out at `close`.**
  - A tolerance metric (worst relative error ≤ 0.15) does not mean the page observes the device's value, which is ADR 10's `exact`.
  - research/gpu-identity-options.md §21.2 puts the ceiling for D at "close on microbenchmark corpus".
  - Proposal: D is `close` when the worst relative error is ≤ 0.15, with the corpus and the bound recorded, and `approximate` above that.
- **A3. `close` needs a bound, and `approximate` is added to `GpuSupportLevel`.**
  - Today any measured value below 1 is `close`; the tests accept a D worst error of 0.6 and an A value of 0.99. ADR 10 defines `close` as "within a measured bound on a named corpus".
  - Proposal:
    - A, C and E (target 100%): `exact` at 1, else `approximate`;
    - B and render: `exact` at 1; `close` at a hash-equal rate ≥ 0.95 that also meets the plans/06 L4 hardware-path number; else `approximate`;
    - D: as in A2.
  - The 0.95 for B is a proposal. The plans give no number.
- **A4. Bootstrap by page.** Add an optional `cluster` (page id, WPT test file, capture id) to `Check`, and resample clusters within each area, as plans/08 says. Checks of one page are correlated, so resampling checks gives intervals that are too narrow.
- **A5. Version label.** On acceptance, set `ACCURACY_WEIGHTS_VERSION = 'adr-0005/v1'`. Every later change to a weight, threshold or category gets a new version. Historical scores are recomputed under the new version, so trend lines stay comparable (plans/08).
- **A6. CPU combined-rate weights (plans/07 step 6).**
  - The plans give no weights. Proposal: equal weights (1/3 each) for `dom`, `js` and `graphics` in the geometric mean, until device-farm data supports another split.
  - The worked example in plans/07 (rates 3.18, 2.94 and 2.51, combined 2.88) would read 2.86 with equal weights. One split that reproduces 2.88 is 0.45 / 0.20 / 0.35, but nothing in the plans supports it.

### 10. Versioning

- The weights (§2), the comparison thresholds (§3), the screenshot categories and the plans/06 L4 numbers make up version `adr-0005/v1`.
- Every published score carries its version. The plans/08 `devicelab score` output already prints `weights vN`.

## Alternatives considered

- **Lower-bound scoring.** Publishing the lower end of the 95% interval instead of the point estimate. It is conservative, but it penalises profiles with fewer checks and is harder to read. Rejected in favour of plans/08: the point estimate, with the interval shown next to it.
- **Continuous per-check credit.** For example, an SSIM-proportional m_i instead of {0, 1}. It would reward near-misses and hide regressions inside thresholds. Rejected: the plan's binary m_i with explicit thresholds is auditable.
- **A geometric mean across areas.** It punishes one weak area more strongly. Rejected for v1: the plan specifies a weighted arithmetic mean, and the per-area view already shows weak areas.
- **Counting GPU fields once per profile instead of per capture.** Adopted as amendment §8 #12.
- **Using the compare report's `sameArchitecture` as the held-out basis automatically.** Rejected (§8 #15). §19 requires a recorded transfer rule.

## Consequences

- **Little of the score can be computed today.** Until reference pages, device-farm captures, netlab and benchmark runs exist, A(p, e) is `incomplete` for every profile. Only `partialScore` over `apis`, `graphics` and (informationally) `performance` can be computed, and with A1 applied, only from measured-card comparisons.
- **The calibration z is conservative.** With z = 1.645, a rule that is perfect on hold-out reaches the `high` band (≥ 0.8) only from 11 held-out cards, because a perfect p̂ gives a lower bound of n / (n + z²). With 2 cards the confidence is 0.43 (low), with 3 it is 0.53 and with 5 it is 0.65. Calibration therefore lowers most default confidences (0.8–0.9) until enough cards exist. With z = 1.2816, a perfect rule would reach `high` at 7 cards.
- **One card means no hold-out.** No family has two measured cards, so `runHoldOut` reports every family as `heldOut: false`, and all inferred confidences stay at their rule defaults.
- **GPU support levels change under A2 and A3.** D results move from `exact` to `close`, and measured A, C and E results below 100% move from `close` to `approximate`. Reports and dashboards that show GPU fidelity change accordingly.
- **History.** A weights change recomputes historical scores, so the result store has to keep check-level rows, not just sub-scores (plans/08 "Result store").

## Open questions

1. **Calibration z.** Keep the two-sided 90% interval's lower bound (z = 1.645), or switch to a one-sided 90% bound (z = 1.2816)? This draft recommends keeping it and writing it into phase0-plan §3.4.
2. **A1–A6.** Accept, change or reject each amendment.
3. **C and E areas.** Should driver workarounds (C) count under `graphics` rather than `apis`, and video support answers (E) under a media check? Today both are `apis`.
4. **Representative pages.** Who marks a page representative (c_i = 2), and is there a cap on the share of representative pages per area?
5. **WPT regressions in `apis`.** A regression check per subtest could dominate the `apis` area: the full repository is far larger than the probe. Weight the WPT component inside `apis`, for example at half the area, or keep raw counts?
6. **`close` outside graphics** (ADR 10 open question 4). Should geometry and timing use `close` with the §3 thresholds as the bound? This draft defers it to ADR 10.
7. **Thresholds for `close` in layer B** (A3). Is the 0.95 hash-equal rate right, or should B use ULP bounds from the stored sweeps (phase0-plan §3.4 metrics)?
