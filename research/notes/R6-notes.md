# R6 notes (first pass, 2026-12-20)

## What was searched
- `git ls-remote --tags` on every GitHub project, keeping the peeled commit of annotated tags and choosing the highest version-sorted tag that matches each project's release pattern. wpt uses the `refs/heads/epochs/weekly` commit, because it tags every merged PR (`merge_pr_*`). badssl.com, the QUIC interop runner and qvis have no tags, so their HEAD commit is pinned. testssl.sh uses the latest stable `v3.2.5`; the newer tags are `v3.3dev-snapshot-*`. Blitz's latest tag is the pre-release `v0.3.0-beta.6`. qlog uses the latest `draft-ietf-quic-qlog-main-schema-*` tag (16).
- Licence files at each pinned commit, from raw.githubusercontent.com: candidate paths in order, with an SPDX guess from the text and the manifest's declared licence (`package.json`, `Cargo.toml`, `setup.py`).
- Chromium: the tag commit `320e043c2711` and the paths of the test servers at 159.0.8154.112.
- Android Emulator: `https://dl.google.com/android/repository/repository2-1.xml`, the `emulator` package on channel-0, which is 37.3.10 with licence `android-sdk-license`; channel-2 has 37.4.4 under `android-sdk-preview-license`. The source licence comes from `android.googlesource.com/platform/external/qemu` `COPYING` and `LICENSE` at the `emu-master-dev` head `ae9d18d2b626`.
- iOS Simulator: `https://xcodereleases.com/data.json` (third party), giving Xcode 27.3 (27C47) released 2026-12-14. The licence is the Xcode and Apple SDKs Agreement, `https://www.apple.com/legal/sla/docs/xcode.pdf`, which is cited but was not downloaded.
- wpt.fyi: `api/runs?label=master&product=servo&product=ladybird&product=chrome&product=firefox&max-count=1&aligned`, then each run's `summary_v2.json.gz`, about 14 MB each. They are stored in `.cache/sources/prior-art/<wpt sha>/`.
- jsdom `test/web-platform-tests/to-run.yaml` at v31.3.0.

## Findings
- webidl-conversions is BSD-2-Clause; the plan table says MIT.
- The Android Emulator's source is GPL-2.0 (QEMU) and its binary is under the Android SDK licence. The plan table says Apache-2.0.
- The Chromium Python test server (`net/tools/testserver/testserver.py`) and `spawned_test_server` no longer exist at 159. `net/test/embedded_test_server/` is the successor.
- wptrunner: `tools/wptrunner/setup.py` declares `MPL 2.0`, but the repository's `LICENSE.md` is BSD-3-Clause and there is no `tools/wptrunner/LICENSE`. Recorded as a conflict.
- servo/stylo has no root licence file. `style/Cargo.toml` declares MPL-2.0.
- qlog's `LICENSE.md` points to `CONTRIBUTING.md`: BCP 78/79 and the IETF Trust Legal Provisions.
- WPT aligned run at wpt `378208ebc4`: raw subtest pass rate is Chrome 159 97.2 %, Ladybird 96.9 %, Firefox 163.0b5 95.5 % and Servo 0.9.0 90.9 %. For css/ the rates are Servo 57.1 %, Firefox 86.3 %, Chrome 93.2 % and Ladybird 93.6 %.

## Assumptions
- The SPDX detection is a heuristic on the licence text (for example "Permission is hereby granted, free of charge" means MIT). The licence file's hash is stored so a reviewer can check the file.
- The wpt.fyi `master` label for Firefox returns the newest Firefox run, a beta (163.0b5), not the M1 Firefox 162. Stable-channel runs exist under `label=stable` and should be added in the re-run.
- The subtest totals are raw sums, not wpt.fyi's normalised scores.

## Blocked / left
- Apple's Xcode release notes were not fetched, because the page is rendered with JavaScript. The version comes from a third-party index.
- The Android Emulator's per-build source commit is not published in the manifest.
- Per-file licence headers (Stylo) and vendored third-party licences were not checked.
