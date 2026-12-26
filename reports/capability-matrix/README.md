# Capability matrix

Generated 2026-12-26 by `devicelab report matrix` (`capabilityMatrix` in `packages/validate`). For each profile and engine: which report fields devicelab delivers and at what status, with the reason codes behind every `approximate` and `unsupported` cell. 33 profiles (every composed profile except the base profiles), 233 report fields in 18 areas.

> **full (planned): planned, not verified.** These columns come from dry runs: no browser was started and nothing was read back. They show what the launch plan expects (the entry's `expected` status). In the applied report itself every planned `exact` entry is `approximate` with reason `no-evidence` until a session reads it back (ADR 0010 §2). A planned `exact` is a claim about the mechanism, not a measurement.

## How to read this

Statuses (docs/adr/0010-applied-report-statuses-mechanisms-evidence.md, highest first): **exact** (the page observes the profile value, delivered by a mechanism that backs it), **close** (within a measured bound), **reported** (the page reads the profile value, but what executes does not deliver or enforce it), **approximate** (present but different, or not verified), **simulated** (an opt-in test double), **unsupported** (nothing applies).

Engines:

- **full (planned)** (33 profiles; brave 1.101.67 (stock), chrome 159.0.8154.112 (stock), edge 159.0.4402.72 (stock), firefox 162.0.1 (stock)): Full-mode dry run: no browser was started. Cells show the launch plan’s expected status; nothing is verified, and in the report itself every planned exact entry is approximate / no-evidence until a session reads it back (ADR 0010). Planned for a host of the profile's own OS with no GPU given, so the GPU rendering and video fields are planned host-limited.
- **full (session)** (14 profiles; edge 159.0.4402.78 (stock)): Full-mode sessions on a real browser: statuses after the session’s read-back probe. Sessions: 14 from `devicelab report matrix --executable-path` (headless, a fresh temporary user-data-dir per session, removed afterwards).
- **lite** (33 profiles; brave 1.101.67, chrome 159.0.8154.112, edge 159.0.4402.72, firefox 162.0.1): Lite sessions (in-process, no browser): statuses after lite’s own read-back probe in the first page.

Fields that an engine does not report for a profile have no cell (`-`, or "not reported" in a group). Lite reports its own engine areas (`area.*`, `surface.*`) and full mode reports browser identity, GPU sub-fields and performance shaping that lite does not, so the engines cover different field sets. The evidence store is not consulted yet: each cell has the status its applied report gives.

## Summary per engine

### full (planned)

33 profiles, 5075 cells (field x profile). Top reason codes: `unknown-input` (200), `host-limited` (192), `no-mechanism` (39). Planned, not verified: the table counts the expected statuses; the planned reports themselves give reported 3048, approximate 1937, unsupported 90.

| Area | Fields reported | exact | close | reported | approximate | simulated | unsupported | Top reason codes |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| Browser and OS identity | 7/7 | 194 | 0 | 0 | 0 | 0 | 0 | - |
| Browser settings | 14/14 | 375 | 0 | 0 | 0 | 0 | 6 | `no-mechanism` (4), `not-applied` (2) |
| Display | 7/10 | 102 | 0 | 1 | 0 | 0 | 31 | `no-mechanism` (31) |
| Locale and time zone | 2/2 | 66 | 0 | 0 | 0 | 0 | 0 | - |
| Theme and media queries | 8/9 | 227 | 0 | 0 | 2 | 0 | 0 | `mechanism-limited` (2) |
| Input | 5/5 | 99 | 0 | 3 | 28 | 0 | 4 | `mechanism-limited` (28), `not-applied` (4) |
| CPU and memory | 4/4 | 45 | 0 | 2 | 0 | 0 | 0 | - |
| Performance shaping | 11/11 | 70 | 0 | 90 | 3 | 0 | 37 | `no-evidence` (31), `unknown-input` (7), `no-mechanism` (2) |
| Fonts | 3/4 | 32 | 0 | 0 | 2 | 0 | 0 | `browser-modified` (2) |
| Network | 11/11 | 196 | 0 | 0 | 0 | 0 | 12 | `not-applied` (10), `no-mechanism` (2) |
| Permissions | 3/3 | 37 | 0 | 0 | 0 | 0 | 0 | - |
| GPU identity and decisions | 18/19 | 41 | 0 | 0 | 173 | 0 | 0 | `unknown-input` (117), `host-limited` (56) |
| WebGL | 35/35 | 0 | 0 | 972 | 0 | 0 | 0 | - |
| WebGL 2 | 60/60 | 0 | 0 | 1664 | 0 | 0 | 0 | - |
| WebGPU | 11/12 | 0 | 0 | 220 | 76 | 0 | 0 | `unknown-input` (76) |
| GPU rendering and video | 9/10 | 0 | 0 | 96 | 136 | 0 | 0 | `host-limited` (136) |
| Platform surface and engine areas | 0/15 | 0 | 0 | 0 | 0 | 0 | 0 | - |
| Automation and session | 1/2 | 33 | 0 | 0 | 0 | 0 | 0 | - |
| **All areas** | | 1517 | 0 | 3048 | 420 | 0 | 90 | `unknown-input` (200), `host-limited` (192), `no-mechanism` (39) |

<details><summary>Per profile</summary>

| Profile | Cells | exact | close | reported | approximate | simulated | unsupported |
|---|---:|---:|---:|---:|---:|---:|---:|
| example-win11-edge-rtx5070ti-1440p | 177 | 51 | 0 | 109 | 15 | 0 | 2 |
| example-win11-edge-rtx5070ti-1440p-full | 178 | 53 | 0 | 108 | 15 | 0 | 2 |
| ubuntu-24-04-chrome-1080p | 46 | 43 | 0 | 1 | 0 | 0 | 2 |
| ubuntu-24-04-chrome-1440p | 46 | 43 | 0 | 1 | 0 | 0 | 2 |
| ubuntu-24-04-chrome-4k | 46 | 43 | 0 | 1 | 0 | 0 | 2 |
| ubuntu-24-04-firefox-1080p | 51 | 38 | 0 | 0 | 1 | 0 | 12 |
| win11-26100-chrome-core-ultra7-155h-1080p | 170 | 48 | 0 | 96 | 23 | 0 | 3 |
| win11-26100-chrome-rtx5060ti-1440p | 173 | 45 | 0 | 112 | 14 | 0 | 2 |
| win11-26100-chrome-rtx5070-1080p | 173 | 45 | 0 | 112 | 14 | 0 | 2 |
| win11-26100-chrome-rtx5070ti-1080p | 168 | 45 | 0 | 107 | 14 | 0 | 2 |
| win11-26100-chrome-rtx5080-1080p | 173 | 45 | 0 | 112 | 14 | 0 | 2 |
| win11-26100-chrome-rtx5080-1440p | 173 | 45 | 0 | 112 | 14 | 0 | 2 |
| win11-26100-edge-core-i7-1165g7-1080p | 171 | 50 | 0 | 96 | 22 | 0 | 3 |
| win11-26100-edge-rtx5060ti-1080p | 174 | 46 | 0 | 112 | 14 | 0 | 2 |
| win11-26100-edge-rtx5060ti-1440p | 174 | 46 | 0 | 112 | 14 | 0 | 2 |
| win11-26100-edge-rtx5070-1440p | 174 | 46 | 0 | 112 | 14 | 0 | 2 |
| win11-26100-edge-rtx5080-1080p | 174 | 46 | 0 | 112 | 14 | 0 | 2 |
| win11-26100-edge-rtx5080-4k | 174 | 46 | 0 | 112 | 14 | 0 | 2 |
| win11-26200-brave-rtx5070ti-1440p | 169 | 46 | 0 | 107 | 14 | 0 | 2 |
| win11-26200-brave-rtx5080-1080p | 174 | 46 | 0 | 112 | 14 | 0 | 2 |
| win11-26200-chrome-core-i7-1165g7-1080p | 170 | 49 | 0 | 96 | 22 | 0 | 3 |
| win11-26200-chrome-rtx5060ti-1080p | 173 | 46 | 0 | 112 | 13 | 0 | 2 |
| win11-26200-chrome-rtx5060ti-1440p | 173 | 46 | 0 | 112 | 13 | 0 | 2 |
| win11-26200-chrome-rtx5070-1440p | 173 | 46 | 0 | 112 | 13 | 0 | 2 |
| win11-26200-chrome-rtx5070ti-4k | 168 | 46 | 0 | 107 | 13 | 0 | 2 |
| win11-26200-chrome-rtx5080-1440p | 173 | 46 | 0 | 112 | 13 | 0 | 2 |
| win11-26200-edge-core-ultra7-155h-1440p | 171 | 49 | 0 | 96 | 23 | 0 | 3 |
| win11-26200-edge-rtx5060ti-1080p | 174 | 47 | 0 | 112 | 13 | 0 | 2 |
| win11-26200-edge-rtx5070-1080p | 174 | 47 | 0 | 112 | 13 | 0 | 2 |
| win11-26200-edge-rtx5070-1440p | 174 | 47 | 0 | 112 | 13 | 0 | 2 |
| win11-26200-edge-rtx5070ti-1440p | 169 | 47 | 0 | 107 | 13 | 0 | 2 |
| win11-26200-edge-rtx5080-1440p | 174 | 47 | 0 | 112 | 13 | 0 | 2 |
| win11-26200-firefox-1080p | 51 | 38 | 0 | 0 | 1 | 0 | 12 |

</details>

### full (session)

14 profiles, 2432 cells (field x profile). Top reason codes: `no-evidence` (276), `delegate-missing` (119), `unknown-input` (100).

| Area | Fields reported | exact | close | reported | approximate | simulated | unsupported | Top reason codes |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| Browser and OS identity | 7/7 | 0 | 0 | 0 | 59 | 0 | 28 | `no-evidence` (31), `delegate-missing` (28), `version-mismatch` (28) |
| Browser settings | 12/14 | 42 | 0 | 0 | 98 | 0 | 28 | `no-evidence` (98), `not-applied` (28) |
| Display | 6/10 | 42 | 0 | 0 | 1 | 0 | 15 | `no-mechanism` (14), `delegate-missing` (1), `no-evidence` (1) |
| Locale and time zone | 2/2 | 28 | 0 | 0 | 0 | 0 | 0 | - |
| Theme and media queries | 8/9 | 70 | 0 | 0 | 14 | 0 | 14 | `delegate-missing` (14), `no-evidence` (14) |
| Input | 4/5 | 42 | 0 | 0 | 14 | 0 | 0 | `mechanism-limited` (14) |
| CPU and memory | 4/4 | 4 | 0 | 0 | 0 | 0 | 20 | `delegate-missing` (20) |
| Performance shaping | 11/11 | 0 | 0 | 45 | 14 | 0 | 35 | `no-evidence` (28), `delegate-missing` (15), `not-applied` (4) |
| Fonts | 1/4 | 0 | 0 | 0 | 0 | 0 | 13 | `delegate-missing` (13) |
| Network | 6/11 | 0 | 0 | 0 | 56 | 0 | 28 | `no-evidence` (56), `delegate-missing` (14), `not-applied` (14) |
| Permissions | 3/3 | 4 | 0 | 0 | 14 | 0 | 0 | `no-evidence` (14) |
| GPU identity and decisions | 18/19 | 0 | 0 | 0 | 94 | 0 | 14 | `unknown-input` (60), `no-evidence` (20), `delegate-missing` (14) |
| WebGL | 35/35 | 0 | 0 | 484 | 2 | 0 | 0 | `host-limited` (2) |
| WebGL 2 | 60/60 | 0 | 0 | 826 | 6 | 0 | 0 | `host-limited` (6) |
| WebGPU | 11/12 | 0 | 0 | 110 | 38 | 0 | 0 | `unknown-input` (38) |
| GPU rendering and video | 9/10 | 0 | 0 | 48 | 68 | 0 | 0 | `host-limited` (68) |
| Platform surface and engine areas | 0/15 | 0 | 0 | 0 | 0 | 0 | 0 | - |
| Automation and session | 1/2 | 0 | 0 | 0 | 14 | 0 | 0 | `no-evidence` (14) |
| **All areas** | | 232 | 0 | 1513 | 492 | 0 | 195 | `no-evidence` (276), `delegate-missing` (119), `unknown-input` (100) |

<details><summary>Per profile</summary>

| Profile | Cells | exact | close | reported | approximate | simulated | unsupported |
|---|---:|---:|---:|---:|---:|---:|---:|
| example-win11-edge-rtx5070ti-1440p | 177 | 19 | 0 | 107 | 35 | 0 | 16 |
| example-win11-edge-rtx5070ti-1440p-full | 178 | 19 | 0 | 107 | 35 | 0 | 17 |
| win11-26100-edge-core-i7-1165g7-1080p | 171 | 17 | 0 | 92 | 46 | 0 | 16 |
| win11-26100-edge-rtx5060ti-1080p | 174 | 16 | 0 | 112 | 33 | 0 | 13 |
| win11-26100-edge-rtx5060ti-1440p | 174 | 16 | 0 | 112 | 33 | 0 | 13 |
| win11-26100-edge-rtx5070-1440p | 174 | 16 | 0 | 112 | 33 | 0 | 13 |
| win11-26100-edge-rtx5080-1080p | 174 | 16 | 0 | 112 | 33 | 0 | 13 |
| win11-26100-edge-rtx5080-4k | 174 | 16 | 0 | 112 | 33 | 0 | 13 |
| win11-26200-edge-core-ultra7-155h-1440p | 171 | 17 | 0 | 92 | 46 | 0 | 16 |
| win11-26200-edge-rtx5060ti-1080p | 174 | 16 | 0 | 112 | 33 | 0 | 13 |
| win11-26200-edge-rtx5070-1080p | 174 | 16 | 0 | 112 | 33 | 0 | 13 |
| win11-26200-edge-rtx5070-1440p | 174 | 16 | 0 | 112 | 33 | 0 | 13 |
| win11-26200-edge-rtx5070ti-1440p | 169 | 16 | 0 | 107 | 33 | 0 | 13 |
| win11-26200-edge-rtx5080-1440p | 174 | 16 | 0 | 112 | 33 | 0 | 13 |

</details>

### lite

33 profiles, 4986 cells (field x profile). Top reason codes: `no-mechanism` (1287), `mechanism-limited` (290), `unknown-input` (33).

| Area | Fields reported | exact | close | reported | approximate | simulated | unsupported | Top reason codes |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| Browser and OS identity | 2/7 | 0 | 0 | 33 | 31 | 0 | 2 | `mechanism-limited` (31), `no-mechanism` (2) |
| Browser settings | 14/14 | 68 | 0 | 33 | 0 | 0 | 280 | `no-mechanism` (280) |
| Display | 9/10 | 132 | 0 | 36 | 33 | 0 | 0 | `unknown-input` (33) |
| Locale and time zone | 2/2 | 66 | 0 | 0 | 0 | 0 | 0 | - |
| Theme and media queries | 8/9 | 0 | 0 | 196 | 33 | 0 | 3 | `mechanism-limited` (33), `no-mechanism` (3) |
| Input | 5/5 | 33 | 0 | 69 | 28 | 0 | 35 | `no-mechanism` (35), `mechanism-limited` (28) |
| CPU and memory | 4/4 | 8 | 0 | 0 | 0 | 0 | 39 | `no-mechanism` (39) |
| Performance shaping | 4/11 | 0 | 0 | 0 | 0 | 0 | 100 | `no-mechanism` (100) |
| Fonts | 1/4 | 0 | 0 | 0 | 0 | 0 | 32 | `no-mechanism` (32) |
| Network | 11/11 | 0 | 0 | 0 | 0 | 0 | 363 | `no-mechanism` (363) |
| Permissions | 3/3 | 2 | 0 | 35 | 0 | 0 | 0 | - |
| GPU identity and decisions | 2/19 | 0 | 0 | 0 | 0 | 0 | 52 | `no-mechanism` (52) |
| WebGL | 35/35 | 0 | 0 | 968 | 0 | 0 | 4 | `no-mechanism` (4) |
| WebGL 2 | 60/60 | 0 | 0 | 1664 | 0 | 0 | 0 | - |
| WebGPU | 1/12 | 0 | 0 | 0 | 0 | 0 | 28 | `no-mechanism` (28) |
| GPU rendering and video | 1/10 | 0 | 0 | 0 | 0 | 0 | 24 | `no-mechanism` (24) |
| Platform surface and engine areas | 15/15 | 33 | 0 | 0 | 198 | 0 | 259 | `no-mechanism` (259), `mechanism-limited` (198) |
| Automation and session | 2/2 | 0 | 0 | 0 | 0 | 0 | 66 | `no-mechanism` (66) |
| **All areas** | | 342 | 0 | 3034 | 323 | 0 | 1287 | `no-mechanism` (1287), `mechanism-limited` (290), `unknown-input` (33) |

<details><summary>Per profile</summary>

| Profile | Cells | exact | close | reported | approximate | simulated | unsupported |
|---|---:|---:|---:|---:|---:|---:|---:|
| example-win11-edge-rtx5070ti-1440p | 175 | 13 | 0 | 111 | 10 | 0 | 41 |
| example-win11-edge-rtx5070ti-1440p-full | 173 | 13 | 0 | 108 | 10 | 0 | 42 |
| ubuntu-24-04-chrome-1080p | 66 | 10 | 0 | 13 | 9 | 0 | 34 |
| ubuntu-24-04-chrome-1440p | 66 | 10 | 0 | 13 | 9 | 0 | 34 |
| ubuntu-24-04-chrome-4k | 66 | 10 | 0 | 13 | 9 | 0 | 34 |
| ubuntu-24-04-firefox-1080p | 67 | 11 | 0 | 11 | 8 | 0 | 37 |
| win11-26100-chrome-core-ultra7-155h-1080p | 160 | 11 | 0 | 100 | 10 | 0 | 39 |
| win11-26100-chrome-rtx5060ti-1440p | 166 | 10 | 0 | 107 | 10 | 0 | 39 |
| win11-26100-chrome-rtx5070-1080p | 166 | 10 | 0 | 107 | 10 | 0 | 39 |
| win11-26100-chrome-rtx5070ti-1080p | 166 | 10 | 0 | 107 | 10 | 0 | 39 |
| win11-26100-chrome-rtx5080-1080p | 166 | 10 | 0 | 107 | 10 | 0 | 39 |
| win11-26100-chrome-rtx5080-1440p | 166 | 10 | 0 | 107 | 10 | 0 | 39 |
| win11-26100-edge-core-i7-1165g7-1080p | 161 | 11 | 0 | 100 | 10 | 0 | 40 |
| win11-26100-edge-rtx5060ti-1080p | 167 | 10 | 0 | 107 | 10 | 0 | 40 |
| win11-26100-edge-rtx5060ti-1440p | 167 | 10 | 0 | 107 | 10 | 0 | 40 |
| win11-26100-edge-rtx5070-1440p | 167 | 10 | 0 | 107 | 10 | 0 | 40 |
| win11-26100-edge-rtx5080-1080p | 167 | 10 | 0 | 107 | 10 | 0 | 40 |
| win11-26100-edge-rtx5080-4k | 167 | 10 | 0 | 107 | 10 | 0 | 40 |
| win11-26200-brave-rtx5070ti-1440p | 167 | 10 | 0 | 107 | 10 | 0 | 40 |
| win11-26200-brave-rtx5080-1080p | 167 | 10 | 0 | 107 | 10 | 0 | 40 |
| win11-26200-chrome-core-i7-1165g7-1080p | 160 | 11 | 0 | 100 | 10 | 0 | 39 |
| win11-26200-chrome-rtx5060ti-1080p | 166 | 10 | 0 | 107 | 10 | 0 | 39 |
| win11-26200-chrome-rtx5060ti-1440p | 166 | 10 | 0 | 107 | 10 | 0 | 39 |
| win11-26200-chrome-rtx5070-1440p | 166 | 10 | 0 | 107 | 10 | 0 | 39 |
| win11-26200-chrome-rtx5070ti-4k | 166 | 10 | 0 | 107 | 10 | 0 | 39 |
| win11-26200-chrome-rtx5080-1440p | 166 | 10 | 0 | 107 | 10 | 0 | 39 |
| win11-26200-edge-core-ultra7-155h-1440p | 161 | 11 | 0 | 100 | 10 | 0 | 40 |
| win11-26200-edge-rtx5060ti-1080p | 167 | 10 | 0 | 107 | 10 | 0 | 40 |
| win11-26200-edge-rtx5070-1080p | 167 | 10 | 0 | 107 | 10 | 0 | 40 |
| win11-26200-edge-rtx5070-1440p | 167 | 10 | 0 | 107 | 10 | 0 | 40 |
| win11-26200-edge-rtx5070ti-1440p | 167 | 10 | 0 | 107 | 10 | 0 | 40 |
| win11-26200-edge-rtx5080-1440p | 167 | 10 | 0 | 107 | 10 | 0 | 40 |
| win11-26200-firefox-1080p | 67 | 11 | 0 | 11 | 8 | 0 | 37 |

</details>

## Areas

Profiles are grouped by browser: one column per browser x engine, with the number of profiles in the group. A cell gives the status when every profile in the group has the same one, else the number of cells at each status. Families of near-identical fields (WebGL parameters, GPU feature status, predicted GPU metrics) are one row; their counts are field x profile cells. The profiles in each group are listed at the end.

### Browser and OS identity

- full (planned): exact 194
- full (session): approximate 59, unsupported 28; reasons `no-evidence` (31), `delegate-missing` (28), `version-mismatch` (28)
- lite: reported 33, approximate 31, unsupported 2; reasons `mechanism-limited` (31), `no-mechanism` (2); 5 of 7 fields not reported

| Field | brave (2)<br>full (planned) | chrome (15)<br>full (planned) | edge (14)<br>full (planned) | firefox (2)<br>full (planned) | edge (14)<br>full (session) | brave (2)<br>lite | chrome (15)<br>lite | edge (14)<br>lite | firefox (2)<br>lite | Reason codes |
|---|---|---|---|---|---|---|---|---|---|---|
| `browser.name` | exact | exact | exact | exact | approximate | - | - | - | - | full (session): no-evidence |
| `browser.userAgent` | exact | exact | exact | - | approximate | approximate | approximate | approximate | unsupported | full (session): version-mismatch; lite: mechanism-limited, no-mechanism |
| `browser.version` | exact | exact | exact | exact | approximate | - | - | - | - | full (session): version-mismatch |
| `os.arch` | - | exact 2, not reported 13 | exact 3, not reported 11 | - | approximate 3, not reported 11 | - | - | - | - | full (session): no-evidence |
| `os.build` | exact | exact 12, not reported 3 | exact | - | unsupported | - | - | - | - | full (session): delegate-missing |
| `os.name` | exact | exact | exact | exact | approximate | reported | reported | reported | reported | full (session): no-evidence |
| `os.version` | exact | exact | exact | - | unsupported | - | - | - | - | full (session): delegate-missing |

### Browser settings

- full (planned): exact 375, unsupported 6; reasons `no-mechanism` (4), `not-applied` (2)
- full (session): exact 42, approximate 98, unsupported 28; reasons `no-evidence` (98), `not-applied` (28); 2 of 14 fields not reported
- lite: exact 68, reported 33, unsupported 280; reasons `no-mechanism` (280)

| Field | brave (2)<br>full (planned) | chrome (15)<br>full (planned) | edge (14)<br>full (planned) | firefox (2)<br>full (planned) | edge (14)<br>full (session) | brave (2)<br>lite | chrome (15)<br>lite | edge (14)<br>lite | firefox (2)<br>lite | Reason codes |
|---|---|---|---|---|---|---|---|---|---|---|
| `browser.settings.autoplay` | exact | exact | exact | exact | approximate | unsupported | unsupported | unsupported | unsupported | full (session): no-evidence; lite: no-mechanism |
| `browser.settings.defaultFontSize` | exact | exact | exact | exact | exact | unsupported | unsupported | unsupported | unsupported | lite: no-mechanism |
| `browser.settings.doNotTrack` | exact | exact | exact | exact | exact | exact | exact | exact | exact | - |
| `browser.settings.energySaver` | exact | exact | exact | unsupported | approximate | unsupported | unsupported | unsupported | unsupported | full (planned): no-mechanism; full (session): no-evidence; lite: no-mechanism |
| `browser.settings.globalPrivacyControl` | - | - | - | exact | - | - | - | - | exact | - |
| `browser.settings.languages` | exact | exact | exact | exact | exact | exact | exact | exact | exact | - |
| `browser.settings.memorySaver` | exact | exact | exact | exact | approximate | unsupported | unsupported | unsupported | unsupported | full (session): no-evidence; lite: no-mechanism |
| `browser.settings.minimumFontSize` | exact | exact | exact | exact | approximate | unsupported | unsupported | unsupported | unsupported | full (session): no-evidence; lite: no-mechanism |
| `browser.settings.popups` | exact | exact | exact | exact | unsupported | unsupported | unsupported | unsupported | unsupported | full (session): not-applied; lite: no-mechanism |
| `browser.settings.shields` | exact | - | - | - | - | unsupported | - | - | - | lite: no-mechanism |
| `browser.settings.spellcheckLanguages` | exact | exact | exact | unsupported | approximate | unsupported | unsupported | unsupported | unsupported | full (planned): not-applied; full (session): no-evidence; lite: no-mechanism |
| `browser.settings.thirdPartyCookies` | exact | exact | exact | exact | approximate | unsupported | unsupported | unsupported | unsupported | full (session): no-evidence; lite: no-mechanism |
| `browser.settings.trackingPrevention` | - | - | exact | - | unsupported | - | - | unsupported | - | full (session): not-applied; lite: no-mechanism |
| `browser.settings.zoom` | exact | exact | exact | unsupported | approximate | reported | reported | reported | reported | full (planned): no-mechanism; full (session): no-evidence |

### Display

- full (planned): exact 102, reported 1, unsupported 31; reasons `no-mechanism` (31); 3 of 10 fields not reported
- full (session): exact 42, approximate 1, unsupported 15; reasons `no-mechanism` (14), `delegate-missing` (1), `no-evidence` (1); 4 of 10 fields not reported
- lite: exact 132, reported 36, approximate 33; reasons `unknown-input` (33); 1 of 10 fields not reported

| Field | brave (2)<br>full (planned) | chrome (15)<br>full (planned) | edge (14)<br>full (planned) | firefox (2)<br>full (planned) | edge (14)<br>full (session) | brave (2)<br>lite | chrome (15)<br>lite | edge (14)<br>lite | firefox (2)<br>lite | Reason codes |
|---|---|---|---|---|---|---|---|---|---|---|
| `display.availableArea` | - | - | reported 1, not reported 13 | - | unsupported 1, not reported 13 | exact | exact | exact | exact | full (session): delegate-missing |
| `display.colorDepth` | unsupported | unsupported | unsupported | - | unsupported | exact | exact | exact | exact | full (planned): no-mechanism; full (session): no-mechanism |
| `display.gamut` | - | - | exact 1, not reported 13 | - | approximate 1, not reported 13 | - | - | reported 1, not reported 13 | - | full (session): no-evidence |
| `display.hdr` | - | - | - | - | - | - | - | reported 1, not reported 13 | - | - |
| `display.orientation` | exact | exact | exact | exact | exact | exact | exact | exact | exact | - |
| `display.refreshRate` | - | - | - | - | - | - | - | reported 1, not reported 13 | - | - |
| `display.scaleFactor` | exact | exact | exact | exact | exact | reported | reported | reported | reported | - |
| `display.screen` | exact | exact | exact | exact | exact | exact | exact | exact | exact | - |
| `display.screens` | - | - | - | exact | - | - | - | - | - | - |
| `display.viewport` | - | - | - | - | - | approximate | approximate | approximate | approximate | lite: unknown-input |

### Locale and time zone

- full (planned): exact 66
- full (session): exact 28
- lite: exact 66

| Field | brave (2)<br>full (planned) | chrome (15)<br>full (planned) | edge (14)<br>full (planned) | firefox (2)<br>full (planned) | edge (14)<br>full (session) | brave (2)<br>lite | chrome (15)<br>lite | edge (14)<br>lite | firefox (2)<br>lite | Reason codes |
|---|---|---|---|---|---|---|---|---|---|---|
| `locale` | exact | exact | exact | exact | exact | exact | exact | exact | exact | - |
| `timezone` | exact | exact | exact | exact | exact | exact | exact | exact | exact | - |

### Theme and media queries

- full (planned): exact 227, approximate 2; reasons `mechanism-limited` (2); 1 of 9 fields not reported
- full (session): exact 70, approximate 14, unsupported 14; reasons `delegate-missing` (14), `no-evidence` (14); 1 of 9 fields not reported
- lite: reported 196, approximate 33, unsupported 3; reasons `mechanism-limited` (33), `no-mechanism` (3); 1 of 9 fields not reported

| Field | brave (2)<br>full (planned) | chrome (15)<br>full (planned) | edge (14)<br>full (planned) | firefox (2)<br>full (planned) | edge (14)<br>full (session) | brave (2)<br>lite | chrome (15)<br>lite | edge (14)<br>lite | firefox (2)<br>lite | Reason codes |
|---|---|---|---|---|---|---|---|---|---|---|
| `css.media` | - | - | - | - | - | approximate | approximate | approximate | approximate | lite: mechanism-limited |
| `theme.accentColor` | - | - | exact 1, not reported 13 | - | unsupported 1, not reported 13 | - | - | unsupported 1, not reported 13 | - | full (session): delegate-missing; lite: no-mechanism |
| `theme.colorScheme` | exact | exact | exact | exact | exact | reported | reported | reported | reported | - |
| `theme.contrast` | exact | exact | exact | approximate | exact | reported | reported | reported | reported | full (planned): mechanism-limited |
| `theme.forcedColors` | exact | exact | exact | exact | exact | reported | reported | reported | reported | - |
| `theme.invertedColors` | exact | exact | exact | exact | approximate | reported | reported | reported | reported | full (session): no-evidence |
| `theme.reducedMotion` | exact | exact | exact | exact | exact | reported | reported | reported | reported | - |
| `theme.reducedTransparency` | exact | exact | exact | exact | exact | reported | reported | reported | unsupported | lite: no-mechanism |
| `theme.ref` | exact | exact | exact 13, not reported 1 | - | unsupported 13, not reported 1 | - | - | - | - | full (session): delegate-missing |

### Input

- full (planned): exact 99, reported 3, approximate 28, unsupported 4; reasons `mechanism-limited` (28), `not-applied` (4)
- full (session): exact 42, approximate 14; reasons `mechanism-limited` (14); 1 of 5 fields not reported
- lite: exact 33, reported 69, approximate 28, unsupported 35; reasons `no-mechanism` (35), `mechanism-limited` (28)

| Field | brave (2)<br>full (planned) | chrome (15)<br>full (planned) | edge (14)<br>full (planned) | firefox (2)<br>full (planned) | edge (14)<br>full (session) | brave (2)<br>lite | chrome (15)<br>lite | edge (14)<br>lite | firefox (2)<br>lite | Reason codes |
|---|---|---|---|---|---|---|---|---|---|---|
| `input.hover` | exact | exact | exact | unsupported | exact | reported | reported | reported | reported | full (planned): not-applied |
| `input.keyboardLayout` | approximate | reported 3, approximate 12 | approximate | exact | approximate | approximate | reported 3, approximate 12 | approximate | unsupported | full (planned): mechanism-limited; full (session): mechanism-limited; lite: mechanism-limited, no-mechanism |
| `input.pen` | - | - | - | exact | - | unsupported | unsupported | unsupported | unsupported | lite: no-mechanism |
| `input.pointer` | exact | exact | exact | unsupported | exact | reported | reported | reported | reported | full (planned): not-applied |
| `input.touch` | exact | exact | exact | exact | exact | exact | exact | exact | exact | - |

### CPU and memory

- full (planned): exact 45, reported 2
- full (session): exact 4, unsupported 20; reasons `delegate-missing` (20)
- lite: exact 8, unsupported 39; reasons `no-mechanism` (39)

| Field | brave (2)<br>full (planned) | chrome (15)<br>full (planned) | edge (14)<br>full (planned) | firefox (2)<br>full (planned) | edge (14)<br>full (session) | brave (2)<br>lite | chrome (15)<br>lite | edge (14)<br>lite | firefox (2)<br>lite | Reason codes |
|---|---|---|---|---|---|---|---|---|---|---|
| `cpu.enforceCores` | - | exact 2, not reported 13 | exact 4, not reported 10 | - | unsupported 4, not reported 10 | - | unsupported 2, not reported 13 | unsupported 4, not reported 10 | - | full (session): delegate-missing; lite: no-mechanism |
| `cpu.hardwareConcurrency` | - | exact 2, not reported 13 | exact 4, not reported 10 | - | exact 4, not reported 10 | - | exact 2, not reported 13 | exact 4, not reported 10 | - | - |
| `memory.deviceMemoryGB` | - | - | reported 2, not reported 12 | - | unsupported 2, not reported 12 | - | - | exact 2, not reported 12 | - | full (session): delegate-missing |
| `memory.diskGB` | exact | exact | exact | exact | unsupported | unsupported | unsupported | unsupported | unsupported | full (session): delegate-missing; lite: no-mechanism |

### Performance shaping

- full (planned): exact 70, reported 90, approximate 3, unsupported 37; reasons `no-evidence` (31), `unknown-input` (7), `no-mechanism` (2)
- full (session): reported 45, approximate 14, unsupported 35; reasons `no-evidence` (28), `delegate-missing` (15), `not-applied` (4)
- lite: unsupported 100; reasons `no-mechanism` (100); 7 of 11 fields not reported

| Field | brave (2)<br>full (planned) | chrome (15)<br>full (planned) | edge (14)<br>full (planned) | firefox (2)<br>full (planned) | edge (14)<br>full (session) | brave (2)<br>lite | chrome (15)<br>lite | edge (14)<br>lite | firefox (2)<br>lite | Reason codes |
|---|---|---|---|---|---|---|---|---|---|---|
| `performance.clock` | exact | exact | exact | unsupported | approximate | unsupported | unsupported | unsupported | unsupported | full (planned): no-mechanism; full (session): no-evidence; lite: no-mechanism |
| `performance.cores` | - | exact 1, approximate 1, not reported 13 | exact 2, approximate 2, not reported 10 | - | unsupported 4, not reported 10 | - | - | - | - | full (planned): unknown-input; full (session): not-applied |
| `performance.cpuThrottle` | unsupported | unsupported | unsupported | exact | unsupported | unsupported | unsupported | unsupported | unsupported | full (planned): no-evidence; full (session): no-evidence; lite: no-mechanism |
| `performance.gpu.predicted` | - | unsupported 2, not reported 13 | unsupported 2, not reported 12 | - | unsupported 2, not reported 12 | - | - | - | - | full (planned): unknown-input; full (session): unknown-input |
| `performance.gpu.predicted.webgl.*` (3 fields) | reported 3, not reported 3 | reported 24, not reported 21 | reported 27, not reported 15 | - | reported 27, not reported 15 | - | - | - | - | - |
| `performance.gpu.predicted.webgpu.*` (2 fields) | reported 2, not reported 2 | reported 16, not reported 14 | reported 18, not reported 10 | - | reported 18, not reported 10 | - | - | - | - | - |
| `performance.gpuClock` | exact | exact | exact | exact | unsupported | unsupported | unsupported | unsupported | unsupported | full (session): delegate-missing; lite: no-mechanism |
| `performance.refreshRate` | - | - | exact 1, not reported 13 | - | unsupported 1, not reported 13 | - | - | unsupported 1, not reported 13 | - | full (session): delegate-missing; lite: no-mechanism |

### Fonts

- full (planned): exact 32, approximate 2; reasons `browser-modified` (2); 1 of 4 fields not reported
- full (session): unsupported 13; reasons `delegate-missing` (13); 3 of 4 fields not reported
- lite: unsupported 32; reasons `no-mechanism` (32); 3 of 4 fields not reported

| Field | brave (2)<br>full (planned) | chrome (15)<br>full (planned) | edge (14)<br>full (planned) | firefox (2)<br>full (planned) | edge (14)<br>full (session) | brave (2)<br>lite | chrome (15)<br>lite | edge (14)<br>lite | firefox (2)<br>lite | Reason codes |
|---|---|---|---|---|---|---|---|---|---|---|
| `fonts` | - | - | - | - | - | unsupported | unsupported | unsupported 13, not reported 1 | unsupported | lite: no-mechanism |
| `fonts.addOns` | - | - | - | exact | - | - | - | - | - | - |
| `fonts.extra` | - | - | - | exact | - | - | - | - | - | - |
| `fonts.ref` | approximate | exact | exact 13, not reported 1 | - | unsupported 13, not reported 1 | - | - | - | - | full (planned): browser-modified; full (session): delegate-missing |

### Network

- full (planned): exact 196, unsupported 12; reasons `not-applied` (10), `no-mechanism` (2)
- full (session): approximate 56, unsupported 28; reasons `no-evidence` (56), `delegate-missing` (14), `not-applied` (14); 5 of 11 fields not reported
- lite: unsupported 363; reasons `no-mechanism` (363)

| Field | brave (2)<br>full (planned) | chrome (15)<br>full (planned) | edge (14)<br>full (planned) | firefox (2)<br>full (planned) | edge (14)<br>full (session) | brave (2)<br>lite | chrome (15)<br>lite | edge (14)<br>lite | firefox (2)<br>lite | Reason codes |
|---|---|---|---|---|---|---|---|---|---|---|
| `network.dns.dnsOverHttps` | exact | exact | exact | unsupported | unsupported | unsupported | unsupported | unsupported | unsupported | full (planned): not-applied; full (session): not-applied; lite: no-mechanism |
| `network.dns.httpsRecords` | exact | exact | exact | unsupported | unsupported | unsupported | unsupported | unsupported | unsupported | full (planned): not-applied; full (session): delegate-missing; lite: no-mechanism |
| `network.dns.map` | - | - | - | unsupported | - | unsupported | unsupported | unsupported | unsupported | full (planned): not-applied; lite: no-mechanism |
| `network.protocols.forceQuicOn` | - | - | - | unsupported | - | unsupported | unsupported | unsupported | unsupported | full (planned): not-applied; lite: no-mechanism |
| `network.protocols.http2` | exact | exact | exact | exact | approximate | unsupported | unsupported | unsupported | unsupported | full (session): no-evidence; lite: no-mechanism |
| `network.protocols.http3` | exact | exact | exact | exact | approximate | unsupported | unsupported | unsupported | unsupported | full (session): no-evidence; lite: no-mechanism |
| `network.tls.encryptedClientHello` | exact | exact | exact | exact | approximate | unsupported | unsupported | unsupported | unsupported | full (session): no-evidence; lite: no-mechanism |
| `network.tls.postQuantumKeyAgreement` | exact | exact | exact | exact | approximate | unsupported | unsupported | unsupported | unsupported | full (session): no-evidence; lite: no-mechanism |
| `network.trust.clientCertificates` | - | - | - | unsupported | - | unsupported | unsupported | unsupported | unsupported | full (planned): not-applied; lite: no-mechanism |
| `network.trust.extraRoots` | - | - | - | exact | - | unsupported | unsupported | unsupported | unsupported | lite: no-mechanism |
| `network.trust.treatAsSecure` | - | - | - | unsupported | - | unsupported | unsupported | unsupported | unsupported | full (planned): no-mechanism; lite: no-mechanism |

### Permissions

- full (planned): exact 37
- full (session): exact 4, approximate 14; reasons `no-evidence` (14)
- lite: exact 2, reported 35

| Field | brave (2)<br>full (planned) | chrome (15)<br>full (planned) | edge (14)<br>full (planned) | firefox (2)<br>full (planned) | edge (14)<br>full (session) | brave (2)<br>lite | chrome (15)<br>lite | edge (14)<br>lite | firefox (2)<br>lite | Reason codes |
|---|---|---|---|---|---|---|---|---|---|---|
| `permissions.geolocation` | - | - | exact 2, not reported 12 | - | exact 2, not reported 12 | - | - | exact 2, not reported 12 | - | - |
| `permissions.notifications` | - | - | exact 2, not reported 12 | - | exact 2, not reported 12 | - | - | reported 2, not reported 12 | - | - |
| `permissions.prompts` | exact | exact | exact | exact | approximate | reported | reported | reported | reported | full (session): no-evidence |

### GPU identity and decisions

- full (planned): exact 41, approximate 173; reasons `unknown-input` (117), `host-limited` (56); 1 of 19 fields not reported
- full (session): approximate 94, unsupported 14; reasons `unknown-input` (60), `no-evidence` (20), `delegate-missing` (14); 1 of 19 fields not reported
- lite: unsupported 52; reasons `no-mechanism` (52); 17 of 19 fields not reported

| Field | brave (2)<br>full (planned) | chrome (15)<br>full (planned) | edge (14)<br>full (planned) | firefox (2)<br>full (planned) | edge (14)<br>full (session) | brave (2)<br>lite | chrome (15)<br>lite | edge (14)<br>lite | firefox (2)<br>lite | Reason codes |
|---|---|---|---|---|---|---|---|---|---|---|
| `gpu.backend` | exact | exact 12, not reported 3 | exact | - | approximate | - | - | - | - | full (session): no-evidence |
| `gpu.decisions` | - | - | - | - | - | unsupported | unsupported 10, not reported 5 | unsupported 12, not reported 2 | - | lite: no-mechanism |
| `gpu.decisions.featureStatus.*` (13 fields) | approximate 4, not reported 22 | approximate 46, not reported 149 | approximate 50, not reported 132 | - | approximate 50, not reported 132 | - | - | - | - | full (planned): unknown-input; full (session): unknown-input |
| `gpu.decisions.workarounds` | exact | exact 5, approximate 7, not reported 3 | exact 6, approximate 8 | - | approximate | - | - | - | - | full (planned): unknown-input; full (session): no-evidence, unknown-input |
| `gpu.gpuInfo` | approximate | approximate 12, not reported 3 | approximate | - | approximate | - | - | - | - | full (planned): host-limited; full (session): host-limited |
| `gpu.powerPreference` | - | - | approximate 2, not reported 12 | - | approximate 2, not reported 12 | unsupported | unsupported 12, not reported 3 | unsupported | - | full (planned): unknown-input; full (session): unknown-input; lite: no-mechanism |
| `gpu.ref` | approximate | approximate 12, not reported 3 | approximate | - | unsupported | - | - | - | - | full (planned): host-limited; full (session): delegate-missing |

### WebGL

- full (planned): reported 972
- full (session): reported 484, approximate 2; reasons `host-limited` (2)
- lite: reported 968, unsupported 4; reasons `no-mechanism` (4)

| Field | brave (2)<br>full (planned) | chrome (15)<br>full (planned) | edge (14)<br>full (planned) | firefox (2)<br>full (planned) | edge (14)<br>full (session) | brave (2)<br>lite | chrome (15)<br>lite | edge (14)<br>lite | firefox (2)<br>lite | Reason codes |
|---|---|---|---|---|---|---|---|---|---|---|
| `gpu.webgl.contextAttributes` | reported | reported 12, not reported 3 | reported | - | reported | reported | reported 12, not reported 3 | reported | - | - |
| `gpu.webgl.extensions` | reported | reported 12, not reported 3 | reported | - | reported | reported | reported 12, not reported 3 | reported | - | - |
| `gpu.webgl.params.*` (27 fields) | reported | reported 320, not reported 85 | reported 374, not reported 4 | - | reported 372, approximate 2, not reported 4 | reported | reported 320, not reported 85 | reported 374, not reported 4 | - | full (session): host-limited |
| `gpu.webgl.precision` | reported | reported 12, not reported 3 | reported | - | reported | reported | reported 12, not reported 3 | reported | - | - |
| `gpu.webgl.renderer` | reported | reported 12, not reported 3 | reported | - | reported | reported | reported 12, not reported 3 | reported | - | - |
| `gpu.webgl.unmaskedRenderer` | reported | reported 12, not reported 3 | reported | - | reported | reported | reported 10, unsupported 2, not reported 3 | reported 12, unsupported 2 | - | lite: no-mechanism |
| `gpu.webgl.unmaskedVendor` | reported | reported 12, not reported 3 | reported | - | reported | reported | reported 12, not reported 3 | reported | - | - |
| `gpu.webgl.vendor` | reported | reported 12, not reported 3 | reported | - | reported | reported | reported 12, not reported 3 | reported | - | - |
| `gpu.webgl.version` | reported | reported 12, not reported 3 | reported | - | reported | reported | reported 12, not reported 3 | reported | - | - |

### WebGL 2

- full (planned): reported 1664
- full (session): reported 826, approximate 6; reasons `host-limited` (6)
- lite: reported 1664

| Field | brave (2)<br>full (planned) | chrome (15)<br>full (planned) | edge (14)<br>full (planned) | firefox (2)<br>full (planned) | edge (14)<br>full (session) | brave (2)<br>lite | chrome (15)<br>lite | edge (14)<br>lite | firefox (2)<br>lite | Reason codes |
|---|---|---|---|---|---|---|---|---|---|---|
| `gpu.webgl2.contextAttributes` | reported | reported 12, not reported 3 | reported | - | reported | reported | reported 12, not reported 3 | reported | - | - |
| `gpu.webgl2.extensions` | reported | reported 12, not reported 3 | reported | - | reported | reported | reported 12, not reported 3 | reported | - | - |
| `gpu.webgl2.params.*` (55 fields) | reported | reported 654, not reported 171 | reported 764, not reported 6 | - | reported 758, approximate 6, not reported 6 | reported | reported 654, not reported 171 | reported 764, not reported 6 | - | full (session): host-limited |
| `gpu.webgl2.precision` | reported | reported 12, not reported 3 | reported | - | reported | reported | reported 12, not reported 3 | reported | - | - |
| `gpu.webgl2.renderbufferSampleCounts` | reported | reported 10, not reported 5 | reported 12, not reported 2 | - | reported 12, not reported 2 | reported | reported 10, not reported 5 | reported 12, not reported 2 | - | - |
| `gpu.webgl2.version` | reported | reported 12, not reported 3 | reported | - | reported | reported | reported 12, not reported 3 | reported | - | - |

### WebGPU

- full (planned): reported 220, approximate 76; reasons `unknown-input` (76); 1 of 12 fields not reported
- full (session): reported 110, approximate 38; reasons `unknown-input` (38); 1 of 12 fields not reported
- lite: unsupported 28; reasons `no-mechanism` (28); 11 of 12 fields not reported

| Field | brave (2)<br>full (planned) | chrome (15)<br>full (planned) | edge (14)<br>full (planned) | firefox (2)<br>full (planned) | edge (14)<br>full (session) | brave (2)<br>lite | chrome (15)<br>lite | edge (14)<br>lite | firefox (2)<br>lite | Reason codes |
|---|---|---|---|---|---|---|---|---|---|---|
| `gpu.webgpu` | - | - | - | - | - | unsupported | unsupported 12, not reported 3 | unsupported | - | lite: no-mechanism |
| `gpu.webgpu.adapterInfo.architecture` | reported | reported 12, not reported 3 | reported | - | reported | - | - | - | - | - |
| `gpu.webgpu.adapterInfo.description` | reported | reported 12, not reported 3 | reported | - | reported | - | - | - | - | - |
| `gpu.webgpu.adapterInfo.device` | reported | reported 12, not reported 3 | reported | - | reported | - | - | - | - | - |
| `gpu.webgpu.adapterInfo.isFallbackAdapter` | approximate | approximate 12, not reported 3 | approximate | - | approximate | - | - | - | - | full (planned): unknown-input; full (session): unknown-input |
| `gpu.webgpu.adapterInfo.subgroupMaxSize` | approximate | approximate 10, not reported 5 | approximate 12, not reported 2 | - | approximate 12, not reported 2 | - | - | - | - | full (planned): unknown-input; full (session): unknown-input |
| `gpu.webgpu.adapterInfo.subgroupMinSize` | approximate | approximate 10, not reported 5 | approximate 12, not reported 2 | - | approximate 12, not reported 2 | - | - | - | - | full (planned): unknown-input; full (session): unknown-input |
| `gpu.webgpu.adapterInfo.vendor` | reported | reported 12, not reported 3 | reported | - | reported | - | - | - | - | - |
| `gpu.webgpu.features` | reported | reported 10, not reported 5 | reported 12, not reported 2 | - | reported 12, not reported 2 | - | - | - | - | - |
| `gpu.webgpu.limits` | reported | reported 12, not reported 3 | reported | - | reported | - | - | - | - | - |
| `gpu.webgpu.preferredCanvasFormat` | reported | reported 12, not reported 3 | reported | - | reported | - | - | - | - | - |
| `gpu.webgpu.wgslLanguageFeatures` | reported | reported 12, not reported 3 | reported | - | reported | - | - | - | - | - |

### GPU rendering and video

- full (planned): reported 96, approximate 136; reasons `host-limited` (136); 1 of 10 fields not reported
- full (session): reported 48, approximate 68; reasons `host-limited` (68); 1 of 10 fields not reported
- lite: unsupported 24; reasons `no-mechanism` (24); 9 of 10 fields not reported

| Field | brave (2)<br>full (planned) | chrome (15)<br>full (planned) | edge (14)<br>full (planned) | firefox (2)<br>full (planned) | edge (14)<br>full (session) | brave (2)<br>lite | chrome (15)<br>lite | edge (14)<br>lite | firefox (2)<br>lite | Reason codes |
|---|---|---|---|---|---|---|---|---|---|---|
| `gpu.render.pixels` | approximate | approximate 12, not reported 3 | approximate | - | approximate | - | - | - | - | full (planned): host-limited; full (session): host-limited |
| `gpu.render.precision` | approximate | approximate 12, not reported 3 | approximate | - | approximate | - | - | - | - | full (planned): host-limited; full (session): host-limited |
| `gpu.render.timing` | approximate | approximate 12, not reported 3 | approximate | - | approximate | - | - | - | - | full (planned): host-limited; full (session): host-limited |
| `gpu.video` | - | - | - | - | - | unsupported | unsupported 10, not reported 5 | unsupported 12, not reported 2 | - | lite: no-mechanism |
| `gpu.video.decodingInfo` | reported | reported 10, not reported 5 | reported 12, not reported 2 | - | reported 12, not reported 2 | - | - | - | - | - |
| `gpu.video.encodingInfo` | reported | reported 10, not reported 5 | reported 12, not reported 2 | - | reported 12, not reported 2 | - | - | - | - | - |
| `gpu.video.hardwareDecode` | approximate | approximate 12, not reported 3 | approximate | - | approximate | - | - | - | - | full (planned): host-limited; full (session): host-limited |
| `gpu.video.systemInfoVideoDecoding` | approximate | approximate 10, not reported 5 | approximate 12, not reported 2 | - | approximate 12, not reported 2 | - | - | - | - | full (planned): host-limited; full (session): host-limited |
| `gpu.video.videoDecoderConfig` | reported | reported 10, not reported 5 | reported 12, not reported 2 | - | reported 12, not reported 2 | - | - | - | - | - |
| `gpu.video.videoEncoderConfig` | reported | reported 10, not reported 5 | reported 12, not reported 2 | - | reported 12, not reported 2 | - | - | - | - | - |

### Platform surface and engine areas

- full (planned): no cells; 15 of 15 fields not reported
- full (session): no cells; 15 of 15 fields not reported
- lite: exact 33, approximate 198, unsupported 259; reasons `no-mechanism` (259), `mechanism-limited` (198)

| Field | brave (2)<br>full (planned) | chrome (15)<br>full (planned) | edge (14)<br>full (planned) | firefox (2)<br>full (planned) | edge (14)<br>full (session) | brave (2)<br>lite | chrome (15)<br>lite | edge (14)<br>lite | firefox (2)<br>lite | Reason codes |
|---|---|---|---|---|---|---|---|---|---|---|
| `area.canvas2d` | - | - | - | - | - | unsupported | unsupported | unsupported | unsupported | lite: no-mechanism |
| `area.css` | - | - | - | - | - | unsupported | unsupported | unsupported | unsupported | lite: no-mechanism |
| `area.fetch` | - | - | - | - | - | approximate | approximate | approximate | approximate | lite: mechanism-limited |
| `area.frames` | - | - | - | - | - | approximate | approximate | approximate | approximate | lite: mechanism-limited |
| `area.layout` | - | - | - | - | - | unsupported | unsupported | unsupported | unsupported | lite: no-mechanism |
| `area.paint` | - | - | - | - | - | unsupported | unsupported | unsupported | unsupported | lite: no-mechanism |
| `area.realm` | - | - | - | - | - | unsupported | unsupported | unsupported | unsupported | lite: no-mechanism |
| `area.surface` | - | - | - | - | - | unsupported | unsupported | unsupported | unsupported | lite: no-mechanism |
| `area.webgl.rendering` | - | - | - | - | - | unsupported | unsupported 12, not reported 3 | unsupported | - | lite: no-mechanism |
| `area.windows` | - | - | - | - | - | approximate | approximate | approximate | approximate | lite: mechanism-limited |
| `area.workers` | - | - | - | - | - | unsupported | unsupported | unsupported | unsupported | lite: no-mechanism |
| `surface.builtins` | - | - | - | - | - | approximate | approximate | approximate | approximate | lite: mechanism-limited |
| `surface.css` | - | - | - | - | - | approximate | approximate | approximate | approximate | lite: mechanism-limited |
| `surface.interfaces` | - | - | - | - | - | approximate | approximate | approximate | approximate | lite: mechanism-limited |
| `surface.secureContext` | - | - | - | - | - | exact | exact | exact | exact | - |

### Automation and session

- full (planned): exact 33; 1 of 2 fields not reported
- full (session): approximate 14; reasons `no-evidence` (14); 1 of 2 fields not reported
- lite: unsupported 66; reasons `no-mechanism` (66)

| Field | brave (2)<br>full (planned) | chrome (15)<br>full (planned) | edge (14)<br>full (planned) | firefox (2)<br>full (planned) | edge (14)<br>full (session) | brave (2)<br>lite | chrome (15)<br>lite | edge (14)<br>lite | firefox (2)<br>lite | Reason codes |
|---|---|---|---|---|---|---|---|---|---|---|
| `automation.agentSignature` | - | - | - | - | - | unsupported | unsupported | unsupported | unsupported | lite: no-mechanism |
| `automation.protocol` | exact | exact | exact | exact | approximate | unsupported | unsupported | unsupported | unsupported | full (session): no-evidence; lite: no-mechanism |

## Profiles by browser

- **brave** (2): win11-26200-brave-rtx5070ti-1440p, win11-26200-brave-rtx5080-1080p
- **chrome** (15): ubuntu-24-04-chrome-1080p, ubuntu-24-04-chrome-1440p, ubuntu-24-04-chrome-4k, win11-26100-chrome-core-ultra7-155h-1080p, win11-26100-chrome-rtx5060ti-1440p, win11-26100-chrome-rtx5070-1080p, win11-26100-chrome-rtx5070ti-1080p, win11-26100-chrome-rtx5080-1080p, win11-26100-chrome-rtx5080-1440p, win11-26200-chrome-core-i7-1165g7-1080p, win11-26200-chrome-rtx5060ti-1080p, win11-26200-chrome-rtx5060ti-1440p, win11-26200-chrome-rtx5070-1440p, win11-26200-chrome-rtx5070ti-4k, win11-26200-chrome-rtx5080-1440p
- **edge** (14): example-win11-edge-rtx5070ti-1440p, example-win11-edge-rtx5070ti-1440p-full, win11-26100-edge-core-i7-1165g7-1080p, win11-26100-edge-rtx5060ti-1080p, win11-26100-edge-rtx5060ti-1440p, win11-26100-edge-rtx5070-1440p, win11-26100-edge-rtx5080-1080p, win11-26100-edge-rtx5080-4k, win11-26200-edge-core-ultra7-155h-1440p, win11-26200-edge-rtx5060ti-1080p, win11-26200-edge-rtx5070-1080p, win11-26200-edge-rtx5070-1440p, win11-26200-edge-rtx5070ti-1440p, win11-26200-edge-rtx5080-1440p
- **firefox** (2): ubuntu-24-04-firefox-1080p, win11-26200-firefox-1080p

## Files

- `capability-matrix.json`: engines, profiles, areas with their per-engine status counts and top reason codes, the per-engine and per-profile summaries, and every field with its area and the engines that report it.
- `profiles/<profile>.json`: the cells of one profile, per engine and field: the status shown, the report status where it differs (planned reports), the reason code, the mechanism and the basis.
