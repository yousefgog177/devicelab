# Reports

The first parity and accuracy reports (PLAN.md M3) and the capability matrix (PLAN.md M4). Each folder has a summary (`README.md`) and one JSON file per profile.

- [parity/](parity/README.md): lite mode against full mode on the same profile (docs/adr/0006-parity-score-and-parity-bar.md). Two runs: full mode on the installed Microsoft Edge (`parity/edge/`) and full mode on the test suite's fake browser process (`parity/fake-browser/`).
- [accuracy/](accuracy/README.md): profiles and devicelab sessions against real hardware (docs/adr/0005-accuracy-score-definition.md), from the GPU dataset captures in research/gpu-dataset.
- [wpt/](wpt/README.md): web-platform-tests agreement between lite mode and full mode on real Edge, on a subset at a pinned revision (dom/, domparsing/, encoding/, html/dom/, html/syntax/, webidl/; plans/08 conformance suites). Latest run: 85.5% of 149,055 compared subtests agree; the dom/ and webidl/ tests of the first runs stay at about 98%. The parity report evaluates ADR 6's parity-bar conditions from it.
- [capability-matrix/](capability-matrix/README.md): per profile and engine, which report fields devicelab delivers and at what status (`exact`, `close`, `reported`, `approximate`, `simulated`, `unsupported`; docs/adr/0010-applied-report-statuses-mechanisms-evidence.md), with the reason codes, per-area counts and top reasons (plans/08 "The capability matrix"). Columns: full mode planned (dry runs, so planned and not verified), lite sessions, and full-mode sessions on the installed Microsoft Edge for the Edge profiles.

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
```

`devicelab report parity` launches each profile twice in full mode (each launch gets a fresh temporary user-data-dir, removed afterwards) and once in lite mode. `devicelab report matrix` plans each profile in full mode without a browser, opens it in lite mode in-process, and with `--executable-path` runs one full-mode session per profile of `--browser` the same way (`--reports <dir>` adds saved applied reports of real-browser sessions instead). All three commands rewrite their folder and summary. No machine names, user names or paths are written: every string is checked before it is saved.
