# Where the work paused (2026-12-25, about 07:15)

Nothing from this work is running: no build, no test browsers, no agents, no keep-awake helper.

**Checks at pause time:**
- `pnpm turbo run build test typecheck`: 38/38 tasks pass (13 packages).
- `biome check .`: clean (346 files).
- `node tools/collectors/gpu-dataset/validate.mjs`: every record and capture ok.
- `check-capture` on the reference captures: Edge passes. Brave is marked browser-modified, because its privacy protection changes values.

**Renamed to devicelab (2026-12-25, about 07:20).** Packages are now `@devicelab/*`, the CLI command is `devicelab`, and the Chromium switch is `--devicelab-profile`. Unchanged:
- the folder on disk (still `tmp\envbuild`);
- measured captures, which keep the old names as evidence, and the readers accept both;
- `research/decisions.md`, `exit-checks.json` and `pins.json`.

A backup taken before the rename is at `C:\Users\PC\AppData\Local\Temp\claude\s\630711942025\scratchpad\envbuild-before-rename.tgz`. **The Chromium build predates the rename:** re-apply the patches and rebuild before launching it through devicelab (`research/gpu-dataset/chromium-patches/README.md`).

**One thing to do by hand:** if the GPU clocks are still locked from the reference capture, run `nvidia-smi --reset-gpu-clocks` in an administrator prompt.

## State

| Area | State |
|---|---|
| GPU dataset (`research/gpu-dataset/`) | Phase 0 plan with owner decisions (§8.1). The RTX 5070 Ti record is now **measured-reference** (293 measured + 21 public fields, from 3 identical Edge runs). The pilot is kept as history. The 5080 / 5070 / 5060 Ti records are inferred from the reference, with regenerated parts. Capture kit 0.2.4 / 0.3.0 adds enforcement probes, canvas2d-text and DOM scenes. Tools: checker, compare, list evaluator, part generator |
| Compare | The Edge reference captures compared against the reference record give **PASS** with nothing missing: A 145/145, C 5/5, E 5/5, B 23/23, render 16/16. Compared against the RTX 5080 profile, only the 3 identity fields differ, as expected |
| Chromium 159.0.8154.112 (`C:\src\chromium\src`) | Built with GPU patches **0001–0009** (uncommitted, branch `envbuild-gpu`). With an RTX 5080 profile on the RTX 5070 Ti host: identity and caps 144/144, decisions 4/4, video 3/3, numerics 23/23, **PASS**. **Enforcement probes: 75/75** (the browser refuses values above the profile, not only reports them) |
| TypeScript packages (`packages/`) | schema, profiles, rules, graphics, full, validate, data-pipeline, devicelab, cli, submissions, plus new: **instrumentation**, **perf**, **netlab** |
| ADRs (`docs/adr/`) | 0001, 0002, 0003, 0005, 0006, 0008, 0010, 0015 accepted. **0004, 0007, 0009 proposed** (new). 17 and 20 are out of scope; 21 is not drafted |
| CI | `.github/workflows/ci.yml` (not pushed; nothing is committed) |

## Done overnight (2026-12-25)

- **Dataset:**
  - The reference record was rebuilt and the inference re-anchored on it.
  - The Brave checker now marks Brave captures browser-modified.
  - Compare reads kit 0.2 per-range numerics and variant scenes, in both `compare.mjs` and `packages/validate`.
  - DOM render keys are compared.
  - A scenes-only capture compared against a full record now passes: probe fields are "not comparable" instead of missing, and all 78 DOM render keys match.
  - Accuracy scores leave inferred fields out by default (ADR 5 A1).
- **Kit:**
  - 0.2.3 adds enforcement probes and 0.2.4 adds canvas2d-text.
  - Submit page with consent, contributor key and the hosted (`https-hosted`) origin.
- **schema / rules / profiles:**
  - Schema fields for fonts and theme parts.
  - Rules for CPU, fonts and theme.
  - fonts.* counts as OS-level in the provenance rule, so the full example profile passes with no waivers.
  - Cold profile resolve is about 35% faster (Zod's first-use compile skipped; no locale sort while indexing). There is a benchmark script: `pnpm --filter @devicelab/profiles bench-cold`.
  - The rules provenance lookup now goes straight to each parent path, instead of scanning every key of a part's provenance map on each lookup.
  - `theme.match-family` is an error again, as plans/03 §6 asks. The profiles matrix test now gives its Firefox entry a gecko theme.
- **full:**
  - Chromium sessions run on @devicelab/instrumentation.
  - Commands are applied to pages, out-of-process iframes and workers before they start.
  - The probe runs in an isolated world.
  - Per-target init results appear in `report.init`. A browser command that fails no longer stops the session; it lowers that entry's status in the report instead.
  - Firefox planning code (not a working session yet).
  - The perf plan is part of `launch()`.
- **perf:**
  - Resource plans: cores, memory, CPU throttle, and a GPU clock lock that is marked "needs admin, not executed".
  - Predicted performance for inferred GPUs, labelled `predicted`.
  - Bootstrap 95% intervals.
  - Frequency-cap planning on Windows (powercfg) and Linux (cpufreq).
- **netlab:** 10 network scenarios with a temporary test CA; all 28 expectations pass.
- **cli:**
  - `devicelab perf plan`, `devicelab netlab list` and `devicelab netlab run`.
  - `devicelab compare` with the full reference record.
- **data-pipeline:** `ReviewQueue.remove()`.
- **Tests:** Vitest integration.
- **Plans:** ADRs 4, 7 and 9 drafted.

## When you resume, in this order

1. **Read the new items in `docs/OWNER-QUESTIONS.md`** (12–17). Leave them blank to get the defaults.
2. **Next big item** (owner decision 11):
   - finish the submission service for public use: real minisign key, hosting, legal text;
   - then the lite-engine spike (plans/05; ADR 4 has questions about the Rust install and the spike drive).
3. **Follow-ups:**
   - **validate:** adopt the schema's `Basis` and `Fidelity` types.
   - **Windows:** map DXGI driver versions to the Vulkan driver version.
   - **Profile resolve speed:** final validation re-checks the 180 KB GPU section, and `@devicelab/schema` takes about 170 ms to load. Both changes belong to the schema package.
   - **perf, hybrid CPUs:** the powercfg GUIDs were checked on this PC, and the processor-subgroup GUID was wrong and is fixed. On a hybrid CPU, Windows has separate maximum-frequency and maximum-state settings per efficiency class (`…c25e101`, `…5935ed` for class 1). The planner sets only the base settings, so on P/E CPUs the cap may not reach every core type. Set the class-1 settings too, and verify on this host.
   - **full:** pass a per-version list of available CDP commands to `planInit` once one is generated.
   - Image fixture scenes and the evidence store (ADR 10).

## Useful commands

```bash
export PATH="/c/Users/PC/Desktop/tmp/envbuild/.tools/bin:$PATH" COREPACK_ENABLE_DOWNLOAD_PROMPT=0
pnpm turbo run build test typecheck          # whole repo
node packages/cli/dist/bin.js gpu info example-win11-edge-rtx5070ti-1440p
node packages/cli/dist/bin.js compare research/gpu-dataset/reference/captures --profile example-win11-edge-rtx5070ti-1440p
node packages/cli/dist/bin.js perf plan example-win11-edge-rtx5070ti-1440p-full
node packages/cli/dist/bin.js netlab list
```

| Task | Command |
|---|---|
| Rebuild Chromium (low priority, keeps the PC awake) | `C:\src\scripts\build-start.cmd` |
| Build status | `C:\src\scripts\build-status.cmd` |
| Pause the build | `C:\src\scripts\build-pause.cmd` |
