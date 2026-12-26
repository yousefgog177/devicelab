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
| [0011](0011-lite-mode-cdp-endpoint-and-domains.md) | The lite-mode CDP endpoint and which domains it serves | proposed (drafted 2026-12-26, needs owner review); not implemented |
| [0012](0012-harvest-pipeline-and-reference-hosts.md) | The harvest pipeline and OS-matched reference hosts | proposed (drafted 2026-12-26, needs owner review); the current code follows it in the harvest record format, non-reference labelling, the review queue and the first two harvest runners |
| [0013](0013-render-farm-and-wire-protocols.md) | The render farm and its wire protocols | proposed (drafted 2026-12-26, needs owner review); not implemented |
| [0014](0014-grid-and-device-farm.md) | The grid and the device farm | proposed (drafted 2026-12-26, needs owner review); the current code follows it in single-host session isolation (cgroup v2 scope, Windows job object) and grid-delegated plan entries |
| [0015](0015-devicelab-chromium-build-and-profile-config-format.md) | The devicelab Chromium build and its profile config format | accepted (2026-12-25) |
| [0016](0016-environment-snapshots-and-record-and-replay.md) | Environment snapshots and record-and-replay | proposed (drafted 2026-12-26, needs owner review); not implemented |
| [0018](0018-tls-libraries-per-component.md) | TLS libraries per component | proposed (drafted 2026-12-26, needs owner review); the current code follows it in full mode and the network lab's v1 servers |
| [0019](0019-http2-and-http3-stacks-per-component.md) | HTTP/2 and HTTP/3 stacks per component | proposed (drafted 2026-12-26, needs owner review); the current code follows it in full mode and the network lab's HTTP/1.1 and HTTP/2 servers |

Every row of the plans/02 table has a record except 17, 20 and 21: 8 accepted, 10 proposed. Rows 17, 20 and 21 concern automation unawareness, ordinary-session behaviour and agent signing; 17 and 20 are out of scope (docs/OWNER-QUESTIONS.md item A.10) and 21 has not been drafted. ADR 0018 §4 proposes an amendment to ADR 0009 §5 for the TLS version fields (research/decisions.md D-007).

## Notes

Notes record a conflict between plans, or between a plan and the code, that needs an owner decision but is not an ADR row.

| Note | Subject | Status |
|---|---|---|
| [config-precedence-conflict](notes/config-precedence-conflict.md) | Configuration precedence: plans/02 puts environment variables above `launch()` options; plans/09 and `packages/devicelab/src/config.ts` put `launch()` options on top | accepted (2026-12-25) |
