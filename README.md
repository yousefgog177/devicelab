<div align="center">

# devicelab

**Describe a browser environment in one profile file. Launch it, test against it, and measure how close it is to the real device.**

![Status: not ready for use](https://img.shields.io/badge/status-not%20ready%20for%20use-red)
![Version](https://img.shields.io/badge/version-0.0.0-lightgrey)
![Progress to v1.0](https://img.shields.io/badge/progress%20to%20v1.0-~20%25-orange)
![Tests](https://img.shields.io/badge/tests-880%20passing-brightgreen)
![Node](https://img.shields.io/badge/node-%3E%3D24-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9%20strict-3178C6?logo=typescript&logoColor=white)
![pnpm](https://img.shields.io/badge/pnpm-workspace-F69220?logo=pnpm&logoColor=white)
[![Licence: Apache-2.0](https://img.shields.io/badge/licence-Apache--2.0-blue)](LICENSE)

[What it is](#what-it-is) ·
[Progress](#progress) ·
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

> Updated 2026-12-25. The percentages are the maintainers' estimates against [`PLAN.md`](PLAN.md); they are not measured.

### Overall

| Scope | Progress |
|---|---|
| **v1.0** (milestones M0–M4) | `████░░░░░░░░░░░░░░░░` **~20%** |
| **The full vision** (v1.0 plus lite phases L4–L6) | `██░░░░░░░░░░░░░░░░░░` **~10%** |

### By milestone

| Milestone | Scope | Progress |
|---|---|---|
| **M0** | Research, architecture, repo skeleton, CI, lite-engine spike | `█████████████░░░░░░░` 65% |
| **M1** | Profile schema, rules, profiles, full mode for Chrome and Edge, instrumentation, resource limits | `██████████░░░░░░░░░░` 50% |
| **M2** | More browsers, graphics emulation, CPU calibration, network lab v1, harvest probe | `██████░░░░░░░░░░░░░░` 30% |
| **M3** | Lite CSS and layout, network lab v2, spec test runners, first scores | `█░░░░░░░░░░░░░░░░░░░` 5% |
| **M4** | Lite painting and graphics, real-device validation at scale, docs, **v1.0** | `█░░░░░░░░░░░░░░░░░░░` 3% |

### By area

| Area | Progress | State |
|---|---|---|
| Research and specifications | `█████████████████░░░` 85% | 12 sub-plans; research tracks and data collectors in `research/` and `tools/collectors/` |
| Architecture decisions (ADRs) | `█████████░░░░░░░░░░░` 45% | 8 accepted, 3 proposed |
| Profile schema, parts and rules | `██████████████░░░░░░` 70% | Schema, composition, matrices, rules engine; 3 example profiles of the 24 planned |
| **GPU emulation** | `████████████░░░░░░░░` **60%** | Patched Chromium reports a different GPU and refuses values above its limits ([details](#gpu-emulation)) |
| Full mode: Chrome and Edge | `████████░░░░░░░░░░░░` 40% | Launch, CDP instrumentation, applied report |
| Full mode: other browsers | `█░░░░░░░░░░░░░░░░░░░` 5% | Brave captures only; Firefox and WebKit are planned |
| Performance shaping | `███████░░░░░░░░░░░░░` 35% | Core, memory, CPU-throttle and clock plans; calibration statistics |
| Network lab | `████░░░░░░░░░░░░░░░░` 20% | 10 TLS and HTTP scenarios with a test CA |
| Validation and scores | `██████░░░░░░░░░░░░░░` 30% | GPU compare tool, accuracy checks |
| Community data submissions | `██████████░░░░░░░░░░` 50% | Capture kit, consent page, signed submissions, review queue; not hosted yet |
| Developer experience (CLI, API, docs) | `████░░░░░░░░░░░░░░░░` 20% | CLI with profile, GPU, compare, perf and netlab commands |
| Lite engine | `░░░░░░░░░░░░░░░░░░░░` 0% | Engine base proposed (ADR 4); spike not started |

---

## What works today

### GPU emulation

The GPU track is the furthest along.

- **A patched Chromium build (159).** It takes a GPU profile and reports that GPU through WebGL, WebGPU and `chrome://gpu`. It also *enforces* the profile's limits: a value the real card doesn't support is refused, not just reported differently.
- **A measured reference card.** The **NVIDIA RTX 5070 Ti** is captured on Windows 11 with locked clocks. 293 fields are measured, and three runs were identical in capabilities, numerics and pixels.
- **Inferred cards.** The RTX 5080, 5070 and 5060 Ti are built from the reference plus public specs. Every inferred value is labelled with a confidence and is never presented as measured.
- **Verified by comparison.** With an RTX 5080 profile on the RTX 5070 Ti machine, the patched browser passes the compare tool: identity and capabilities 144/144, numerics 23/23, enforcement probes 75/75.

The patched browser imitates the card's identity, its capability limits and the decisions it leads to. It can't make one GPU's raw speed or pixel output identical to another's. Those fields are labelled `approximate` or `predicted` in the report.

### Elsewhere

- **Profiles:** compose profiles from parts (browser, OS, CPU, GPU, display, fonts, theme) and expand test matrices. Each value carries its provenance.
- **Rules:** 138 tests over GPU, CPU, display, fonts, theme, network and provenance rules.
- **Capture kit:** a browser page plus a CDP runner that records a device's GPU, numerics, rendering and performance into a signed, schema-checked capture.
- **Network lab:** 10 local scenarios (TLS 1.2-only, ALPN, HTTP/2-only, expired, untrusted and mismatched certificates, mutual TLS) for checking a client's network behaviour.

---

## Packages

A pnpm + Turborepo monorepo. Every package is `private` until v1.0.

| Package | Purpose | Tests |
|---|---|---:|
| [`devicelab`](packages/devicelab) | Public entry point: `launch()` and the launch plan | 53 |
| [`@devicelab/schema`](packages/schema) | Profile, part and report schemas (Zod 4 + JSON Schema) | 69 |
| [`@devicelab/profiles`](packages/profiles) | Profile repository, composition, matrices, provenance | 58 |
| [`@devicelab/rules`](packages/rules) | Consistency rules engine | 138 |
| [`@devicelab/graphics`](packages/graphics) | GPU identity, limits and backend decisions | 82 |
| [`@devicelab/full`](packages/full) | Full mode: sessions on real browsers | 116 |
| [`@devicelab/instrumentation`](packages/instrumentation) | CDP connection, target attach, profile initialisation | 25 |
| [`@devicelab/perf`](packages/perf) | Resource shaping, calibration, predicted performance | 69 |
| [`@devicelab/netlab`](packages/netlab) | Network lab scenarios | 37 |
| [`@devicelab/validate`](packages/validate) | Compare captures against records; accuracy checks | 56 |
| [`@devicelab/data-pipeline`](packages/data-pipeline) | Data harvests and the review queue | 69 |
| [`@devicelab/submissions`](packages/submissions) | Community capture submissions (signing, checks) | 54 |
| [`@devicelab/cli`](packages/cli) | The `devicelab` command | 54 |
| | **Total** | **880** |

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

The patched Chromium build isn't distributed. To build it, see [`research/gpu-dataset/chromium-patches/README.md`](research/gpu-dataset/chromium-patches/README.md). The Chromium source checkout and a release build together need tens of gigabytes of disk space and several hours to build.

---

## Roadmap

- [x] Research tracks and engineering plans
- [x] Monorepo, CI workflow, profile schema and rules engine
- [x] Patched Chromium with GPU profiles and enforcement
- [x] Measured RTX 5070 Ti reference and inferred RTX 50 records
- [ ] Hosted community submission service (capture kit, consent, review)
- [ ] Lite-engine spike: CSS, layout and painting from Node.js (ADR 4)
- [ ] 24 validated profiles (20 Windows, 4 Linux)
- [ ] Firefox (WebDriver BiDi), Brave and WebKit in full mode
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
