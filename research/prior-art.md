# Prior art: reused code and tools (R6, first pass 2026-12-20)

Machine-readable record: `research/components/prior-art.json` (schema `research/schemas/prior-art.schema.json`), produced by `tools/collectors/prior-art/index.mjs`. Each project is pinned to its latest release tag, with the tag's peeled commit read by `git ls-remote` on 2026-12-20. Projects without release tags are pinned to a commit, and the record says why. The licence record is the licence file found at that revision (path plus SHA-256), the SPDX identifier detected from its text, and the licence the package manifest declares, where there is one. All entries are `review: draft`.

## Pinned revisions and licences

| Project | What devicelab takes | Pinned revision | Licence file at that revision | Licence (detected / declared) |
|---|---|---|---|---|
| jsdom | DOM foundation | `v31.3.0` @ `9ee247c02ae6` | `LICENSE.txt` | MIT / MIT |
| whatwg-url | URL Standard implementation | `v17.3.2` @ `b6011c512d2c` | `LICENSE.txt` | MIT / MIT |
| webidl-conversions | Web IDL conversions | `v8.0.1` @ `1c40227f0875` | `LICENSE.md` | **BSD-2-Clause** / BSD-2-Clause |
| Servo | Pattern for integrating the style system | `v0.9.0` @ `d3c09dcb1e33` | `LICENSE` | MPL-2.0 / MPL-2.0 |
| Stylo (servo/stylo) | Style engine crates | `v0.26.0` @ `f8f9c17694db` | none at the repository root | — / MPL-2.0 (`style/Cargo.toml`) |
| Blitz | Pattern for Stylo + Taffy integration | `v0.3.0-beta.6` @ `1c447cb07a60` (latest tag is a pre-release) | `LICENSE-MIT`, `LICENSE-APACHE` | MIT + Apache-2.0 / `MIT OR Apache-2.0` |
| Taffy | Flex, grid and block layout | `v0.17.0` @ `c74da34971bf` | `LICENSE` | MIT / MIT |
| web-platform-tests | Tests, manifest, testharness.js | `epochs/weekly` @ `c154e12b61df` | `LICENSE.md` | BSD-3-Clause (W3C 3-clause BSD) |
| wptrunner | Test harness (in wpt, under `tools/wptrunner`) | same commit as wpt | `LICENSE.md` (repository) | BSD-3-Clause / **`MPL 2.0` in `tools/wptrunner/setup.py`**: conflict, see below |
| Chromium test server | Scenario designs | `159.0.8154.112` @ `320e043c2711` | `LICENSE` | BSD-3-Clause |
| badssl.com | TLS failure scenarios | HEAD @ `bfc80f7c2bf0` (no tags) | `LICENSE` | Apache-2.0 |
| h2spec | HTTP/2 conformance checks | `v2.6.0` @ `70ac22940108` | `LICENSE` | MIT |
| QUIC interop runner | QUIC test-case designs | HEAD @ `1458e18e271c` (no tags) | `LICENSE.md` | Apache-2.0 |
| testssl.sh | Lab TLS self-scans (run as a separate process) | `v3.2.5` @ `4f17be931a9d` (latest stable; `v3.3dev` snapshots exist) | `LICENSE` | GPL-2.0 |
| qlog | Event schema for QUIC/H3 traces | `draft-ietf-quic-qlog-main-schema-16` @ `2277cf272b76` | `LICENSE.md` defers to `CONTRIBUTING.md` | IETF Trust Legal Provisions (BCP 78/79; code components under Simplified BSD) |
| qvis | QUIC trace visualisation | HEAD @ `3db6acf239a1` (no tags) | `LICENSE` | MIT |
| Android Emulator | Android device sessions | SDK package `emulator` 37.3.10 (stable channel-0) | source `platform/external/qemu` @ `ae9d18d2b626` (`emu-master-dev`): `COPYING`, `LICENSE` | Binary: `android-sdk-license`; source: **GPL-2.0** (QEMU) |
| iOS Simulator | iOS device sessions | Xcode 27.3 (27C47), iOS SDK 27.3 (24C60), released 2026-12-14 (from xcodereleases.com) | n/a (closed source) | Xcode and Apple SDKs Agreement |

### Corrections to the plan's table
- **webidl-conversions is BSD-2-Clause, not MIT.** Its `LICENSE.md` and `package.json` both say so. jsdom and whatwg-url are MIT.
- **The Android Emulator is not Apache-2.0.** The binary ships under the Android SDK licence (`uses-license ref="android-sdk-license"` in `repository2-1.xml`). Its source, `platform/external/qemu`, is QEMU-based: `COPYING` is GPL-2.0, and `LICENSE` says "QEMU as a whole is released under the GNU General Public License, version 2". Treat it like testssl.sh: run it as a separate tool and never link it.
- **The Chromium Python test server is gone.** At `159.0.8154.112`, `net/tools/testserver/testserver.py` and `net/test/spawned_test_server/spawned_test_server.h` return 404, and `net/test/embedded_test_server/embedded_test_server.h` exists. The successor to take scenario designs from is `EmbeddedTestServer`.
- **wptrunner's licence is unclear.** There is no `tools/wptrunner/LICENSE`. The repository's `LICENSE.md` is BSD-3-Clause, but `tools/wptrunner/setup.py` still declares `license='MPL 2.0'`. Both are compatible with devicelab's use, but the conflict should go to upstream before `third_party/` records a single licence.
- **Stylo has no root licence file.** The MPL-2.0 declaration comes from `style/Cargo.toml`. The per-file MPL headers were not checked file by file.

## Published test-suite results

### web-platform-tests on wpt.fyi (aligned master run, wpt `378208ebc4`, started 2026-12-18)
The figures are raw subtest counts from each run's `summary_v2.json.gz`. Each test adds `[passed, total]`. This is **not** wpt.fyi's normalised per-test score: very large tests (for example `encoding/`) dominate the totals, so compare the per-directory rates instead.

| Product | Version | Tests | Tests fully passing | Subtest pass rate | css/ | html/ | dom/ |
|---|---|---|---|---|---|---|---|
| Chrome | 159.0.8154.112 | 129,898 | 88,232 | 97.17 % | 93.21 % | 96.21 % | 99.28 % |
| Firefox | 163.0b5 (the `master` label picks the newest Firefox run, a beta) | 129,898 | 83,792 | 95.47 % | 86.33 % | 93.72 % | 97.13 % |
| Ladybird | 1.0-8fef7d87513 | 129,133 | 81,799 | 96.92 % | 93.57 % | 94.69 % | 97.25 % |
| Servo | 0.9.0-e6a7c8e27 | 129,133 | 73,437 | 90.89 % | 57.12 % | 89.03 % | 96.74 % |

Per-directory figures for fetch/, url/, encoding/, xhr/, webidl/, webgpu/ and webcodecs/ are in the JSON. Servo's weak css/ score matters for ADR 4. devicelab takes Stylo, the style engine, not Servo's layout. Servo's css/ results measure both together, so they don't isolate Stylo.

### jsdom's own WPT runner (`test/web-platform-tests/to-run.yaml` at v31.3.0)
jsdom runs only the 177 WPT directories listed in `to-run.yaml`. Every test in those directories is expected to pass unless an entry marks it otherwise. Expectation entries at this tag: 1,730 `fail`, 285 `skip-times-out`, 243 `skip-fails-slowly`, 47 `skip-passes-slowly`, 33 `skip-without-canvas`, 28 `fail-with-canvas`, 6 `fail-node`, 5 `skip-flaky`, 4 `fail-without-canvas` and 1 `skip-node`. An entry can be a glob or a whole file, so these counts are not test counts. The full list of directories is in the JSON.

## What this feeds
- ADR 1 (DOM foundation): jsdom, whatwg-url and webidl-conversions at the pins above. They are MIT and BSD-2-Clause, so the attribution files are needed.
- ADR 4 (lite style and layout): Stylo v0.26.0 (MPL-2.0, file-level copyleft) and Taffy v0.17.0 (MIT). Blitz is a pattern only: its latest tag is a beta.
- ADR 7 and 11 (network lab, validation): wpt at a weekly epoch, h2spec, the QUIC interop runner's designs, badssl.com scenarios, and `EmbeddedTestServer` designs. testssl.sh (GPL-2.0) and the Android Emulator (GPL-2.0 source) run only as separate processes.
- iOS Simulator: Apple's agreement restricts use to Apple-branded hardware. The device grid's macOS hosts carry this.

## Left for the living-track re-run
- Re-pin on each upstream release. The collector re-runs unchanged.
- Confirm the Xcode version against Apple's own release notes. xcodereleases.com is a third-party index.
- Read the per-file licence headers in servo/stylo and the licences of wptrunner's vendored dependencies.
- Pin the Android Emulator's source revision to the exact build. The manifest publishes no build-to-commit mapping, so this pass records the `emu-master-dev` head instead.
