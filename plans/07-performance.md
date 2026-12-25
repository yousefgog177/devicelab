# Sub-plan 7: Performance shaping

## Goal
Make the emulated environment run like the target device: its CPU speed, its number and kind of cores, its memory, its storage, its GPU, its network and its display timing, so performance-sensitive behaviour (animations, heavy scripts, loading, low-memory paths, adaptive quality) can be tested realistically and repeatably, in both engines, with every shaping decision measured and reported.

## How to read this plan
Every feature follows the same layout, sized to the feature:
- **Expected behaviour and specs:** what the page and the test observe.
- **Technologies and components.**
- **Architecture:** with diagrams where they help.
- **Technique:** the one mechanism devicelab uses for that item in each engine, described completely.
- **Configuration and platforms.**
- **Usage:** profile keys, `launch()` options, `env` and `page` calls, CLI commands, and what the applied report shows.
- **Performance:** budgets for the shaping itself.
- **Technical constraints:** facts about the technology.
- **Testing and acceptance criteria:** methods and numbers.

## The shaping stack at a glance
```text
                 profile: cpu, gpu, display, memory, storage, network parts + performance section
                                              │
                            @devicelab/perf: planner + calibration store
                                              │
        ┌──────────────────────── full mode ──┴── lite mode ───────────────────────────┐
        │ device-matched grid host                     │ the lite clock                 │
        │  ├ CPU: frequency-capped host CPU            │  ├ CPU: task-duration scaling   │
        │  ├ cores: OS core confinement                │  ├ cores: sized thread pools    │
        │  ├ memory: OS hard limit on the tree         │  ├ memory: per-group heap limits│
        │  ├ storage: OS I/O rate limit                │  ├ storage: token-bucket I/O    │
        │  ├ GPU: the profile's GPU at its clocks      │  ├ GPU: GPU-time scaling        │
        │  ├ display: EDID-emulated display, vsync     │  ├ frames: exact frame loop     │
        │  └ network: per-session packet shaper        │  └ network: same shaper         │
        └───────────────────────────────────────────────┴────────────────────────────────┘
                                              │
              applied report `performance` section: technique, values, measured effect
```

## Profile keys
```json
"performance": {
  "cpu": { "mode": "calibrated", "rate": null, "rateSchedule": [] },
  "cores": { "enforce": true, "hybrid": "match" },
  "clock": "real",
  "dilation": null,
  "gpu": { "clocks": "device" },
  "throttling": { "background": "browser-default", "energySaver": false, "memorySaver": false }
},
"memory": { "deviceMemoryGB": 8, "enforceGB": 16, "swapGB": 0 },
"storage": { "diskGB": 512, "freeGB": 180, "readMBps": 3500, "writeMBps": 3000 },
"display": { "ref": "display/1440p-125pct", "refreshRate": 144 }
```
- `performance.cpu.mode`: `"calibrated"` (rates from the calibration record), `"rate"` (a fixed slowdown factor in `rate`) or `"none"`. `performance.cpuThrottle` is a shorthand for `cpu.mode`.
- `performance.cpu.rateSchedule`: time-varying rates for sustained-load behaviour (thermal throttling on phones), for example `[{ "afterMs": 60000, "rate": 1.4 }]`, measured on the physical device under sustained load.
- `performance.clock`: `"real"`, `"throttled"` (real time with CPU shaping) or `"virtual"`; `dilation` overrides the virtual-time scale.
- Core counts and topology come from the CPU part, refresh rate from the display part, video memory and clocks from the GPU part.

---

## Part A. CPU speed

### A1. Expected behaviour
Script, style, layout and paint take as long as on the target device, so frame budgets, long tasks, input delay and loading timelines match. `performance.now()` durations, Long Tasks, Long Animation Frames and Core Web Vitals reflect the target's speed.

### A2. Calibration

**Benchmarks and categories.**

| Benchmark | What it exercises | Category rate it sets |
|---|---|---|
| Speedometer 3 | DOM and framework work: TodoMVC variants, rich-text editors, charting, news-site workloads | `dom` |
| JetStream | JavaScript and WebAssembly throughput, startup and latency | `js` |
| MotionMark | Canvas, SVG and CSS animation under load | `graphics` |
| devicelab micro-suite | Style recalculation, layout, HTML parsing, `JSON.parse`, regular expressions, Web Crypto, GC pressure | per-component diagnostics |

**Method.**
1. **Target scores:** each benchmark runs on the physical target device in the device farm, in the profile's browser version, and the scores are stored in the CPU part with device ID and date.
2. **Host measurement:** each benchmark runs on the host in the profile's browser (full mode) and in lite mode, with the host quiet (no competing load, fixed power settings, temperatures checked before each run).
3. **Repetitions:** one warm-up run is discarded, then at least 5 measured runs; the score is the median, with a 95% confidence interval from bootstrap resampling. Runs with a coefficient of variation above 3% are repeated up to 10 runs; a host that stays above 3% is marked noisy and leaves the calibration pool.
4. **Rates:** for each category c, `rate_c = score_host,c / score_target,c`. A rate above 1 means the host is faster than the target.
5. **Closed loop:** the benchmarks re-run under shaping, and each rate is corrected by the secant method until the shaped score is within ±5% of the target, up to 4 iterations.
6. **Combined value:** where one value is needed (the full-mode frequency cap), it's the weighted geometric mean of the category rates, with weights recorded in ADR 5.

**Calibration records.** One record per host, engine, browser version and target CPU:
```text
calibration/<hostId>/<engine>/<browser>-<version>/<cpuPart>.json
{ "host": { "cpu": "AMD Ryzen 9 7950X", "os": "linux-6.12", "governor": "userspace", "microcode": "0x...", "kernel": "..." },
  "target": { "cpu": "intel-core-i5-8250u", "device": "device-farm:dev-0142" },
  "scores": { "speedometer3": { "host": 31.2, "target": 9.8, "ci95": [9.6, 10.0] }, "jetstream": { ... }, "motionmark": { ... } },
  "rates": { "dom": 3.18, "js": 2.94, "graphics": 2.51, "combined": 2.88 },
  "technique": { "full": { "frequencyCapMHz": 1850 }, "lite": { "scaling": "per-category" } },
  "verified": { "speedometer3": 10.1, "errorPct": 3.1 },
  "createdAt": "2027-02-01T10:00:00Z" }
```

**Recalibration triggers.** A new browser version; a host change (CPU, kernel, microcode, firmware power settings); a new target score; a failed drift check. The drift check (Speedometer 3, 3 runs) runs weekly on every host and after every devicelab native-core release; a deviation above 5% from the record starts a full recalibration.

**Usage.**
```bash
devicelab calibrate --profile win11-chrome-stable-i5-8250u-1080p   # calibrate this host for the profile's CPU
devicelab calibrate --check                                          # drift check of every record on this host
devicelab calibrate --list                                           # records, ages, verified errors
```

### A3. Full mode technique: frequency-matched host
**How it works.** The grid places the session on a host whose CPU is at least as fast as the target in every category, then caps that host's CPU frequency so the shaped benchmark scores equal the target's. A frequency cap slows every core, every thread and every process of the browser uniformly, keeping the relationship between clock speed, caches and memory latency that a slower CPU has.

**Components and configuration.**

| Host OS | How the cap is set |
|---|---|
| Linux | `cpufreq` sysfs: `scaling_max_freq` and `scaling_min_freq` on the session's cores under the `userspace` or `performance` governor; with `intel_pstate`, `max_perf_pct` and `no_turbo`; with `amd-pstate`, `scaling_max_freq` and boost off |
| Windows | A dedicated devicelab power plan: `powercfg /setacvalueindex <plan> SUB_PROCESSOR PROCFREQMAX <MHz>` and `PROCTHROTTLEMAX <percent>`, processor boost mode disabled, activated for the session |
| macOS | The grid host is the profile's own Mac model, so the CPU is the target's and runs uncapped |

- The cap applies to the cores the session is confined to (Part B), so several capped sessions share a host only when they need the same cap or sit on separate CPU packages.
- Turbo and boost are disabled on capped cores, so results don't depend on temperature.

**Usage.**
```ts
const env = await launch('win11-chrome-stable-i5-8250u-1080p', { engine: 'full' });
env.report().performance.cpu;
// { technique: 'frequency-matched-host', host: 'grid-cpu-04', capMHz: 1850, rates: { combined: 2.88 },
//   record: 'calibration/grid-cpu-04/full/chrome-131/intel-core-i5-8250u.json', verifiedErrorPct: 3.1 }
```

**Performance.** Applying a cap takes under 100 ms; placement under 2 s.

**Technical constraints.** A cap can only slow a CPU, so the grid holds hosts faster than every profile's CPU; microarchitecture differences (cache sizes, branch prediction, vector width) change the relative cost of workloads, which is why calibration is per category and verified on all three benchmarks.

### A4. Lite mode technique: task-duration scaling on the lite clock
**How it works.** The lite event loop measures each task's CPU time on its thread (the thread CPU clock) and attributes it to a category: script, style and layout, or paint. The task's duration on the lite clock becomes `d_lite = d_host × rate_c`.
- Under `clock: 'real'` or `'throttled'`, the loop holds the next task until `d_lite` has passed in wall-clock time, so long tasks, frame drops and input delay appear in real time.
- Under `clock: 'virtual'`, the virtual clock advances by `d_lite` with no waiting. Rates below 1 model a device faster than the host, rates above 1 a slower one, and runs are deterministic.
- Worker threads scale their own tasks the same way.
- Timers, animation frames, media clocks, performance entries and `Date` all read the lite clock, so the page's view of time is consistent.

```text
 task runs on host: 12 ms CPU ──► category 'script', rate 2.9 ──► lite clock += 34.8 ms
 next rAF was due at +16.7 ms ──► that frame is missed, as on the target device
```

**Usage.**
```ts
// calibrated to the profile's CPU
const env = await launch('android14-chrome-stable-pixel6a', { engine: 'lite' });
// a fixed 6× slowdown, matching a team's agreed low-end budget
await launch(profile, { engine: 'lite', performance: { cpu: { mode: 'rate', rate: 6 } } });
// a device faster than this machine, deterministically
await launch('macos15-safari-m4-max', { engine: 'lite', clock: 'virtual' });
// change during a test
await env.update({ performance: { cpu: { mode: 'rate', rate: 2 } } });
```
Report: `performance.cpu` = `{ technique: 'lite-task-scaling', clock: 'virtual', rates: { dom: 3.18, js: 2.94, graphics: 2.51 } }`.

**Performance.** Overhead of measurement and attribution under 1 µs per task.

### A4a. Worked example: calibrating a low-end laptop profile
1. The profile names `cpu/intel-core-i5-8250u`. Its part holds target scores measured on device `dev-0142`: Speedometer 3 = 9.8, JetStream = 112, MotionMark = 410.
2. The grid host `grid-cpu-04` (Ryzen 9 7950X) measures 31.2, 330 and 1030 in Chrome 131. Rates: `dom` 3.18, `js` 2.95, `graphics` 2.51; combined 2.88.
3. Full mode: the planner caps the host's session cores at the frequency that the closed loop converges to (here 1850 MHz after 3 iterations); shaped scores 10.1, 115, 402 — errors +3.1%, +2.7%, −2.0%.
4. Lite mode: the same rates scale script, style-and-layout and paint tasks separately; shaped Speedometer 3 in lite mode = 9.6 (−2.0%).
5. Both records are stored and linked from every session report that uses this profile on this host.

### A4b. Sustained-load behaviour
- Phones and thin laptops slow down under sustained load. The device farm measures each device with a 10-minute JetStream loop and records the score over time; the curve becomes `cpu.rateSchedule` (a step function of elapsed busy time).
- Both techniques apply the schedule: full mode lowers the frequency cap at each step; lite mode raises the scaling rate.
```json
"performance": { "cpu": { "mode": "calibrated", "rateSchedule": [{ "afterMs": 60000, "rate": 1.25 }, { "afterMs": 240000, "rate": 1.6 }] } }
```
- The report lists the schedule and the step in effect at each performance entry's timestamp.

### A4c. Host preparation
`devicelab doctor` checks and reports, per host: frequency-control access (writable `cpufreq` files or power-plan rights), cgroup v2 delegation, job-object nesting, GPU clock control, the EDID emulator's presence and modes, the packet shaper (network namespaces and `tc` on Linux, the WinDivert driver on Windows, `pf` and `dnctl` on macOS), and the calibration records present.
```bash
devicelab doctor --performance
# cpu.frequency: ok (intel_pstate, 800–5400 MHz)   cgroup.delegation: ok   gpu.clocks: ok (nvidia, persistence on)
# display.edid: ok (modes: 1920x1080@60/144, 2560x1440@60/120/144)   network.shaper: ok (netns+netem)
```

### A5. Testing and acceptance
- Calibrated profiles land within ±15% of the target device on Speedometer 3 and JetStream for the M1 devices, in both engines.
- Stability: coefficient of variation of shaped Speedometer 3 scores ≤ 5% over 10 runs.
- Virtual-clock runs are deterministic: 10 repeated runs of the timing suite give identical performance-entry logs.

---

## Part B. Cores

### B1. Expected behaviour
`navigator.hardwareConcurrency` reports the profile's value, and real parallelism matches it: a page that starts `hardwareConcurrency` workers sees them run in parallel up to the target's core count, and thread-pool work (WebAssembly threads, image decoding, workers) scales as on the device, including the split between performance and efficiency cores.

### B2. Full mode technique: core confinement on the grid host
- `hardwareConcurrency` comes from the profile through CDP `Emulation.setHardwareConcurrencyOverride` (Chromium) and the `dom.maxHardwareConcurrency` preference (Firefox); on Safari profiles the host is the profile's own Mac model, so the value is native.
- The browser's process tree is confined to exactly the profile's logical processors, of the profile's core types:

| Host OS | Confinement |
|---|---|
| Linux | cgroup v2 `cpuset.cpus` (and `cpuset.mems`) on the session's cgroup; P-cores and E-cores chosen from `/sys/devices/cpu_core/cpus` and `/sys/devices/cpu_atom/cpus` on Intel hybrid hosts |
| Windows | A job object for the tree whose I/O completion port reports each new process (`JOB_OBJECT_MSG_NEW_PROCESS`); the grid agent applies `SetProcessDefaultCpuSets` to every process as it starts, with CPU sets chosen by `EfficiencyClass` from `GetSystemCpuSetInformation` |
| macOS | The host is the profile's own Mac model (Apple silicon machines ship in fixed P-core and E-core configurations) |

```text
 /sys/fs/cgroup/devicelab.slice/session-<id>.scope/
     cpuset.cpus = "0-11,16-23"     ← 6 P-cores (12 threads) + 8 E-cores, as the profile's i7-12700H-class CPU needs
     memory.max, memory.high, io.max (Parts C and D)
     └─ browser process tree
```
- Sessions are created under a delegated cgroup subtree (`systemd-run --user --scope -p Delegate=yes`), so the grid agent runs without root.

### B3. Lite mode technique: sized pools with affinity
The worker-thread pool and every native thread pool (style, layout, raster, SwiftShader) are sized to the profile's logical processors, and lite worker processes are given CPU affinity to that many host processors of the matching core type (with the same OS calls as B2).

### B4. Usage
```json
"cpu": { "ref": "cpu/intel-core-i7-12700h" },
"performance": { "cores": { "enforce": true, "hybrid": "match" } }
```
```ts
const env = await launch('win11-chrome-stable-i3-4c-1080p', { engine: 'full' });
await (await env.newPage()).evaluate(() => navigator.hardwareConcurrency);   // 4
env.report().performance.cores;   // { reported: 4, confined: 4, coreTypes: { performance: 4 }, technique: 'job-cpu-sets' }
```

### B5. Testing and acceptance
A parallel-speedup micro-benchmark (N workers with equal CPU work) shows speedup saturating at the profile's core count ±10%, in both engines, on all three host OSes; on hybrid profiles, work placed on efficiency cores runs at the measured E-core ratio ±10%.

---

## Part C. Memory

### C1. Expected behaviour
`navigator.deviceMemory` reports the profile's value, rounded and capped as the Device Memory spec and the browser require. The session runs out of memory where the device would: allocation failures, tab crashes, tab discards and memory-pressure behaviour happen as on a device with that much memory.

### C2. Full mode technique: a hard limit on the browser's process tree

| Host OS | Limit |
|---|---|
| Linux | cgroup v2 `memory.high` at 90% of the limit (reclaim and throttling before the limit, as a device under pressure behaves), `memory.max` at the limit, `memory.swap.max` from `swapGB` (`0` for phones), `memory.oom.group = 0` so the kernel kills the largest renderer first, as a browser under OOM sees |
| Windows | Job object with `JOB_OBJECT_LIMIT_JOB_MEMORY` set to the limit; allocations beyond it fail |
| macOS | The host is the profile's own Mac model with the profile's RAM |

- **The limit value:** the device's typical available memory for browsing, measured on the physical device (total RAM minus the OS and background apps' resident set), not total RAM, because the browser on the device shares memory with the OS.
- **Memory-pressure signals** reach the browser through its own entry point: CDP `Memory.simulatePressureNotification({ level: 'moderate' | 'critical' })` for Chromium; for Firefox, a privileged script in the parent process (through Marionette's chrome context) calls `Services.obs.notifyObservers(null, 'memory-pressure', 'heap-minimize')`; for Safari, the host's `memory_pressure` tool raises system pressure (`memory_pressure -S -l warn|critical`).
- **Lifecycle:** CDP `Page.setWebLifecycleState({ state: 'frozen' | 'active' })` freezes and resumes pages; a discard closes the page's renderer and reloads it on next activation with `document.wasDiscarded` true, as Chromium's memory saver does.

### C3. Lite mode technique: per-group heap limits
- Each agent-cluster group runs in a worker process with V8 `resourceLimits` (`maxOldGenerationSizeMb`, `maxYoungGenerationSizeMb`, `codeRangeSizeMb`) and native-allocation accounting for the native core (DOM mirror, layout, images, GPU memory), set so the group's total matches the profile's per-tab budget.
- Exceeding it ends the group; the page receives the same crash surface the target browser shows.
- Memory pressure, freeze, resume and discard are lite lifecycle events delivered to caches, the page (`freeze` and `resume` events) and `document.wasDiscarded`.

### C4. Out-of-memory behaviour per browser
- **Chromium:** a renderer that runs out of memory shows the "Aw, Snap!" error page with the out-of-memory code; `Target.targetCrashed` arrives over CDP.
- **Firefox:** the tab-crash page; the BiDi session reports the context's crash.
- **Lite:** the same page and crash events per profile family.
`@devicelab/instrumentation` surfaces every case as `page.on('crash', info)` with `info.reason === 'oom'`.

### C5. Measurement APIs
- `performance.measureUserAgentSpecificMemory()` in cross-origin-isolated pages, resolved after the browser's next garbage collection, with lite mode returning breakdowns from its realm and native-core accounting in the same attribution format.
- `performance.memory` (Chromium) with its bucketed values.

### C6. Usage
```json
"memory": { "deviceMemoryGB": 2, "enforceGB": 1.4, "swapGB": 0 }
```
```ts
const env = await launch('android13-chrome-stable-galaxy-a14', { engine: 'full' });
const page = await env.newPage();
page.on('crash', info => console.log(info.reason));   // 'oom'
await env.memory.pressure('critical');
await env.lifecycle.freeze(page);
await env.lifecycle.discard(page);
```
Report: `performance.memory` = `{ reported: 2, enforcedBytes: 1503238553, technique: 'cgroup-memory', oomEvents: [] }`.

### C6a. Worked example: testing a low-memory path
An image editor drops to a reduced-resolution mode when `navigator.deviceMemory` is 2 or less and frees caches on `memory-pressure`-driven `freeze`. The test:
```ts
const env = await launch('android13-chrome-stable-galaxy-a14', { engine: 'lite' });
const page = await env.newPage();
await page.goto('https://editor.app.test/');
expect(await page.locator('#mode').textContent()).toBe('reduced');   // deviceMemory = 2
await page.setInputFiles('#open', 'fixtures/48mp.jpg');
await env.memory.pressure('critical');
await expect(page.locator('#cache-size')).toHaveText('0 MB');
const crashed = await page.evaluate(() => (window as any).loadHugeLayerStack());   // pushes past the per-tab budget
// lite mode ends the agent-cluster group; page.on('crash') fires with reason 'oom', as on the device
```

### C7. Testing and acceptance
An allocation stress page reaches out-of-memory within ±10% of the configured limit in both engines; pressure signals reach every page and worker (100% on the contract tests); freeze, resume and discard produce the browser's event sequences exactly.

---

## Part D. Storage

### D1. Expected behaviour
Disk-backed storage (IndexedDB, the Cache API, the origin private file system, HTTP cache) runs at the device's disk speed, and the Storage API's quota (`navigator.storage.estimate()`, `persist()`) and `QuotaExceededError` thresholds follow the browser's quota rules applied to the profile's disk.

### D2. Full mode technique: OS I/O rate limit on the process tree

| Host OS | Limit |
|---|---|
| Linux | cgroup v2 `io.max` on the device holding the session's profile directory: `"<major>:<minor> rbps=<bytes/s> wbps=<bytes/s> riops=<n> wiops=<n>"` |
| Windows | Job-object I/O rate control (`SetIoRateControlInformationJobObject` with `JOBOBJECT_IO_RATE_CONTROL_INFORMATION`: `MaxBandwidth`, `MaxIops`) on the volume of the profile directory |
| macOS | The host is the profile's own Mac model, with its own SSD |

- **Disk size for quotas:** the session's profile directory lives on a sparse virtual disk image of the profile's size and free space (a loop-mounted image on Linux, a VHDX on Windows, an APFS disk image on macOS), so each browser computes its quota from the profile's disk exactly as on the device.

### D3. Lite mode technique: token-bucket I/O in the storage layer
The lite storage layer applies the profile's bandwidth and IOPS through a token bucket on its own reads and writes, and computes quotas with the target browser's formula applied to the profile's `diskGB` and `freeGB`: Chromium gives an origin up to 60% of total disk; Firefox gives best-effort origins the smaller of 10% of total disk and 10 GiB per site group, and persisted origins up to 50% of total disk; Safari's formula follows its current release, stored with each Safari version's data.

### D4. Usage
```json
"storage": { "diskGB": 64, "freeGB": 12, "readMBps": 250, "writeMBps": 120 }
```
```ts
const { quota } = await page.evaluate(() => navigator.storage.estimate());   // from the profile's disk
```
Report: `performance.storage` = `{ technique: 'io.max', readMBps: 250, writeMBps: 120, quotaBytes: <n> }`.

### D5. Testing and acceptance
IndexedDB and OPFS throughput within ±10% of the configured bandwidth in both engines; `estimate()` quotas equal between engines for the same profile disk.

---

## Part E. GPU speed

### E1. Full mode technique: the profile's GPU at its device clocks
- The session runs on a grid host with the profile's GPU model and driver.
- Laptop GPUs ship at many power and clock configurations under one model name, so the host's GPU is locked to the target device's clocks and power limit: on NVIDIA, `nvidia-smi --persistence-mode=1`, `--lock-gpu-clocks=<min>,<max>`, `--lock-memory-clocks=<min>,<max>` and `--power-limit=<W>`; on AMD, `rocm-smi --setperfdeterminism <MHz>` and `--setpoweroverdrive <W>`; Intel and Apple GPUs run in the profile's own device model.
- The clock and power values come from the GPU part (measured on the target device under MotionMark).

### E2. Lite mode technique: GPU-time scaling on the lite clock
- GPU work in lite mode is timed with timestamp queries on the backend, and its duration on the lite clock is scaled by the GPU rate from calibration (MotionMark and the reference WebGL and WebGPU scenes on the target device vs the lite backend), so frame production and `requestAnimationFrame` cadence under GPU load match the device.
- In the `farm` GPU mode, the farm worker's GPU is the profile's model locked to its device clocks as in E1, and the rate is 1.

### E3. Usage
```json
"gpu": { "ref": "gpu/nvidia-rtx-3060-laptop-80w" },
"performance": { "gpu": { "clocks": "device" } }
```
```ts
await launch(profile, { engine: 'full' });              // RTX 3060 host locked to the 80 W laptop clocks
await launch(profile, { engine: 'lite', gpu: 'host' }); // GPU time scaled by the calibrated GPU rate
```
Report: `performance.gpu` = `{ technique: 'device-clocks', gpuClockMHz: [210, 1425], powerLimitW: 80 }` or `{ technique: 'lite-gpu-scaling', rate: 0.42 }`.

### E4. Testing and acceptance
MotionMark under shaping within ±15% of the target device for the M1 GPUs, in both engines.

---

## Part F. Network

### F1. Expected behaviour
Bandwidth, latency, jitter, loss and reordering match the profile's network preset at the packet level for every protocol (TCP, TLS, QUIC and HTTP/3, WebSocket, WebRTC), and `navigator.connection` (`effectiveType`, `rtt`, `downlink`, `saveData`) follows the preset with the browser's own rounding.

### F2. Technique: packet-level shaping of the session's own traffic
```text
 Linux                                  Windows                                macOS
 per-session network namespace          WinDivert driver                       pf anchor per session
 (user namespace + pasta for egress)    FLOW layer learns the 5-tuples of      rules match the session's OS user
 veth pair with tc qdiscs:              the session's process tree; NETWORK    → dummynet pipes (dnctl):
   netem (delay, jitter, loss, reorder) layer diverts those packets to the       bandwidth, delay, loss and queue
   + tbf/HTB (rate) + fq_codel (queue)  devicelab shaper and reinjects them       size per direction
 lite mode: the same shaper wraps the lite network transport's sockets
```
- Every packet the browser's process tree (full mode) or the lite network transport (lite mode) sends and receives passes through a shaper owned by that session. Delay, jitter, loss, duplication and reordering come from `netem`-equivalent stages, bandwidth from a token bucket in each direction, and queueing from `fq_codel` or tail drop. TCP, TLS, QUIC and HTTP/3, WebSocket and WebRTC are all shaped at the packet level, so congestion control and loss recovery respond as on the real link.
- **Presets** are data in `profiles/parts/network/`, each with its measured source: fiber, cable, DSL, 4G, slow 4G, 3G, slow 3G, satellite (GEO and LEO) and offline, plus custom links. `navigator.connection` values are derived from the shaped link with each browser's own rounding to coarse multiples and its caps, stored per browser version.

### F3. Usage
```json
"network": { "shaping": { "preset": "4g" } }
```
```ts
await launch(profile, { network: { shaping: { preset: '4g' } } });
await env.update({ network: { shaping: { custom: { rttMs: 150, jitterMs: 30, downKbps: 1600, upKbps: 750, loss: 0.01 } } } });
await env.update({ network: { shaping: { preset: 'offline' } } });
```
Report: `performance.network` = `{ technique: 'packet-shaping', mechanism: 'netns+netem', preset: '4g', measured: { rttMs: 70.4, downKbps: 11900 } }`.

### F4. Testing and acceptance
Measured throughput within ±5% and RTT within ±5 ms of the preset, for TCP and QUIC, in both engines; `navigator.connection` values equal between engines for every preset.

---

## Part G. Frame timing and timers

### G1. Refresh rate and frame production
**Expected behaviour.** `requestAnimationFrame` runs once per display refresh at the profile's rate (60, 90, 120, 144 Hz or custom), aligned to vsync, with callback timestamps on the refresh grid; CSS animations, Web Animations and video presentation follow the same cadence.

**Full mode technique: an EDID-emulated display at the profile's mode.** Each grid host's GPU output carries a programmable EDID emulator that presents a display with the profile's resolution, refresh rate, color characteristics and HDR metadata. The OS and browser see a connected monitor and drive frames from its real vsync: Chromium's Viz `BeginFrameSource` follows the display's vsync, Firefox's vsync source follows it, Safari follows the display. Variable-refresh profiles (ProMotion, adaptive sync) set the emulator's refresh range.

**Lite mode technique: the lite frame loop.** Lite mode owns its frame loop and runs it at exactly `1000 / refreshRate` ms on the lite clock, following the HTML "update the rendering" steps each frame.

**Usage.**
```json
"display": { "ref": "display/1440p-125pct", "refreshRate": 144 }
```
```ts
const deltas = await page.evaluate(() => new Promise<number[]>(resolve => {
  const t: number[] = [];
  const f = (ts: number) => { t.push(ts); t.length < 61 ? requestAnimationFrame(f) : resolve(t.slice(1).map((x, i) => x - t[i])); };
  requestAnimationFrame(f);
}));
// each ≈ 6.94 ms at 144 Hz
```
Report: `performance.frames` = `{ refreshRate: 144, technique: 'edid-display' }` or `{ technique: 'lite-frame-loop' }`.

### G2. Timers, clamping and throttling
**Expected behaviour.**
- **Nesting clamp (HTML Standard timer initialisation steps):** when the nesting level is above 5 and the timeout is below 4 ms, the timeout becomes 4 ms; each browser's variations on the rule for each version are stored as data.
- **Background throttling:** hidden pages' timers wake at most once per second in Chromium and Firefox; Safari applies its own budget.
- **Intensive wake-up throttling (Chromium):** after a page has been hidden for 5 minutes, has been silent for 30 seconds, isn't using WebRTC, and runs chained timers, wake-ups are aligned to once per minute.
- **Energy saver (Chromium), Firefox's and Safari's low-power behaviour:** lower frame rates and stricter background throttling when the profile enables them or a simulated battery state triggers them.
- **Visibility and focus:** page visibility comes from the window state the test sets, through CDP `Emulation.setFocusEmulationEnabled`, window minimisation and lifecycle commands.

**Technique.** Full mode leaves each browser's own policies in charge. With `automation.sessionBehaviour: "ordinary"`, devicelab omits the automation frameworks' switches that change these policies (`--disable-background-timer-throttling`, `--disable-renderer-backgrounding`, `--disable-backgrounding-occluded-windows`), so throttling behaves as in an ordinary install; with `"automation-defaults"`, the frameworks' switches apply. Lite mode implements each browser version's clamping and throttling rules, stored as data, on its own timer queue.

**Usage.**
```json
"performance": { "throttling": { "background": "browser-default", "energySaver": true } },
"automation": { "sessionBehaviour": "ordinary" }
```
```ts
await env.lifecycle.hide(page);            // the page becomes hidden; background throttling starts
await env.clock.runFor(6 * 60_000);        // under the virtual clock: intensive throttling engages
const log = await page.evaluate(() => (window as any).timerLog);
```
Report: `performance.throttling` = `{ background: 'browser-default', energySaver: true, sessionBehaviour: 'ordinary' }`.

### G3. Virtual time
**Lite mode technique: the lite virtual clock.** Every time source (timers, `requestAnimationFrame`, `performance.now()`, `Date`, media playback, CSS and Web Animations, performance entries) reads the virtual clock. It advances when the event loop is idle (jumping to the next timer, frame or network event), by scaled task durations (Part A4), or by explicit steps.

**Full mode technique (Chromium profiles): CDP virtual time.** `Emulation.setVirtualTimePolicy` with `policy` `advance`, `pause` or `pauseIfNetworkFetchesPending`, a `budget`, `maxVirtualTimeTaskStarvationCount` and `initialVirtualTime`; `Emulation.virtualTimeBudgetExpired` marks the end of each budget. Firefox and Safari expose no virtual-time control, so their full-mode sessions run on real time.

**Usage.**
```ts
const env = await launch(profile, { engine: 'lite', clock: 'virtual' });
await env.clock.pause();
await env.clock.runFor(5_000);                       // run everything due in the next 5 s of virtual time
await env.clock.runUntilIdle();                      // until no timers, frames or network remain
await env.clock.setSystemTime('2027-03-01T09:00:00Z');
```
Report: `performance.clock` = `{ kind: 'virtual', dilation: 2.94 }`.

### G3a. Battery and power state
- The profile's `devices.battery` (level, charging, charging and discharging time) drives the Battery Status API in Chromium profiles and the power-saving behaviour each browser ties to battery state (Chromium's energy saver activating on battery below its threshold when set to that mode).
- Full mode: Chromium reads the battery from the OS, so grid hosts run sessions with a virtual battery device the OS reports (the kernel's `test_power` power-supply module on Linux, whose battery level and charging state are set through its module parameters; a simulated battery driver built from the Windows Driver Kit's `simbatt` sample on Windows); lite mode answers from the profile.
```ts
await env.update({ devices: { battery: { level: 0.15, charging: false } } });   // energy saver engages if the profile enables it
```

### G4. Technical constraints
- Chromium's virtual time covers timers, animation frames and network waiting; GPU and compositor work continue in real time.
- Frame cadence on a real display includes the display's own timing tolerance (vsync jitter below 0.1 ms on the emulated displays).

### G5. Testing and acceptance
- Lite-mode animation frame deltas equal `1000 / refreshRate` within timer resolution, for every frame.
- Full-mode frame deltas on EDID-emulated displays within ±0.2 ms of the nominal period for 99% of frames.
- Timer clamping and throttling logs match the unmodified browser on the timer suite for every M1 profile, in both `sessionBehaviour` modes (100% of entries).
- Virtual-clock runs of the timer and animation suites are identical over 10 runs.

---

## Part H. Web performance metrics

### H1. Expected behaviour
Core Web Vitals (Largest Contentful Paint, Cumulative Layout Shift, Interaction to Next Paint) and Long Animation Frames, measured the same way in both engines and reported under the profile's shaping, so performance budgets can be tested per device class.

### H2. Technique: the `web-vitals` library in an isolated world
- **Entries:** `largest-contentful-paint`, `layout-shift`, `event` (with `interactionId`), `first-input`, `long-animation-frame`, `longtask`, `paint`, `navigation`, `resource` and `element`, through `PerformanceObserver`, exactly as the target browser version exposes them; entry types a target doesn't support are absent, as in that browser.
- **Lite mode** produces the entries from its frame loop, paint records and input pipeline, at the target's timer resolution.
- **Collection:** devicelab injects the `web-vitals` library (its attribution build) into an isolated world in every page, so it reads the same entries the page could read without changing the page's own globals, and returns LCP, CLS, INP and LoAF with attribution (element, interaction target, script source).

### H3. Usage
```ts
const env = await launch('android13-chrome-stable-galaxy-a14', { engine: 'full', network: { shaping: { preset: '4g' } } });
const page = await env.newPage();
await page.goto('https://app.test/');
await page.getByRole('button', { name: 'Menu' }).click();
const v = await env.metrics.webVitals(page);   // { lcp: 2380, cls: 0.03, inp: 180, loaf: [...], attribution: {...} }
expect(v.lcp).toBeLessThan(2500);
```
```bash
devicelab perf budget --profile android13-chrome-stable-galaxy-a14 --url https://app.test/ --lcp 2500 --inp 200 --cls 0.1
```

### H4. Testing and acceptance
- The same page under the same profile and shaping gives LCP, INP within ±10% between lite and full mode, and CLS equal on the layout-shift suite.
- On the device farm, shaped full mode gives LCP and INP within ±20% of the physical device for the M1 profiles.

---

## Part I. The performance section of the applied report
```json
"performance": {
  "cpu": { "technique": "frequency-matched-host", "capMHz": 1850, "rates": { "dom": 3.18, "js": 2.94, "graphics": 2.51 }, "verifiedErrorPct": 3.1 },
  "cores": { "reported": 8, "confined": 8, "coreTypes": { "performance": 4, "efficiency": 4 }, "technique": "cpuset" },
  "batteryDevice": { "technique": "test_power", "level": 0.8, "charging": true },
  "memory": { "reported": 8, "enforcedBytes": 12884901888, "technique": "cgroup-memory" },
  "storage": { "technique": "io.max", "readMBps": 550, "writeMBps": 480 },
  "gpu": { "technique": "device-clocks", "powerLimitW": 80 },
  "network": { "technique": "packet-shaping", "mechanism": "netns+netem", "preset": "cable" },
  "frames": { "refreshRate": 144, "technique": "edid-display" },
  "clock": { "kind": "real" },
  "throttling": { "background": "browser-default", "sessionBehaviour": "ordinary" }
}
```
Each entry carries `status`, `mechanism`, `verifiedBy` and `measurements`.

## Part J. API and CLI summary

| Item | Use |
|---|---|
| `launch(p, { performance })` | Override any `performance` key for this session |
| `launch(p, { clock })` | `'real'`, `'throttled'`, `'virtual'` |
| `env.update({ performance, network })` | Change shaping during a test |
| `env.clock.pause() / runFor(ms) / runUntilIdle() / setSystemTime(t)` | Drive the virtual clock |
| `env.memory.pressure(level)` | Send a memory-pressure signal |
| `env.lifecycle.hide / freeze / discard(page)` | Visibility and lifecycle |
| `env.metrics.webVitals(page)` | Core Web Vitals and LoAF with attribution |
| `devicelab calibrate [--check | --list]` | Calibration records |
| `devicelab perf budget` | Check a page against budgets under a profile |
| `devicelab doctor` | Shaping capabilities of this host |

## Exit criteria
- Calibrated profiles land within ±15% on Speedometer 3 and JetStream for the M1 devices.
- Core and memory limits are enforced in both engines on all three host OSes, confirmed by in-page measurement and out-of-memory tests.
- Network presets match measured throughput and latency in both engines.
- Animation frame timing in lite mode matches the profile's refresh rate exactly.
- Timer throttling logs match the unmodified browser for every M1 profile, in both `sessionBehaviour` modes.
- Core Web Vitals agree between engines within ±10% on the reference suite.
