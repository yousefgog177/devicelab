# devicelab documentation

> devicelab is not ready for use yet. APIs, the profile format and the data change without notice, and nothing is published to npm. These pages follow the code on `main` and say where something is planned but not implemented. Lite mode is in phase L1: profile values and platform surface, no CSS layout or painting.

## Using devicelab

| Page | What it covers |
|---|---|
| [Getting started](getting-started.md) | Build from source, look at a profile, launch it in full and lite mode, read the report |
| [Profiles](profiles.md) | Profiles, parts and composition (`extends`, refs, overrides), provenance labels and confidence, matrices, the rules engine and its findings, and how to write a new profile |
| [Reports](reports.md) | The applied report (statuses, basis, fidelity, reason codes), evidence and the evidence store, session capture, and the generated reports in `reports/` |
| [CLI reference](cli.md) | Every `devicelab` command with its usage line and examples. Generated from the CLI's own help: regenerate with `pnpm docs:cli` after a build |
| [Error codes](errors.md) | Every `EB_*` error code and reason: meaning, typical causes, fix and CLI exit code. The `docs:` link of an error points at its section. Generated from `packages/devicelab/src/errors.ts`: regenerate with `pnpm docs:errors` after a build |
| [Releases](release.md) | Versioning rules (lockstep code versions, date-versioned data packages), the generated changelog, the release check and the release workflow. Nothing is published yet |

A worked example profile is in [`examples/`](examples/).

## Design

- [Architecture decision records](adr/README.md): one record per significant decision, with its status. The ones these pages build on:
  - [0002 Profile composition model](adr/0002-profile-composition-model.md)
  - [0005 Accuracy score definition](adr/0005-accuracy-score-definition.md)
  - [0006 Parity score and parity bar](adr/0006-parity-score-and-parity-bar.md)
  - [0010 The applied report: statuses, mechanisms and evidence](adr/0010-applied-report-statuses-mechanisms-evidence.md)

  The index also lists the proposed records for parts that are mostly not built yet: the lite CDP endpoint (0011), the harvest pipeline (0012), the render farm (0013), the grid and device farm (0014), snapshots and record-and-replay (0016), and the TLS, HTTP/2 and HTTP/3 stacks per component (0018, 0019).
- [Notes](adr/README.md#notes): conflicts between plans, or between a plan and the code, and [CI coverage](adr/notes/ci.md).
- [Owner questions](OWNER-QUESTIONS.md): decisions asked of the owner, with the answers.
- [Project status](RESUME.md): the state of `main` and what comes next.

## Plans

[PLAN.md](../PLAN.md) is the master plan with the milestones (M0 to M4). The sub-plans:

| Plan | Subject |
|---|---|
| [01](../plans/01-research.md) | Research |
| [02](../plans/02-architecture.md) | Architecture, project structure and file organisation |
| [03](../plans/03-profiles-and-data.md) | Profiles and data |
| [04](../plans/04-full-engine.md) | Full mode (real browsers) |
| [05](../plans/05-lite-engine.md) | Lite mode |
| [06](../plans/06-graphics.md) | Graphics (Canvas 2D, WebGL, WebGPU, compositing and colour) |
| [07](../plans/07-performance.md) | Performance shaping |
| [08](../plans/08-validation.md) | Validation, the accuracy score and the parity score |
| [09](../plans/09-developer-experience-and-release.md) | Developer experience, release and roadmap |
| [11](../plans/11-networking-tls-and-security.md) | Networking, TLS and secure contexts |
| [12](../plans/12-os-fonts-and-device-apis.md) | OS appearance, fonts, browser settings and device APIs |
| [13](../plans/13-lastplan.md) | Browser automation and instrumentation |

Plans describe the target design. Where the code differs, the ADRs and these pages describe the code.

## Not written yet

plans/09 also asks for: an API reference generated from the TypeScript declarations, the configuration keys, the profile and report schema references, a profile gallery, and contributing guides. None of these exist yet.
