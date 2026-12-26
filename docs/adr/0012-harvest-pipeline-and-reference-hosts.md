# ADR 0012: The harvest pipeline and OS-matched reference hosts

- Status: proposed; the current code follows it in the harvest record format and the labelling of non-reference harvests (`packages/data-pipeline/src/collectors/harvest.ts`, `records.ts`, `ci.ts`), the file-based review queue (`packages/data-pipeline/src/review.ts`) and the first two harvest runners (`research/os/harvest/run.mjs`, `research/intl/harvest/run.mjs`). Drafted 2026-12-26, needs owner review. No reference host exists, and the `devicelab harvest` command, the `@devicelab/harvest` package and harvest diffs are not implemented
- Records: what is harvested, on which hosts, and how harvests are diffed and reviewed (plans/02-architecture.md "ADRs", row 12).
- Scope: browser-environment data for testing. The plans also list automation indicators and the variations (field-trial) capture as harvest outputs. Both belong to ADRs 17 and 20, which are out of scope (docs/OWNER-QUESTIONS.md item A.10, docs/adr/README.md), so this ADR does not cover them and the harvest does not record them.

## Context

- **Plans.**
  - plans/02-architecture.md "Packages": `@devicelab/harvest` holds "the harvest probe and its collectors (native theme, fonts, voices, codecs, keyboard maps, Media Capabilities answers, reference renders)". It is called by `devicelab harvest` and by "nightly CI on the reference host pool", and its records feed `@devicelab/data-pipeline`. That package owns "the review queue, and the harvest pipeline that captures data from full mode". "Folder tree" puts harvested data under `reference/harvest/`.
  - plans/03-profiles-and-data.md §5:
    - "Record format": a record `{ id, subject, path, value, sources, crossCheck, review, validFrom }`, where a probe source is `{ kind: "probe", run: "harvest/<date>/<host-browser>/probe-NNNN.json", host, browser, driver }`;
    - "Data pipeline": eight steps (register, collect, normalise, cross-check, review, merge, CI rules, freshness); new browser releases are added "on release day";
    - "Review CLI": `devicelab data review`, `devicelab data show`, with keys to approve, correct or reject;
    - "Harvest pipeline": full mode at version N on an OS-matched reference host runs the harvest probe, a network-lab sweep, reference renders and a variations capture. Records go to `reference/harvest/<os>/<browser>/<ver>/` and are diffed against version N-1 into the review queue. Commands: `devicelab harvest win11-chrome-stable --out reference/harvest/` and `devicelab harvest diff chrome 131 132 --os windows-11-26100`.
  - plans/03 §4 "Generation pipeline": a full-mode probe check of the generated platform surface, where every difference "becomes a review item".
  - plans/04-full-engine.md §14: the self-check probe (§14.1–§14.3, `verifiedBy: "probe"`) and §14.4, where "the harvest probe extends the self-check" on OS-matched reference hosts. §15 "Reference host pool": self-hosted Windows, macOS and Linux hosts with GPUs from each major vendor, running full mode for profiles of their own OS (§15.1); Packer-built images and prepared capabilities (§15.2); `devicelab-agent` reports host facts to `@devicelab/grid`.
  - plans/12-os-fonts-and-device-apis.md §1 "The harvest probe": what it records (scrollbars, form controls in every state, zoom step and device pixel ratio, system colours in light, dark and each contrast theme, fonts, text metrics, media and speech, keyboard, renders, automation). Its architecture uses six harvest pages and writes `theme.json`, `colors.json`, `fonts.json`, `metrics.json`, `media.json`, `keyboard.json`, `automation.json`, `renders/<scene>@<dpr>.png` and a `manifest.json` (hashes, host, driver, run id). Acceptance: a full harvest takes ≤ 15 minutes; a repeat on the same host and version gives byte-identical JSON; "every harvest record is reviewed and approved before it reaches a part". §3 and §4 consume the harvest (`ThemeProvider`, `FontProvider`). §10 "Phases": Windows and Linux hosts in M2, other OSes after v1.0.
  - plans/08-validation.md "Harvest-based native-theme and font suites" (tests generated from the harvest: controls within 1 CSS px, font resolution identical on 100 %). "Media suites" compares codec answers with the harvest. "CI automation → Schedules and gates" runs the harvest on every browser and OS release. "Hardware pools" sizes the reference host pool at "every OS × every GPU vendor × 2 hosts". The evidence-record `kind` list includes `harvest`.
  - plans/11-networking-tls-and-security.md §4.2, §4.14, §5.2, §5.3 and §11.6: the harvest also stores each browser version's ClientHello, HTTP/2 SETTINGS and QUIC Initial packets as the network lab sees them.
  - plans/01-research.md R3 (the harvest confirms unmasked strings, limits, extensions and screen values; exit check R3.2), R9 (exit check R9.1: harvest records for every M1 OS and browser version) and R13 (host preparation and the grid).
- **Research.**
  - research/decisions.md **D-003**: the only host is one Windows 11 development machine, and no reference hosts, device farm or CI exist. Anything the plan assigns to the reference pool is recorded `needs-probe`, and "no probe result is inferred".
  - research/data-sources.md and `packages/data-pipeline/src/registry.ts` register two probe sources. **S7**, "Harvest probe on reference hosts", has `reference: true`, refresh `browser-release`, and has never been retrieved. **S8**, the development-host probe (`dev-win11-local`), is "not a reference host".
  - research/os/harvest-status.json lists the required harvests: Windows 11 26100 and 26200 with Chrome, Edge and Brave 159, and Ubuntu 24.04 with Chrome 159 and Firefox 162. All are `needs-probe`. One extra record, Windows 11 26300 with Edge 159, is `observed`.
  - research/os/harvest/windows-11-26300/notes.md describes that first run. It was not on a reference host, and 26300 is not an M1 build. Two headless runs were byte-identical, and a headed run gave identical values. No system setting was changed.
- **Code.**
  - `research/os/harvest/run.mjs` (runner 0.1.0) and `harvest.html` drive an installed Chromium-family browser over CDP with a fresh temporary profile. They capture system colours (light and dark), the browser's **emulated** forced-colours palette, form-control boxes per DOM-reachable state at device pixel ratio 1 plus differences at 1.25, 1.5 and 2, scrollbars, the focus ring, accent fills, the active selection, and generic and per-script fonts (`CSS.getPlatformFontsForNode`). `os-fonts.mjs` decides which font families ship with Windows. Output: `research/os/harvest/<os>/<browser>-<major>/harvest.json`, one research record with `provenance: "measured"`, `review: "draft"` and a `notHarvested` map that names what the run left out and why.
  - `research/intl/harvest/run.mjs` harvests Intl and encoding answers into `research/intl/<browser>-<major>/` (six files, same record conventions). `packages/lite/src/intl-data.ts` reads them.
  - `packages/data-pipeline/src/collectors/harvest.ts` reads only the harvest files that `observed` harvest-status records cite. It turns each record into a probe source, a `validFor` of OS build, browser and graphics backend, and a note that starts `NON-REFERENCE host …` when `host.referenceHost` is false. `collectors/theme.ts` and `collectors/fonts.ts` put harvested values into theme and fonts parts. `collectors/os.ts` lists pending harvests in `meta.harvest`.
  - `packages/data-pipeline/src/records.ts` `measuredValue()`: a non-reference measurement is capped at confidence 0.9 and gets status `unverified`. `ci.ts` fails a part marked `meta.reference: true` that carries an unverified entry, and a measured entry without `validFor.os`.
  - `packages/data-pipeline/src/review.ts`: a file-based queue (`pending/`, `approved/`, `rejected/`). Nothing is approved automatically, decisions need a named human reviewer, and a record whose content changes, or that a new cross-check contradicts, returns to pending. `cli.ts` exposes it as `queue enqueue|list|approve|reject|correct`, and decisions need an interactive terminal. `generate.ts` regenerates parts byte-identically. It merges with `requireApproved: false`, so every generated part is `meta.status: "preview"`. Example: `profiles/parts/theme/windows-11-26300-chromium.json` (`reference: false`, `review: { draft: 9 }`).
  - Related capture paths that are not the OS harvest: the full-mode read-back self-check (`packages/full/src/session/probe.ts`, the window-realm subset of plans/04 §14); the GPU capture kit run in a session (`packages/devicelab/src/capture.ts`, `devicelab launch --capture`), which produces evidence (ADR 10); dev-host probes `tools/collectors/angle-strings/probe/run-dev-host.mjs` ("NOT a reference-host harvest") and `tools/collectors/media-types/probe/codec-probe.js`; and community GPU captures in `packages/submissions`, which use the same `ReviewQueue`.
  - `packages/rules/src/rules/theme.ts` `theme.match-os-build` warns when the theme part was harvested on another OS build than the profile's.
  - docs/adr/notes/ci.md: CI runs no harvest. Harvests need self-hosted hardware.
- **Related ADRs.** ADR 2 (parts, provenance labels), ADR 3 (browser acquisition: the harvested browser is an ordinary pinned build), ADR 10 (`basis`, evidence, `verifiedBy`), ADR 14 (the grid that places harvest runs on hosts), ADRs 18 and 19 (the per-version TLS and HTTP captures the harvest stores).

## Decision (proposed)

### 1. What the harvest records
The harvest records values that no source documents and that only the real browser on the real OS can give. The areas, and where each stands today:

| Area | Plan | Today |
|---|---|---|
| System colours, accent, colour schemes | plans/12 §1 | Harvested (light, dark). Windows contrast themes not harvested: they need the OS user switched to each theme |
| Form controls, scrollbars, focus ring, selection | plans/12 §1 | Harvested per DOM-reachable state at DPR 1 / 1.25 / 1.5 / 2. Not harvested: hover, active, zoom steps, inactive selection, caret width |
| Fonts: generic resolution, per-script fallback, OS font families | plans/12 §1, §4 | Harvested; only families that ship with the OS are named, the rest are counted |
| Intl and encoding answers | plans/12 §6 | Harvested (`research/intl/`) |
| GPU identity strings and limits | plans/01 R3, plans/06 B1 | Captured by the GPU capture kit and dev-host probes, not by the OS harvest runner |
| Codecs, Media Capabilities, speech voices, keyboard maps, text metrics | plans/12 §1 | Not harvested. Codecs have a dev-host probe; Linux keyboard maps come from XKB source (Windows and macOS `needs-probe`) |
| Reference renders | plans/03 §5, plans/12 §1 | Not harvested (`notHarvested.renders`) |
| Network handshakes (ClientHello, SETTINGS, QUIC Initial) | plans/11 §4.2, §5.2, §5.3 | Not harvested; part of the network-lab sweep, to follow ADRs 18 and 19 |
| Automation indicators, variations seed | plans/03 §5, plans/12 §1 | **Not harvested** (out of scope, see Scope) |

Every area the runner cannot read is listed in the record's `notHarvested` with a reason. Downstream, the value stays `meta.missing` (`needs-probe`) and is never filled by inference (D-003).

### 2. Hosts: reference and non-reference
- A **reference host** has an OS build equal to the profile's OS build (exact build, not only the major version). It runs the pinned, ordinary browser build from ADR 3, is prepared per plans/04 §15.2, and has `host.referenceHost: true`. Its records cite source S7.
- **Any other host is non-reference** (today: `dev-win11-local`, S8). Its values are still recorded as `measured`, with confidence ≤ 0.9 and status `unverified`. They are valid only for the OS build, browser and backend in `validFor`, and only in parts with `meta.reference: false`. `ci.ts` enforces this. A reference harvest of the same OS, browser and backend replaces them. The code follows this today.
- **Host settings that change values** (dark mode, accent colour, high contrast) are read and recorded in `hostAppearance`, read only. The harvest never changes system settings on a shared host. Contrast themes are harvested only on reference hosts that have a dedicated session user (plans/04 §15.2 "session user pool") whose theme the harvest may switch (open question 3).
- **Privacy.** Records name no computer, user, path or user-data directory. Font names are limited to families that ship with the OS. Both runners do this today.

### 3. Record format and location
- **Code as built.** One research record file per OS build, browser major and area group: `research/os/harvest/<os>/<browser>-<major>/harvest.json` (OS appearance and fonts) and `research/intl/<browser>-<major>/*.json` (Intl). Each file has the research collector header, `provenance: "measured"`, the full browser version, the OS build, the graphics backend, the browser mode (`headless=new` or headed), `sources` (the run) and `review: "draft"`. The run id is `harvest/<date>/<os>-<browser>-<major>`.
- **(deviation)** plans/03 §5 and plans/12 §1 place harvests under `reference/harvest/<os>/<browser>/<version>/`, with one file per area plus `manifest.json`. The code keeps harvests under `research/` because the data pipeline reads only research records, and it keys directories by major version. This ADR proposes to keep the research-record format, and to move to the plan's layout with a manifest once renders (binary, Git LFS) are harvested (open question 1).
- **Repeatability.** A repeat on the same host and browser version writes the same bytes, apart from `generated` and `date` on another day (plans/12 §1 acceptance). Both runners meet this today.

### 4. From harvest to part: diff, cross-check, review, merge
1. **Register.** A harvest file enters the pipeline only when an `observed` record in research/os/harvest-status.json cites it (`harvestFilesOf`).
2. **Normalise and cross-check.** Collectors turn harvested values into records. Where a second source exists (for example the browser-source font defaults), the cross-check records `agree` or `conflict` (`crosscheck.ts`).
3. **Diff.** `devicelab harvest diff <browser> <N-1> <N> --os <build>` compares two harvest records of the same OS build field by field and lists added, removed and changed values. Each changed value becomes a review item. **Not implemented:** today a re-run shows up only as changed generated parts (`generate --check`), and `devicelab profile diff` (`packages/profiles/src/diff.ts`) compares resolved profiles, not harvests.
4. **Review.** Every harvested record enters the review queue as `pending`. Only a named person approves, corrects or rejects it (`review.ts`; research/decisions.md D-004 keeps `approved` for the human track owner).
5. **Merge.** The plan requires approval before a value reaches a part (plans/12 §1). **(deviation)** `generate.ts` merges with `requireApproved: false`, so unreviewed harvested values reach parts, which are marked `meta.status: "preview"` and keep `review: draft` per value. Rejected records are never merged. This ADR proposes to keep preview parts while no reviewer has worked through the queue, and to require approval for any part marked `meta.reference: true` (open question 4).

### 5. When harvests run
- On every new browser version and OS build in the profile set, and nightly, on the reference host pool (plans/02, plans/08 "Schedules and gates"), scheduled through the grid (ADR 14). Freshness (`freshness.ts`) treats probe sources as `run-needed`, never as due by date.
- Until a pool exists, harvests are run by hand on the development host, and their results stay non-reference (§2).

### 6. Harvest, self-check and evidence are different outputs
- The **harvest** produces **data**: records that become part values, with `basis: measured` (ADR 10).
- The **self-check** and the GPU capture in a session produce **evidence** that the session delivers the profile (`verifiedBy: "probe"`, ADR 10). They do not write part data.
- **Community GPU captures** (`packages/submissions`) are a third source. They go through the same review queue, with their own consensus rules.

## Alternatives considered
- **Harvest on any available host and treat its values as reference.** Rejected. Native theme, fonts and text rasterisation depend on the OS build (plans/04 §15.1), and the development host's build (26300) is not an M1 build. Values from it stay labelled non-reference instead.
- **Infer missing harvest values from a neighbouring build or browser.** Rejected by D-003 ("no probe result is inferred"). `theme.match-os-build` warns instead of borrowing.
- **Harvest straight into parts, without a queue.** Simpler, but it breaks plans/12 §1 ("reviewed and approved before it reaches a part"). Changes between browser releases would also land unseen.
- **One monolithic probe for self-check and harvest** (plans/04 §14.4 "extends the self-check"). The read-back self-check runs in every session and must stay fast (≤ 150 ms quick, ≤ 1.5 s full). The harvest takes minutes and changes window state. The two share page code but are run separately.

## Consequences
- Every M1 theme part is `preview` with values `missing` (`needs-probe`) until reference hosts exist. The only measured theme part, `windows-11-26300-chromium`, is non-reference. R9.1 and R3.2 stay blocked (D-003).
- Windows Firefox has no gecko theme part (docs/OWNER-QUESTIONS.md item D.10). A Windows Firefox harvest needs a BiDi or Firefox-specific runner, because `run.mjs` uses CDP and `CSS.getPlatformFontsForNode`.
- Lite mode's `ThemeProvider` and `FontProvider` can read harvested parts now, but their output is only as good as a non-reference harvest until the pool exists.
- The reference pool needs, per OS build: one host per GPU vendor (×2 for redundancy, plans/08), a session user whose theme may be switched, and the pinned browsers (ADR 3). Its cost is an open item in PLAN.md "Open decisions".
- `devicelab harvest`, `devicelab harvest diff` and `devicelab data review` must be added to `@devicelab/cli`. Today the runners are research scripts, and the queue is the pipeline's own CLI.

## Open questions
1. **Location and layout.** (a) Keep `research/os/harvest/<os>/<browser>-<major>/` and `research/intl/` as research records (recommended until renders are harvested; then move to `reference/harvest/<os>/<browser>/<version>/` with `manifest.json`), or (b) move to the plan's layout now?
2. **Version granularity.** Key directories by major version, with the full version inside the record (recommended, as built), or by full version as plans/12 shows? A patch release that changes a value would then need a new major-level record revision.
3. **Contrast themes and other OS settings.** Allow the harvest to switch a dedicated session user's contrast theme and accent on reference hosts (recommended), or keep the emulated forced-colours palette and report contrast themes `unsupported`?
4. **Approval before merge.** Keep generating `preview` parts from unreviewed records, and require approval only for `meta.reference: true` parts (recommended), or enforce `requireApproved: true` everywhere as plans/12 §1 says, leaving parts empty until review?
5. **Headed or headless.** Run reference harvests headed (recommended: some values, such as overlay scrollbars and focus, can depend on a real window), or accept `headless=new` where a headed control run gave identical values, as on the development host?
6. **Package boundary.** Create `@devicelab/harvest` for the runners and pages, called by `devicelab harvest` (recommended, as plans/02 says), or keep the runners as research scripts and put only the diff in `@devicelab/data-pipeline`?
7. **Network-lab sweep.** Should the harvest store ClientHello, SETTINGS and QUIC captures per browser version (plans/11 §11.6), with ADRs 18 and 19 deciding the stacks that reproduce them (recommended), or should netlab keep hand-authored per-family expectations (`packages/netlab/src/browser-expectations.ts`)?
8. **Reference-host status of the development host.** Never (recommended: its OS build is not in the profile set), or accept it as the reference host for a `windows-11-26300` profile family if one is added?
