# Reports

The first parity and accuracy reports (PLAN.md M3). Each folder has a summary (`README.md`) and one JSON file per profile.

- [parity/](parity/README.md): lite mode against full mode on the same profile (docs/adr/0006-parity-score-and-parity-bar.md). Two runs: full mode on the installed Microsoft Edge (`parity/edge/`) and full mode on the test suite's fake browser process (`parity/fake-browser/`).
- [accuracy/](accuracy/README.md): profiles and devicelab sessions against real hardware (docs/adr/0005-accuracy-score-definition.md), from the GPU dataset captures in research/gpu-dataset.

Neither score is publishable yet: most areas have no input, and each summary says which areas are measured, on what, and which are not.

## Regenerating

```sh
# accuracy (reads research/gpu-dataset)
devicelab report accuracy

# parity with full mode on a real browser: the Edge profiles on the installed Edge
devicelab report parity --browser edge --executable-path "<path to msedge.exe>"

# parity with full mode on the fake browser process (test code, so through the test suite), and accuracy
DEVICELAB_WRITE_REPORTS=1 pnpm --filter @devicelab/cli exec vitest run test/report.test.ts -t regenerates
```

`devicelab report parity` launches each profile twice in full mode (each launch gets a fresh temporary user-data-dir, removed afterwards) and once in lite mode. Both commands rewrite their folder and summary. No machine names, user names or paths are written: every string is checked before it is saved.
