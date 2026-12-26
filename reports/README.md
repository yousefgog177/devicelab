# Reports

The first parity and accuracy reports (PLAN.md M3) and the capability matrix (PLAN.md M4). Each folder has a summary (`README.md`) and one JSON file per profile.

- [parity/](parity/README.md): lite mode against full mode on the same profile (docs/adr/0006-parity-score-and-parity-bar.md). Two runs: full mode on the installed Microsoft Edge (`parity/edge/`) and full mode on the test suite's fake browser process (`parity/fake-browser/`).
- [accuracy/](accuracy/README.md): profiles and devicelab sessions against real hardware (docs/adr/0005-accuracy-score-definition.md), from the GPU dataset captures in research/gpu-dataset.
- [wpt/](wpt/README.md): web-platform-tests agreement between lite mode and full mode on real Edge, on a subset at a pinned revision (dom/, domparsing/, encoding/, html/dom/, html/syntax/, webidl/; plans/08 conformance suites). Latest run: 88.1% of 149,055 compared subtests agree (encoding/ 99.7%); the dom/ and webidl/ tests of the first runs stay at about 98%. The parity report evaluates ADR 6's parity-bar conditions from it.
- [capability-matrix/](capability-matrix/README.md): per profile and engine, which report fields devicelab delivers and at what status (`exact`, `close`, `reported`, `approximate`, `simulated`, `unsupported`; docs/adr/0010-applied-report-statuses-mechanisms-evidence.md), with the reason codes, per-area counts and top reasons (plans/08 "The capability matrix"). Columns: full mode planned (dry runs, so planned and not verified), lite sessions, and full-mode sessions on the installed Microsoft Edge for the Edge profiles.
- [dashboard/](#dashboard): a static HTML dashboard generated from the JSON reports above, and [history.json](history.json), their headline numbers per regeneration.

Neither score is publishable yet: most areas have no input, and each summary says which areas are measured, on what, and which are not.

## Regenerating

```sh
# accuracy (reads research/gpu-dataset)
devicelab report accuracy

# parity with full mode on a real browser: the Edge profiles on the installed Edge
devicelab report parity --browser edge --executable-path "<path to msedge.exe>"

# capability matrix: every composed profile except the base profiles, full mode planned and lite,
# plus full-mode sessions on the installed Edge for the Edge profiles (leave out the last two flags for no sessions)
devicelab report matrix --executable-path "<path to msedge.exe>" --browser edge

# parity with full mode on the fake browser process (test code, so through the test suite), and accuracy
DEVICELAB_WRITE_REPORTS=1 pnpm --filter @devicelab/cli exec vitest run test/report.test.ts -t regenerates

# the dashboard and history.json, from the JSON above (no browser); run it last
devicelab report dashboard
```

`devicelab report parity` launches each profile twice in full mode (each launch gets a fresh temporary user-data-dir, removed afterwards) and once in lite mode. `devicelab report matrix` plans each profile in full mode without a browser, opens it in lite mode in-process, and with `--executable-path` runs one full-mode session per profile of `--browser` the same way (`--reports <dir>` adds saved applied reports of real-browser sessions instead). All three commands rewrite their folder and summary. No machine names, user names or paths are written: every string is checked before it is saved.

## Dashboard

`reports/dashboard/` is a static site generated from the JSON reports in this folder by `devicelab report dashboard` (`generateDashboard` in `packages/validate`): plain HTML and CSS, no external assets, and a few lines of inline script that sort the tables when a column header is clicked.

- `index.html`, the overview: the trend (below), and per profile the parity partial score and the areas it measures, the parity-bar conditions with their status, the accuracy scores where evidence exists, the WPT agreement per included directory against its floor, and the capability-matrix status counts per engine.
- `profile-<id>.html`, one per profile: the area sub-scores, the parity-bar conditions with their notes, the failing checks with their reasons, the accuracy evaluations and failures, and the capability-matrix cells with the top reason codes.

Every number links to the JSON file it comes from (the link's title names the field). The pages repeat the words of the summaries above on what is partial or not measured: partial scores are indicators over the measured areas only, a null score means not measured, and planned matrix columns are planned, not verified.

**History.** Each regeneration appends one line to [history.json](history.json): the date, the git commit checked out (short hash; `--commit` sets it, null when there is no git), and the headline numbers per report (per parity run: profiles, mean, lowest and highest partial score, checks, failed, the most bar conditions met; accuracy: profiles scored and per evaluation the mean partial score; WPT: generated date, revision, subtests, agreement; capability matrix: status counts per engine). An entry with the same date and commit as the last one replaces it; `--without-history` leaves the file as it is. The overview shows the series as a table with inline SVG sparklines. The commit is the one checked out when the dashboard was regenerated, which may be the commit before the regenerated reports are committed.

**Viewing it.** GitHub shows the HTML files of a repository as source, not as pages. Open `reports/dashboard/index.html` from a local clone in a browser (the links to the JSON files and the profile pages are relative, so they work from the file system). Serving it on GitHub Pages is possible later and is an owner decision; nothing in the pages depends on a server.
