# ADR 0013: The render farm and its wire protocols

- Status: proposed (drafted 2026-12-26, needs owner review). Nothing in it has been built. There is no `@devicelab/render-farm` package, no `crates/lite-gpu`, no farm worker and no lite `GpuBackend` (ADR 8). The configuration accepts `lite.gpu: 'farm'` (`packages/devicelab/src/config.ts` 61 and 181), but a lite launch with any `gpu` value throws `EB_COMPONENT_MISSING` (`packages/devicelab/src/lite.ts` 92–96), and the `renderFarm` configuration key is accepted and ignored (`PLANNED_KEYS`, `config.ts` 192–205)
- Records: how WebGPU and WebGL commands reach farm GPUs, and how frames return (plans/02-architecture.md "ADRs", row 13).
- Scope: the `farm` mode of lite mode's `GpuBackend`. Full mode never uses the farm: it reaches a real GPU by placing the whole browser on a GPU host (plans/06 C1; ADR 14).

## Context

- **Plans.**
  - plans/02-architecture.md "Packages": `@devicelab/render-farm` is "remote GPU rendering on real GPUs of each profile's model, over Dawn's wire protocol for WebGPU and a GLES command stream for WebGL", called by the `farm` `GpuBackend` and turned on by `gpu: 'farm'` with a grid endpoint. `@devicelab/lite-gpu` and `crates/lite-gpu` hold the render-farm client ("Rust crates" table).
  - plans/02 "Tech stack → Choices": "MessagePack frames for local IPC; Protocol Buffers over gRPC for the grid", with "wire versions negotiated at connect". "Process model → Distributed" draws the render farm behind the grid coordinator, and "IPC channels" lists gRPC over HTTP/2 with mTLS for "grid control and data streams". "Security model of devicelab itself" asks for mTLS, per-tenant host isolation and artefacts encrypted at rest for grid traffic.
  - plans/06-graphics.md:
    - C2: the `GpuBackend` diagram shows `farm` as "GLES stream + dawn::wire ──network──► farm worker → profile's GPU", below the `@devicelab/graphics` limits layer;
    - C5: the farm architecture. `dawn::wire` `WireClient` to `WireServer` for WebGPU; a GLES encoder generated from Khronos `gl.xml`, replayed into ANGLE, with state queries answered from client-side shadow state; one QUIC connection per session with streams for commands, uploads and readbacks; zstd uploads and lossless readbacks; placement by GPU model, driver and OS; one worker process and one device per session, with a device reset between tenants after an error; one pinned driver per worker image, chosen by `gpu.driver`. Budgets: placement under 2 s, round trip under 10 ms in a region, a 1920×1080 RGBA8 readback under 25 ms, at least 30 fps on draw-heavy WebGL scenes; byte-identical to real-device captures of the same GPU and driver on ≥ 95 % of reference scenes;
    - C7: a mode that cannot start ends the session with an error naming the missing resource ("no farm worker with this GPU and driver");
    - E4: WebGL contexts are ANGLE contexts with `EGL_ANGLE_webgl_compatibility`; F3: the in-process `dawn::wire` split is the same path the farm uses; D3: Canvas 2D GPU raster is Skia Graphite on the session's `GpuBackend`; I: the compositor's surface may be "farm readback"; K: in `farm` mode video decoding runs on the farm worker;
    - L1: the render farm holds every M1 GPU, and farm renders are compared with real-device captures pixel for pixel; L5: shader and pipeline caches per profile, mode and component revision; Part M: `graphics.backend` with `mode: 'farm'`.
  - plans/07-performance.md E2: in `farm` mode the worker's GPU is the profile's model locked to its device clocks (E1), and the GPU rate is 1.
  - plans/09-developer-experience-and-release.md: `renderFarm: { endpoint }` in `devicelab.config.ts`; `devicelab doctor` prints "farm reachable (12 gpus)"; `devicelab grid status` shows the render farm.
  - PLAN.md "Milestones": the render farm grows "after v1.0", alongside lite phases L4–L6; lite WebGL and WebGPU arrive in L3 (M4).
- **Research.** research/gpu-identity-options.md §4 traces WebGPU adapter info through `dawn::wire` in Chrome 159 (renderer to GPU process), which is the split this ADR reuses over a network. §8 and §18 plan GPU fidelity and calibration without a farm; neither evaluates a remote-rendering protocol. No research record measures `dawn::wire` or a GLES stream over a network: every performance number above is a plan target, unmeasured.
- **Code.** None for the farm. Lite phase L1 (`packages/lite`, on jsdom) presents the profile's WebGL values without rendering (`packages/lite/src/webgl.ts`; the fix text in `lite.ts` 96). `packages/schema/src/report.ts` has `engine.gpu.tier` and the ADR 10 vocabulary the farm entries will use.
- **Related ADRs.** ADR 8 fixes the `GpuBackend` shape (`kind: 'farm'`), the single limits layer whose **effective caps** are passed to the backend, and the rule that rendering is `exact` only on the profile's own model and driver with parity evidence. ADR 10 defines statuses and reasons. ADR 14 owns placement, the gRPC services and host isolation. ADRs 18 and 19 choose TLS and QUIC libraries per component. ADR 5 records the farm's accuracy threshold (≥ 95 % byte-identical).

## Decision (proposed)

### 1. What runs where
- **Client (the lite session, any host):** the WebGL and WebGPU bindings, the `@devicelab/graphics` limits layer (ADR 8 §1), the `dawn::wire` client and the GLES encoder, inside `crates/lite-gpu`. The client never needs a GPU.
- **Farm worker (a GPU host registered with the grid, ADR 14):** a `dawn::wire` server over Dawn native and Tint, a GLES decoder over ANGLE with `EGL_ANGLE_webgl_compatibility`, the video decoder (plans/06 K), and a worker agent for isolation, reset, metrics and readback encoding.
- **Limits.** The client computes the effective caps once (ADR 8 §1) and gates every call on them. The worker's ANGLE and Dawn enforce the real device's own limits as well. Because the worker GPU is the profile's own model and driver, a clamped value on the farm means the profile data and the device disagree, and is reported as a `readback-mismatch`, never hidden.

### 2. WebGPU: `dawn::wire`, one Dawn revision on both ends
- Commands, object handles, mapped-buffer contents, errors and callbacks travel as `dawn::wire` messages, unchanged from Chrome's renderer/GPU-process split (plans/06 C5, F3).
- `dawn::wire` has no stable format between Dawn revisions (plans/06 C5, "Technical constraints"). The client and the server are built from the Dawn revision of the profile's Chromium milestone (`third_party/pins.json`), and a worker hosts one server build per supported milestone. The handshake carries the Dawn revision; a mismatch fails the connect. The server never translates between revisions.

### 3. WebGL: a devicelab GLES command stream
- The encoder and decoder are generated from Khronos `gl.xml` for every OpenGL ES 2.0 and 3.0 entry point, resolving client-side state (client vertex arrays, pixel-store parameters) into explicit uploads, in the style of Chromium's GLES2 command buffer (plans/06 C5).
- **Shadow state, narrowed (deviation).** plans/06 C5 answers `getParameter`, `getError`, `getShaderPrecisionFormat` and `getProgramParameter` from client shadow state. Values the client sets itself, and the effective caps, can be answered that way. GL errors raised by ANGLE's WebGL validation, compile and link status, info logs and `checkFramebufferStatus` are produced on the worker, so the client cannot know them without a round trip. This ADR answers those with a round trip, batched and cached after link and compile, as Chromium's client caches program info. Which queries Chromium itself answers synchronously is unverified.
- The stream has its own version number, negotiated at connect (plans/02 "Tech stack").

### 4. Transport: QUIC per session, grid for control
- **Data plane.** One QUIC connection per session, from client to worker, with separate streams for: `control` (version handshake, loss simulation, `stats()`, heartbeat), `webgpu` (wire commands and return messages), `webgl` (GLES stream and replies), `upload` (large buffers, textures and video input, zstd-compressed) and `readback` (lossless, zstd). Per-stream flow control keeps a large upload from stalling commands.
- **Control plane.** Placement, the lease and worker health go through the grid's gRPC services (ADR 14). Placement returns the worker address and a session credential; the QUIC handshake is TLS 1.3 with mutual authentication from that credential.
- **(Plan conflict.)** plans/02 "IPC channels" routes grid data streams over gRPC on HTTP/2, while plans/06 C5 uses QUIC for the farm. This ADR keeps QUIC for render data (no head-of-line blocking between command and readback streams) and gRPC for control. A gRPC bidirectional stream is the fallback where UDP is blocked; it is slower, and the report says so (open question 2).
- The QUIC and TLS libraries are left to ADRs 18 and 19.

### 5. How frames return
- **Presentation stays on the worker.** WebGL default framebuffers and WebGPU canvas textures live on the worker. Nothing is streamed per frame by default.
- **Pixels return when something observes them:** `readPixels`, `getBufferSubData`, `mapAsync` reads, `toDataURL`/`toBlob`/`getImageData` of a farm canvas, `drawImage` of a farm canvas into a local canvas, and the compositor when it produces a page frame for a screenshot or video capture (plans/06 I). Each is one readback: RGBA8, or RGBA16F for HDR canvases, lossless and zstd-compressed, taken at a frame boundary after pending GPU work completes (plans/06 L5).
- **Canvas 2D and compositor raster** in farm mode use Skia's CPU raster on the client until Graphite-over-farm is designed (open question 3). Their entries are `approximate` / `host-limited` in farm mode.

### 6. Timing
- The worker GPU is locked to the device's clocks (plans/07 E1), so the GPU rate is 1 (plans/07 E2).
- GPU durations come from timestamp queries on the worker and are placed on the lite clock. Network round trips are not GPU time. They are reported as `graphics.backend.rttMs`, and synchronous readbacks show them to the page as latency, which the report notes as `approximate` timing.

### 7. Isolation, failure and loss
- One worker process, one native device, and one Dawn and ANGLE instance per session. The device is reset between tenants, and after any device loss or decoder error (plans/06 C5). The worker image pins one driver, selected by `gpu.driver`.
- Both decoders take untrusted input from page-driven commands. The `dawn::wire` server is built for an untrusted client in Chrome; the GLES decoder must validate every argument and is fuzzed, as the plans/02 security model requires for the host-call boundary.
- **No silent fallback.** No worker with the profile's GPU, driver and OS fails the launch with the grid's placement error (ADR 14). A lost connection mid-session loses every context: `webglcontextlost` and `GPUDevice.lost` with reason `unknown` (ADR 8 §6 loss mapping). The session never switches to `swiftshader` without the test asking for it.

### 8. Report
- `graphics.backend`: `{ kind: 'farm', worker, device, driver, angle, dawn, dawnRevision, glesStream, transport: 'quic' | 'grpc-fallback', rttMs }`.
- Rendering, precision and decode entries can reach `exact` only with parity evidence against real-device captures of the same GPU and driver (ADR 8 §5, plans/06 L1). Identity and limits follow ADR 8 unchanged.

## Alternatives considered
- **Stream pixels, not commands (remote desktop or video encode of the canvas).** Simple and version-free, but lossy codecs fail byte-identical comparison, and every draw would cost a frame. Rejected.
- **Chromium's own GLES2 command buffer format and decoder for WebGL.** It is battle-tested and has a client-side cache design. It is tied to `gpu/command_buffer` and its shared-memory transport, and would pull a large part of Chromium's GPU stack into `crates/lite-gpu`. Kept as the fallback if the generated stream's validation proves costly (open question 4).
- **WebGL over `dawn::wire` (WebGL emulated on WebGPU).** One protocol only, but WebGL would no longer run through ANGLE on the device's driver, which is what the farm exists to measure. Rejected.
- **Run the whole lite session on the farm worker.** No wire protocol at all, but the test process and the page would no longer share a host, and every DOM call would cross the network instead. Rejected for lite; this is what full mode's GPU placement already does.
- **gRPC streams for render data.** One protocol for everything (plans/02), but HTTP/2 multiplexes over one TCP stream, so a large readback delays commands. Kept as the fallback only.

## Consequences
- `crates/lite-gpu` builds a Dawn client per supported milestone and the farm builds matching servers. Worker images grow with every milestone kept in support.
- Readbacks dominate cost. Pages that read pixels every frame run at network speed, which the report states rather than hides.
- In farm mode, Canvas 2D and compositing are not on the profile's GPU until open question 3 is settled. `farm` renders of WebGL and WebGPU content can still meet the ≥ 95 % threshold, but page screenshots that mix 2D and 3D content cannot be `exact`.
- The farm depends on the grid (ADR 14) for placement and credentials. It cannot be used stand-alone.
- plans/06 C5 should be updated for the narrowed shadow state (§3) and the frame-return rule (§5). plans/02 "IPC channels" should list QUIC for render data.

## Open questions
1. **Scope of the shadow state.** Accept round trips for GL errors, compile and link status and framebuffer status (recommended), or require client-side replication of ANGLE's WebGL validation so that `getError` never waits?
2. **Transport.** QUIC for data with gRPC for control and a gRPC fallback (recommended), or gRPC only, as plans/02 "IPC channels" reads?
3. **Canvas 2D and compositing in farm mode.** CPU raster on the client, reported `approximate` (recommended for the first version), or Skia Graphite's Dawn backend over the same `dawn::wire` connection? The second is closer to Chrome, which runs Graphite on Dawn, but whether Graphite can drive a `dawn::wire` client is unverified.
4. **WebGL stream format.** A devicelab stream generated from `gl.xml` (recommended), or Chromium's GLES2 command buffer format?
5. **Milestones per worker.** Keep every supported milestone's Dawn server on every worker (recommended), or place sessions by milestone as well as GPU?
6. **Live view.** Is a lossy live preview of farm canvases wanted for headed debugging? If so, it must be marked as not usable for comparison. Recommended: not in the first version.
7. **When.** The plans put the farm after v1.0 and after lite L3. Confirm that this ADR stays proposed until a lite `GpuBackend` exists (recommended), and that the M1 farm GPUs follow the plans/08 "Hardware pools" row ("GPU runners: one per profile GPU").
