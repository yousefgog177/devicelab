# ADR 0014: The grid and the device farm

- Status: proposed; the current code follows it in per-session host isolation on a single host only: `@devicelab/perf` starts the browser inside a Linux cgroup v2 scope or a Windows job object and reads the limits back (`packages/perf/src/linux-scope.ts`, `windows-job.ts`; opt-in `launch({ perf: { apply: true } })`), and the full-mode planner already marks every value that needs host placement with `delegatedTo: '@devicelab/grid'`. There is no grid coordinator, agent, gRPC service, device farm or `@devicelab/grid` package. The `grid` launch option throws `EB_COMPONENT_MISSING`, and `EB_GRID_PLACEMENT` is reserved. Drafted 2026-12-26, needs owner review
- Records: session placement, the gRPC services, and host isolation (plans/02-architecture.md "ADRs", row 14).
- Scope: placing lite and full sessions on hosts and devices, and isolating them there. The render farm's data protocol is ADR 13. Nothing in this ADR concerns hiding automation or detection.

## Context

- **Plans.**
  - plans/02-architecture.md "Packages": `@devicelab/grid` "schedules sessions across the host pool and device farm by OS, GPU, CPU speed and core count", called by `launch()` when `grid` is set, by the CLI (`devicelab grid status`) and by CI matrices. "Core interfaces → `launch()`": `grid?: boolean | GridPlacement`; `Runtime.grid?: GridClient`. The report schema sketch has `session.host.gridNode`.
  - plans/02 "Process model → Distributed": a grid client talks gRPC with mTLS to a grid coordinator that places by "OS, GPU, CPU speed, cores, device class" onto the reference host pool, the render farm, the device farm and network helpers; "CDP / BiDi / lite IPC tunnelled over gRPC streams". "IPC channels": gRPC over HTTP/2 with mTLS. "Tech stack": Protocol Buffers over gRPC, wire versions negotiated at connect. "Security model": "mTLS between clients, coordinator and hosts; per-tenant host isolation; artefacts encrypted at rest". "Error model": `EB_GRID_PLACEMENT`. "Configuration layering": `DEVICELAB_GRID`.
  - plans/04-full-engine.md: §8 Android over ADB (emulators and farm devices, `launch(p, { device: 'emulator' | 'farm' })`); §9 OS-level virtual devices per session; §11.1–§11.5 resource shaping (cgroup v2 scope under `devicelab.slice` with bubblewrap namespaces, Windows job objects with `KILL_ON_JOB_CLOSE`, per-session macOS VMs, placement on a host "with at least the profile's core count and a CPU fast enough"); §15 the reference host pool, host images, and `devicelab-agent` reporting OS, CPU and benchmark scores, cores, memory, GPU and driver, prepared capabilities and calibration; §16 "every profile is also validated on its own physical device from the device farm".
  - plans/06-graphics.md C1: exact-GPU placement by vendor ID, device ID and driver version.
  - plans/07-performance.md: A4c host preparation (`devicelab doctor --performance`); B2 core confinement on the grid host (Windows: `SetProcessDefaultCpuSets` by `EfficiencyClass`, applied by the grid agent; Linux: delegated cgroup, agent without root); C2 memory limits; E1 GPU clocks locked to the device's.
  - plans/08-validation.md "Hardware pools" (GitHub runners, reference host pool "every OS × every GPU vendor × 2 hosts", GPU runners "one per profile GPU", device farm "one device per profile") and "Accuracy against real devices" (the device adapter drives the device's unmodified browser through `@devicelab/instrumentation`; captures on mains power with nominal thermal state).
  - plans/09-developer-experience-and-release.md: `grid: boolean | GridOptions` (both engines), `grid: { endpoint, token }` and `renderFarm` in the configuration file, `EB_GRID_NO_HOST` ("queue position and estimated wait"), `devicelab grid status [--profile]`, grid tokens from environment variables, and "devicelab Cloud" after v1.0.
  - plans/01-research.md R13: the host grid and the device farm as research questions; exit check R13.1. PLAN.md "Milestones": the grid and device farm grow after v1.0; resource containers for cores and memory are an M1 item.
- **Research.** research/infrastructure.md §5: `host-grid-any` (placement by capability labels published by `devicelab doctor`; prior art Selenium Grid, Kubernetes node affinity, Nomad constraints) and `device-farm-any` (AWS Device Farm, DeviceFarmer/STF; no accounts created). §6 the privilege tiers per OS (once per host as root or Administrator; per session delegated; Apple entitlements). §7 doctor checks, ending "Profiles that need a missing mechanism fail placement on that host". research/gpu-identity-options.md §8: the GPU tiers and "any host whose GPU is a superset of the profile".
- **Code.**
  - Placement inputs. `HostInfo` (`packages/full/src/types.ts` 184–196: OS, OS version, arch, GPU, GPU count, logical CPUs) is supplied by the caller (`launch({ host })`, `packages/devicelab/src/launch.ts` 153 and 484–492); only OS and arch are detected. `planGpuMechanisms` picks the `hardware` tier when the host GPU's PCI ids and driver equal the profile's, else `identity` (`packages/graphics/src/mechanisms.ts` 1799–1830); the host GPU's part is used "when the grid knows it" (1761).
  - Delegated entries. The full-mode planner records host needs as entries with mechanism `grid` or `host` and `delegatedTo: '@devicelab/grid'`: `gpu.ref` on the identity tier (`grid:superset-gpu-host`), `gpu.secondary` (`grid:dual-gpu-host`) (`packages/full/src/plan/gpu.ts` 85–95, 225–238), the OS (`grid:host-os`), `fonts.ref`, `fonts.addOns`, `theme.ref` and `performance.refreshRate` (`plan/chromium.ts` 494, 1606, 1632–1645), and user-agent host values (`plan/user-agent.ts` 203). With no grid in the session, `lifecycle.ts` 1178–1185 makes each `unsupported` / `delegate-missing`.
  - Isolation executors. `linux-scope.ts`: a `systemd-run --user --scope` transient unit (`--slice=devicelab.slice` by default, `resources.ts` 499) or a delegated child cgroup, read back from the cgroup files, no root. `windows-job.ts` and `windows-job-helper.ts`: a job object created around a suspended process, read back with `IsProcessInJob`, no elevation; `KILL_ON_JOB_CLOSE` is deliberately never set. `frequency-cap.ts` and `gpu-clocks.ts` only plan commands (`executed` is always false, `plan.ts`). Without `perf.apply`, host entries are `unsupported` / `not-applied` with `delegatedTo: 'grid agent (plans/04 section 11)'` (`packages/devicelab/src/perf.ts` 503–556).
  - Not built. `grid` is in `NOT_AVAILABLE` (`launch.ts` 417–445, throws `EB_COMPONENT_MISSING`); the `grid` and `renderFarm` configuration keys are accepted and ignored (`config.ts` 192–205); `EB_GRID_PLACEMENT` is documented as reserved (`errors.ts` 147–150, docs/errors.md). The report's `session.host` has only `os` and `arch` (`packages/schema/src/report.ts` 331). `@devicelab/instrumentation` has pipe and WebSocket transports and `discoverCdpWebSocketUrl` for an ADB-forwarded endpoint (`transport.ts` 7–141), but no ADB device management.
- **Related ADRs.** ADR 8 (superset placement avoids host-limited GPU entries). ADR 10 (`host` mechanism; `delegate-missing`, `not-applied`, `host-limited`). ADR 13 (farm workers are grid capacity). ADR 3 (browser cache on hosts). docs/adr/notes/config-precedence-conflict.md (where `grid` sits in configuration precedence).

## Decision (proposed)

### 1. Parts
- **Coordinator** (`@devicelab/grid` server): inventory, placement, leases, queues and tenancy. It never runs sessions.
- **Agent** (`devicelab-agent`, plans/04 §15.2) on every host: reference hosts, GPU runners, farm workers (ADR 13) and device hosts (a machine with phones or tablets attached over USB). It publishes inventory, runs sessions, and executes host mechanisms.
- **Client** (the `grid` part of `devicelab`): turns a profile into a placement request and connects the session's protocol channel through the lease.

### 2. Inventory: what an agent publishes
- Facts, read by the agent: OS and build; CPU model, logical CPUs and core types (`HostCpuSets`, `resources.ts` 53–65); memory; every GPU's PCI ids, driver version and resolved GPU part; GPU count; displays and refresh rates; attached devices (serial, model, OS, browser versions).
- Capabilities, from `devicelab doctor` records (research/infrastructure.md §7): cgroup delegation, job objects, virtual-device modules and drivers, packet shaper, clock control, elevation, macOS virtualisation; cached browsers (ADR 3); calibration records per browser version (plans/07 A2).
- An agent republishes on change and heartbeats with load. A host that misses heartbeats is drained, and its leases end with an error.

### 3. Placement: the planner decides, the grid ranks
- **Requirements come from the plan, not a separate rule set.** For each candidate host, the client (or the coordinator, with the same code) runs the engine's planner against that host's `HostInfo` and counts the entries that would end `delegate-missing`, `host-limited` or `not-applied`. This reuses the entries the full-mode planner already writes (Context, "Delegated entries"), so placement and the report can never disagree.
- **Hard filters:** the profile's OS family for full mode (a Windows profile needs a Windows host); every capability a planned mechanism needs; at least the profile's logical CPUs; the profile's GPU and driver when `gpu: 'farm'` (ADR 13), when `require` names `gpu`, or for exact-GPU suites (plans/06 C1).
- **Ranking:** GPU tier `hardware` before `native` before `identity` on a superset host (ADR 8, research §8); then the fewest non-`exact` planned entries; then a CPU that reaches the calibrated rate by throttling (plans/04 §11.5); then load.
- **`grid: { require: [...] }`** turns named soft criteria (`os`, `gpu`, `cores`, `cpu`, `display`, `device`) into hard filters. `grid: true` places with the defaults.
- **No match** fails with `EB_GRID_PLACEMENT`, naming the unmet requirements. **No free host** queues the request until `timeout` (open question 3).

### 4. gRPC services (Protocol Buffers, mTLS, version negotiated at connect)
| Service | Called by | Methods (proposed names) |
|---|---|---|
| `Placement` | client, CLI | `Place(profile summary, requirements) → Lease`, `Release`, `Queue` (position, estimate) |
| `Session` | client | `Attach(lease)`: a bidirectional stream carrying the protocol channel (CDP, BiDi or lite IPC frames), the report, and artefact chunks |
| `Agent` | agent | `Register(inventory)`, `Heartbeat`, `Assignments` (a server stream: the agent dials out, so hosts behind NAT need no inbound port) |
| `Inventory` | CLI, dashboard | `ListHosts`, `ListDevices`, `Match(profile)` for `devicelab grid status --profile` |
- The browser keeps `--remote-debugging-pipe` on the agent; the agent bridges the pipe to the `Session` stream, so no debugging port opens on any host. On the client, the stream is one more `Transport` for `@devicelab/instrumentation` next to `PipeTransport` and `WebSocketTransport`.
- A session's network lab, if any, runs on the agent host, so the browser still reaches it on loopback. The client drives it over the same stream.
- The farm's render data does not use these services (ADR 13 §4). Placement hands out its credential.

### 5. Host isolation
- **Per session, on every host (implemented on one host today):** the browser process tree runs in a container that carries the profile's limits and is read back: a cgroup v2 scope on Linux, a job object on Windows (`linux-scope.ts`, `windows-job.ts`). Planned and not built: bubblewrap mount and network namespaces on Linux (plans/04 §11.2), a per-session OS user from a session-user pool on Windows (plans/04 §15.2), and a per-session VM on macOS (plans/04 §11.4).
- **Per tenant:** a host serves one tenant at a time. Between tenants, the agent deletes session directories and user-data directories, removes virtual devices (plans/04 §9.2), runs the undo commands of every frequency cap and GPU clock lock it applied (`frequency-cap.ts`, `gpu-clocks.ts`), and resets the GPU device. Artefacts are encrypted at rest with a per-tenant key.
- **Privilege:** once-per-host setup (drivers, modules, delegation drop-ins) is part of the host image (plans/04 §15.2; research/infrastructure.md §6). Sessions run unprivileged. The agent alone holds the rights for clock control and the shaper.
- **(Deviation, kept.)** plans/04 §11.3 sets `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`. The code never sets it, so closing the helper's handle cannot kill the tree, and the agent ends the tree with `TerminateJobObject` instead. plans/07 B2's Windows CPU sets are not implemented: confinement uses job affinity (`JOB_OBJECT_LIMIT_AFFINITY`).

### 6. The device farm
- Devices are capacity of the agent they are attached to. One session holds a whole device.
- Android: ADB, the DevTools abstract socket forwarded with `adb forward`, then CDP (plans/04 §8.1); `devicelab devices prepare` once per device. iOS and macOS Safari: safaridriver (plans/08 "Accuracy against real devices"). Desktop and laptop devices are ordinary hosts with an agent.
- Farm devices run their browser unmodified as ground truth (plans/08). Between sessions the agent clears browser data and restores device settings it changed (`settings put`, `wm size`, `uimode`).
- Performance captures need mains power and nominal thermal state, which the agent reads and records with each capture. A device not in that state is not placed for performance suites.

### 7. Report
- `session.host` gains `id`, `gridNode`, `tenantIsolation` (the isolation actually applied) and, for devices, `device: { serial, model }`. The schema change is additive (`report.ts` 331 is a loose object).
- Entries with `delegatedTo: '@devicelab/grid'` are resolved by the agent's read-back, not by placement alone. Being placed on a matching host is a plan, and only the agent's read-back makes the entry `exact` (ADR 10 §4).

## Alternatives considered
- **Selenium Grid (or a WebDriver hub) as the grid.** Mature capability routing (research §5), but it routes WebDriver sessions only: no lite IPC, no host-mechanism execution, no read-back. Rejected as the core; a WebDriver front end could be added later.
- **Kubernetes or Nomad scheduling.** Good for Linux containers, but GPU-driver pinning, Windows desktop sessions, macOS VMs and USB-attached phones fit poorly, and the planner-based ranking would still be needed. Rejected for the first version.
- **A hand-written requirements table per profile field.** Simpler to read, but it would duplicate what the planners already know and could drift from the report. Rejected in favour of §3.
- **Hosted device clouds (AWS Device Farm, BrowserStack) instead of an owned farm.** No hardware to own, but no control of drivers, thermal state or the browser launch, and none support host mechanisms. Kept as an optional "device cloud" source for captures (plans/06 L1), not as placement capacity.

## Consequences
- The grid reuses the planners and the perf executors. Code written for a single host carries over: the agent calls the same `perfContainer` path `launch()` uses with `perf.apply`.
- Placement cost grows with candidates × planning time. Planning is pure data and fast, but this is unmeasured, so the coordinator may need to pre-filter by OS and GPU first.
- `HostInfo` must grow (displays, fonts, core types, capabilities) for placement to see what the planners need.
- Until the grid exists, host-dependent entries stay `unsupported` / `delegate-missing`, and the README and docs should keep saying so.
- plans/04 §11.3 (`KILL_ON_JOB_CLOSE`) and plans/07 B2 (Windows CPU sets) should be updated to match the code, or the code changed, once the owner decides.

## Open questions
1. **Placement source.** Rank by running the planner against each candidate host (recommended), or keep a separate requirements table?
2. **Who runs the planner.** On the client, which already has profiles and data (recommended for the first version), or on the coordinator, which then needs the profile repository?
3. **Error codes.** plans/02 and the code use `EB_GRID_PLACEMENT`, and plans/09 adds `EB_GRID_NO_HOST`. Keep one code with a `reason` of `no-match` or `busy`, the latter carrying queue position (recommended), or two codes?
4. **Option names.** plans/04 §8 uses `device: 'emulator' | 'farm'`, and plans/09 uses `devices` for simulated devices and `grid` for placement. Fold device selection into `grid: { device: ... }` (recommended), or keep a separate `device` option?
5. **Tenancy.** One tenant per host at a time (recommended), or concurrent tenants on large hosts, isolated by VMs only?
6. **Windows isolation.** Add a session-user pool and CPU sets (plans/04 §15.2, plans/07 B2), or accept job objects with affinity, as the code does, until a probe shows a difference? Recommended: keep job objects and probe CPU sets on a hybrid CPU first.
7. **Linux namespaces.** Add bubblewrap around the browser in the scope (plans/04 §11.2), recommended before any multi-tenant use, or rely on the scope and the browser's sandbox alone?
8. **When.** The plans put the grid after v1.0. Confirm that the M1 resource containers stay single-host (as built) and that this ADR stays proposed until a coordinator exists (recommended).
