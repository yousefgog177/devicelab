<div align="center">

# devicelab

**Describe a browser environment in one profile file. Launch it, test against it, and measure how close it is to the real device.**

![Status: not ready for use](https://img.shields.io/badge/status-not%20ready%20for%20use-red)
![Version](https://img.shields.io/badge/version-0.0.0-lightgrey)
![Progress to v1.0](https://img.shields.io/badge/progress%20to%20v1.0-~43%25-orange)
![v1.0 estimate](https://img.shields.io/badge/v1.0%20estimate-Apr%E2%80%93May%202027-yellow)
![Tests](https://img.shields.io/badge/tests-1772%20passing-brightgreen)
![Node](https://img.shields.io/badge/node-%3E%3D24-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9%20strict-3178C6?logo=typescript&logoColor=white)
![pnpm](https://img.shields.io/badge/pnpm-workspace-F69220?logo=pnpm&logoColor=white)
[![Licence: Apache-2.0](https://img.shields.io/badge/licence-Apache--2.0-blue)](LICENSE)

[What it is](#what-it-is) ·
[Progress](#progress) ·
[Timeline](#estimated-timeline) ·
[What works today](#what-works-today) ·
[Packages](#packages) ·
[Build from source](#build-from-source) ·
[Roadmap](#roadmap) ·
[Licence](#licence)

</div>

> [!WARNING]
> **devicelab is not ready for use.** It is under active development. APIs, the profile format and the data change without notice, and nothing is published to npm yet. Use it to follow the work or to contribute, not in your own tests. This notice stays until v1.0.

---

## What it is

devicelab is a **device-profile emulator for testing web apps**. One JSON profile describes a whole environment:

| | |
|---|---|
| **Browser** | name and exact version (Chrome, Edge, Brave, Firefox, …) |
| **OS** | Windows, Linux, macOS, with build numbers |
| **Hardware** | CPU cores and speed, memory, **GPU model**, display size and scale |
| **Look and feel** | fonts, native theme, colour scheme, locale, time zone |
| **Network** | TLS, HTTP/2, HTTP/3, latency and bandwidth shaping |

devicelab launches that environment, applies the profile through the browser's own mechanisms, and writes an **applied report**. For every value, the report says how faithfully it was applied and what evidence backs that.

### Why

Teams can't buy every GPU, laptop and OS combination their users have. devicelab lets one machine reproduce many of them, and it tells you honestly how close each run is to the real device.

### Two engines, one profile

- **Full mode** (the reference): real browser binaries pinned to the profile's version. This includes devicelab's own Chromium build, which reads the whole profile natively.
- **Lite mode** (the long-term goal): a browser environment inside Node.js with a real CSS engine, layout and painting. It starts in milliseconds and needs no browser download.

Both engines share the same `launch()` API and the same report, so a test switches engines by changing one option.

### Principles

- **Sourced data:** every profile value records where it came from: **measured** on real hardware, **public** (vendor specs, browser sources), or **inferred**. Inferred values are always labelled as predicted, never as measured.
- **Measured accuracy:** a value is marked `exact` only when a probe confirms it. The other levels are `close`, `reported`, `approximate`, `simulated` and `unsupported`.
- **Consistency:** a rules engine rejects profiles whose values contradict each other, such as a GPU that the profile's OS or browser can't have.
- **For testing only:** devicelab is for testing your own apps. Hiding automation or getting past bot, fraud or fingerprinting detection is out of scope, and devicelab doesn't implement it.

---

## Progress

> Updated 2026-12-26. The percentages are the maintainers' estimates against [`PLAN.md`](PLAN.md); they are not measured.

### Overall

| Scope | Progress |
|---|---|
| **v1.0** (milestones M0–M4) | `█████████░░░░░░░░░░░` **~43%** |
| **The full vision** (v1.0 plus lite phases L4–L6) | `████░░░░░░░░░░░░░░░░` **~21%** |

### Estimated timeline

> The maintainers' own estimate from the observed pace, not from the plan's original calendar. Reviewed as work lands.

**How fast it goes:**
- A well-scoped task takes about 20–30 minutes, and about 8–10 fit in a working day.
- One such day moved v1.0 from about 20% to 26%.

**Why the rest is slower per point:**
- The remaining work includes the hardest parts: the lite engine's CSS, layout and painting in Rust, measured against real Chrome. Those cost about 3–4 times more per point.
- It also includes large downloads (Rust toolchain, test suites).
- And outside dependencies: community GPU data, a macOS host for Safari and hosting.

| Stage | Estimate |
|---|---|
| **M1** finished | first week of January 2027 |
| **M2** finished (Safari later: it needs a macOS host) | late January 2027 |
| **Lite L2**: CSS cascade, every layout mode, text | February – mid March 2027 |
| **Lite L3**, network lab v2, spec test runners, scores, docs | mid March – April 2027 |
| **v1.0** code-complete | **about April 2027** |
| **v1.0 release** with real-device validation at scale | **April – May 2027**, depending on community data |
| **Full vision** (lite phases L4–L6) | second half of 2027 |

**Range:** 3–5 months to v1.0.
- **Faster** if the lite-engine spike works first time.
- **Slower** if the engine base in ADR 4 fails, or downloads are limited.

### By milestone

| Milestone | Scope | Progress |
|---|---|---|
| **M0** | Research, architecture, repo skeleton, CI, lite-engine spike | `█████████████░░░░░░░` 65% |
| **M1** | Profile schema, rules, profiles, full mode for Chrome and Edge, instrumentation, resource limits | `███████████████████░` 95% |
| **M2** | More browsers, graphics emulation, CPU calibration, network lab v1, harvest probe, browser settings and simulated devices, lite phase L1 | `███████████████░░░░░` 75% |
| **M3** | Lite CSS and layout, network lab v2, spec test runners, first scores | `████░░░░░░░░░░░░░░░░` 22% |
| **M4** | Lite painting and graphics, real-device validation at scale, docs, **v1.0** | `██░░░░░░░░░░░░░░░░░░` 12% |

### By area

| Area | Progress | State |
|---|---|---|
| Research and specifications | `█████████████████░░░` 85% | 12 sub-plans; research tracks and data collectors in `research/` and `tools/collectors/` |
| Architecture decisions (ADRs) | `█████████░░░░░░░░░░░` 45% | 8 accepted, 3 proposed |
| Profile schema, parts and rules | `███████████████████░` 97% | Schema, composition, matrices, 72 consistency rules ([coverage](packages/rules/RULES.md)); channel aliases resolve to pinned versions; authoring commands (`profile lint|new|diff|export`, `part new`); 26 Windows and 4 Linux device profiles validated |
| **GPU emulation** | `████████████████░░░░` **80%** | Patched Chromium reports a different GPU, refuses values above its limits and matches the profile on every captured field; stock browsers get the profile's WebGL, WebGPU and video values in real sessions, clamped to the host; NVIDIA RTX 50, Intel and AMD parts ([details](#gpu-emulation)) |
| Full mode: Chrome and Edge | `█████████████████░░░` 85% | `launch()` end to end on real Edge and the patched Chromium; devices (geolocation, sensors, battery, gamepads), keyboard layouts, settings and network profiles applied and read back; browser contexts; runtime changes with `env.update()` |
| Full mode: other browsers | `█████░░░░░░░░░░░░░░░` 25% | Brave end to end; Firefox browser part and launch planning (a WebDriver BiDi session is next); WebKit planned |
| Performance shaping | `██████████████░░░░░░` 70% | Resource limits applied and verified on Windows (job object, browser started inside it) and Linux (cgroup v2 scope); CPU calibration with confidence intervals; frequency caps for hybrid CPUs |
| Network lab | `███████████░░░░░░░░░` 55% | 22 TLS, HTTP, fault and shaping scenarios in 7 packs, verified in real Edge (44/44); HTTP/3, QUIC and ECH blocked on this platform |
| Validation and scores | `████████████░░░░░░░░` 62% | GPU compare; parity, accuracy, capability-matrix and web-platform-tests reports in [`reports/`](reports/) (lite vs Edge WPT agreement 94.7%); evidence store wired into `launch()` |
| Community data submissions | `██████████████░░░░░░` 70% | Capture kit, consent page, signed submissions, privacy checks, review commands, export and retention; runs locally; hosting, signing key and legal review pending |
| Developer experience (CLI, API, docs) | `███████████░░░░░░░░░` 55% | CLI for profiles, rules, parts, GPU, launch and capture, compare, perf, netlab, evidence and reports; [docs](docs/README.md): getting started, profiles, reports, CLI and error references; CI on Ubuntu and Windows |
| Lite engine | `██████░░░░░░░░░░░░░░` 28% | Phase L1 largely done: profile values in every window and frame, per-version gating, Date, virtual clock, `window.open`, scoped `fetch`; 94.7% web-platform-tests agreement with Edge on dom/ and webidl/; same `launch()` API and report as full mode |

Measured numbers (parity, accuracy, web-platform-tests, capability matrix) per profile, with their trend, are in the static [validation dashboard](reports/README.md#dashboard) (`reports/dashboard/`, regenerated with `devicelab report dashboard`).

---

## What works today

### GPU emulation

The GPU track is the furthest along.

- **A patched Chromium build (159).** It takes a GPU profile and reports that GPU through WebGL, WebGPU and `chrome://gpu`. It also *enforces* the profile's limits: a value the real card doesn't support is refused, not just reported differently.
- **A measured reference card.** The **NVIDIA RTX 5070 Ti** is captured on Windows 11 with locked clocks. 293 fields are measured, and three runs were identical in capabilities, numerics and pixels.
- **Inferred cards.** The RTX 5080, 5070 and 5060 Ti are built from the reference plus public specs. Every inferred value is labelled with a confidence and is never presented as measured.
- **Verified by comparison.** With an RTX 5080 profile on the RTX 5070 Ti machine, the patched browser passes the compare tool: identity and capabilities 144/144, numerics 23/23, enforcement probes 75/75.

Through `launch()`, a page in the patched browser with an RTX 5080 profile reads `NVIDIA GeForce RTX 5080 (0x00002C02)` as its WebGL renderer, and the report marks it `exact` with read-back evidence (and `predicted`, because the 5080 data is inferred).

The patched browser imitates the card's identity, its capability limits and the decisions it leads to. It can't make one GPU's raw speed or pixel output identical to another's. Those fields are labelled `approximate` or `predicted` in the report.

### Full mode on real browsers

- `launch()` opens a real browser (Edge 159, or the patched Chromium), applies the profile, reads the values back from the page and writes the applied report.
- On Edge, the page sees the profile's screen size and scale, locale, time zone, languages, CPU count, colour scheme and client hints. Every entry marked `exact` is confirmed by a value read back from the page.
- Geolocation, permissions and sensors come from the profile through the browser's own commands and are read back in a secure probe page. Absent sensors read back as absent, so the host's sensors don't leak through. Fake media devices are opt-in and marked `simulated`, never `exact`.
- With `perf: { apply: true }`, the browser runs inside a Windows Job Object limited to the profile's cores, memory and CPU rate. No admin rights are needed, and the limits are read back before they count as `exact`.
- Real-browser tests are opt-in: `DEVICELAB_E2E=1 pnpm --filter devicelab exec vitest run test/e2e-real-browsers.test.ts`.

### Lite mode (phase L1)

- `@devicelab/lite` builds a browser-like page inside Node.js (jsdom 31.3.0) from the same profile.
- Navigator, screen, `matchMedia`, Intl defaults and WebGL parameters come from the profile and match full mode and a real Edge capture. A warm session starts in 3–5 ms.
- Built-ins, interface members and `CSS.supports()` follow the compatibility data for the profile's browser version; `Date` follows the profile's time zone; `session.clock` is a virtual clock for timers and animation frames.
- It writes the same applied report: rendering, CSS layout and painting are honestly `unsupported` until phases L2–L3.

### Elsewhere

- **Profiles:** compose profiles from parts (browser, OS, CPU, GPU, display, fonts, theme) and expand test matrices. Each value carries its provenance. 26 Windows and 4 Linux device profiles pass the rules; missing parts are tagged, never invented.
- **Rules:** 138 tests over GPU, CPU, display, fonts, theme, network and provenance rules.
- **Capture kit:** a browser page plus a CDP runner that records a device's GPU, numerics, rendering and performance into a signed, schema-checked capture.
- **Network lab:** 10 local scenarios (TLS 1.2-only, ALPN, HTTP/2-only, expired, untrusted and mismatched certificates, mutual TLS). They run in real Edge with `devicelab netlab run --browser <path>`: all 20 browser expectations pass, checking the error, the negotiated protocol and the TLS version and cipher. The test CA is trusted only by that one browser instance, never by the system. Results: [`packages/netlab/BROWSER-RESULTS.md`](packages/netlab/BROWSER-RESULTS.md).

---

## Packages

A pnpm + Turborepo monorepo. Every package is `private` until v1.0.

| Package | Purpose | Tests |
|---|---|---:|
| [`devicelab`](packages/devicelab) | Public entry point: `launch()` and the launch plan | 136 |
| [`@devicelab/schema`](packages/schema) | Profile, part and report schemas (Zod 4 + JSON Schema) | 72 |
| [`@devicelab/surface`](packages/surface) | Platform values both engines present (user agent, client hints, pinned versions) | 28 |
| [`@devicelab/profiles`](packages/profiles) | Profile repository, composition, matrices, provenance | 170 |
| [`@devicelab/rules`](packages/rules) | Consistency rules engine | 233 |
| [`@devicelab/graphics`](packages/graphics) | GPU identity, limits and backend decisions | 109 |
| [`@devicelab/full`](packages/full) | Full mode: sessions on real browsers | 222 |
| [`@devicelab/lite`](packages/lite) | Lite mode: a browser environment inside Node.js (phase L1) | 114 |
| [`@devicelab/instrumentation`](packages/instrumentation) | CDP connection, target attach, profile initialisation | 27 |
| [`@devicelab/perf`](packages/perf) | Resource shaping, calibration, predicted performance | 174 |
| [`@devicelab/netlab`](packages/netlab) | Network lab scenarios, checked with Node and in real Edge | 93 |
| [`@devicelab/validate`](packages/validate) | Compare captures against records; parity and accuracy reports | 79 |
| [`@devicelab/evidence`](packages/evidence) | Evidence store: reuse of current evidence, stale-evidence handling | 29 |
| [`@devicelab/wpt`](packages/wpt) | Web-platform-tests runner in both engines, agreement report | 24 |
| [`@devicelab/data-pipeline`](packages/data-pipeline) | Data harvests and the review queue | 73 |
| [`@devicelab/submissions`](packages/submissions) | Community capture submissions (signing, checks) | 72 |
| [`@devicelab/cli`](packages/cli) | The `devicelab` command | 117 |
| | **Total** | **1772** |

<details>
<summary><b>Repository layout</b></summary>

```text
devicelab/
├── packages/            TypeScript packages (table above)
├── profiles/            Profile parts, composed example profiles, matrices
├── research/            Research tracks, data sources, GPU dataset, JSON Schemas
│   └── gpu-dataset/     Capture kit, records, Chromium patches, plan
├── tools/collectors/    Scripts that harvest and check data
├── docs/adr/            Architecture decision records
├── plans/               Engineering sub-plans 01–13
└── PLAN.md              Master plan and milestones
```

</details>

---

## Build from source

> For contributors only. There is nothing to install for end users yet.

**Requirements:** Node.js 24 or later, and pnpm (through Corepack). Development and testing happen on Windows 11; Linux and macOS are not tested yet.

```bash
git clone https://github.com/yousefgog177/devicelab.git
cd devicelab
corepack enable
pnpm install
pnpm turbo run build test typecheck   # build, test and typecheck every package
pnpm exec biome check .               # lint and format check
```

Try the CLI:

```bash
node packages/cli/dist/bin.js gpu info example-win11-edge-rtx5070ti-1440p
node packages/cli/dist/bin.js perf plan example-win11-edge-rtx5070ti-1440p-full
node packages/cli/dist/bin.js netlab list
```

A longer walk-through, covering profiles, full and lite launches, and reading the report, is in [`docs/getting-started.md`](docs/getting-started.md).
All documentation (profiles, reports, the CLI reference, ADRs and plans) is indexed in [`docs/README.md`](docs/README.md).

The patched Chromium build isn't distributed. To build it, see [`research/gpu-dataset/chromium-patches/README.md`](research/gpu-dataset/chromium-patches/README.md). The Chromium source checkout and a release build together need tens of gigabytes of disk space and several hours to build.

---

## Roadmap

- [x] Research tracks and engineering plans
- [x] Monorepo, CI workflow, profile schema and rules engine
- [x] Patched Chromium with GPU profiles and enforcement
- [x] Measured RTX 5070 Ti reference and inferred RTX 50 records
- [ ] Hosted community submission service (capture kit, consent, review)
- [ ] Lite-engine spike: CSS, layout and painting from Node.js (ADR 4)
- [x] `launch()` end to end on real Edge and the patched Chromium
- [x] 24 validated M1 profiles (20 Windows, 4 Linux), plus more
- [x] First parity and accuracy reports
- [x] Submission service runs locally (hosting pending)
- [ ] Lite phase L1 complete (started: profile values, `matchMedia`, Intl, WebGL values)
- [x] Brave in full mode
- [x] Stock browsers deliver the profile's GPU and video values in real sessions
- [x] Network lab v2: faults, shaping, scenario packs (HTTP/3 pending)
- [x] First web-platform-tests agreement report
- [x] Browser contexts and runtime changes (`env.update()`) in full mode
- [x] User documentation: profiles, reports, CLI and error references
- [ ] Firefox (WebDriver BiDi) and WebKit in full mode
- [ ] More GPU architectures from community captures
- [ ] Accuracy and parity scores published per profile
- [ ] **v1.0**

## Contributing GPU data

The plan is a community dataset: you run the capture kit in your browser, review exactly what gets sent, and submit it. Contributions will be licensed under **CDLA-Permissive-2.0**. The submission service isn't open yet. This section will explain how to take part once it is.

## Licence

devicelab is licensed under the **[Apache License 2.0](LICENSE)**.

If you redistribute devicelab, or a product that includes it, you must:
- include a copy of the licence;
- keep the copyright notices;
- mark the files you changed;
- include the attribution in the [`NOTICE`](NOTICE) file.

Third-party material (the Chromium patches and harvested public data) keeps its own licence, as `NOTICE` lists. Community GPU data contributions are licensed under CDLA-Permissive-2.0.
