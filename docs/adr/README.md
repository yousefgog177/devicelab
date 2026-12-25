# Architecture decision records

Each significant design decision gets a short record here (plans/02-architecture.md "Conventions" and "ADRs"). File names are `NNNN-title.md`. The number is the row number in the plans/02 ADR table.

| # | Title | Status |
|---|---|---|
| [0001](0001-monorepo-layout-and-tooling.md) | Monorepo layout and tooling | accepted (2026-12-25), licence pending |
| [0002](0002-profile-composition-model.md) | Profile composition model | accepted (2026-12-25) |
| [0003](0003-full-mode-browser-acquisition-and-version-pinning.md) | Full-mode browser acquisition and version pinning | accepted (2026-12-25) |
| [0004](0004-lite-mode-engine-base.md) | Lite-mode engine base | proposed (drafted 2026-12-25, needs owner review) |
| [0005](0005-accuracy-score-definition.md) | Accuracy score definition | accepted (2026-12-25) |
| [0006](0006-parity-score-and-parity-bar.md) | Parity score and parity bar definition | accepted (2026-12-25) |
| [0007](0007-realmhost-interface-dom-and-v8-matching.md) | The `RealmHost` interface, the engine-neutral DOM, and V8 version matching | proposed (drafted 2026-12-25, needs owner review) |
| [0008](0008-gpubackend-interface-and-software-backend-limits.md) | The `GpuBackend` interface and software-backend limits | accepted (2026-12-25) |
| [0009](0009-nettransport-and-fetch-semantics.md) | The `NetTransport` interface and the fetch-semantics layer | proposed (drafted 2026-12-25, needs owner review) |
| [0010](0010-applied-report-statuses-mechanisms-evidence.md) | The applied report: statuses, mechanisms and verification evidence | accepted (2026-12-25) |
| [0015](0015-devicelab-chromium-build-and-profile-config-format.md) | The devicelab Chromium build and its profile config format | accepted (2026-12-25) |

The other rows of the plans/02 table (11–14, 16, 18, 19) have no record yet. Rows 17, 20 and 21 concern automation unawareness, ordinary-session behaviour and agent signing; 17 and 20 are out of scope (docs/OWNER-QUESTIONS.md item 10) and 21 has not been drafted.

## Notes

Notes record a conflict between plans, or between a plan and the code, that needs an owner decision but is not an ADR row.

| Note | Subject | Status |
|---|---|---|
| [config-precedence-conflict](notes/config-precedence-conflict.md) | Configuration precedence: plans/02 puts environment variables above `launch()` options; plans/09 and `packages/devicelab/src/config.ts` put `launch()` options on top | accepted (2026-12-25) |
