# Sub-plan 6: Graphics (Canvas 2D, WebGL, WebGPU, compositing and color)

## Goal
Make graphics behave as they do on the profile's device and browser: the same capabilities reported, the same rendering paths chosen, the same output produced by the same components, and every difference from the real device measured. This covers the GPU identity a page can read, the decisions a browser makes from it (blocklists, driver workarounds, accelerated or software paths), the APIs that draw (Canvas 2D, WebGL, WebGPU), the APIs that compute (WebGPU compute, WebNN), immersive output (WebXR), page compositing, color management and HDR, and video frames entering graphics.

## How to read this plan
Every feature follows the same layout, sized to the feature:
- **Expected behaviour and specs:** what a page sees, and the spec that defines it.
- **Technologies and components:** the libraries and browser components used, with source, licence and platforms.
- **Architecture:** how they connect, with diagrams.
- **Technique:** the one mechanism devicelab uses, described completely.
- **Configuration and platforms.**
- **Usage:** how a profile, a test or the CLI turns it on, and what the applied report shows.
- **Performance:** budgets.
- **Technical constraints:** facts about the technology.
- **Testing and acceptance criteria:** methods and numbers.

All components are tracked at their latest release and, for each browser version a profile names, at the exact revision that browser ships.

---

## Part A. How each browser draws

devicelab copies behaviour, so it starts from how each browser is built. These architectures are the reference every lite-mode component is measured against.

### A1. Chromium (Chrome, Edge, Brave)

```text
 Renderer process (per site)                         GPU process (one per browser)
 ┌──────────────────────────────┐                    ┌────────────────────────────────────────────┐
 │ Blink                        │                    │ GPU scheduler / command-buffer services     │
 │  ├ Canvas 2D ── Skia recorder├──raster commands──►│  ├ RasterDecoder ── Skia (Graphite|Ganesh)  │
 │  ├ WebGL ───── GLES2 client  ├──GLES2 cmd buffer─►│  ├ GLES2Decoder ── ANGLE ─┐                 │
 │  ├ WebGPU ──── dawn::wire    ├──Dawn wire───────►│  ├ dawn::wire server ─ Dawn┤                 │
 │  └ cc (compositor thread)    │                    │  │                          ▼                │
 │      layer tree, tiles ──────┼──CompositorFrames─►│  Viz display compositor ── SkiaRenderer      │
 └──────────────────────────────┘                    │      ▼  D3D11/D3D12, Metal, Vulkan, GL,      │
                                                     │         or SwiftShader                       │
                                                     └────────────────────────────────────────────┘
```
- **Command buffers:** renderers reach the GPU only through the GPU process. WebGL calls are serialised into the GLES2 command buffer and replayed by the `GLES2Decoder` on top of ANGLE. Canvas 2D and page tiles are rasterised out of process through the `RasterDecoder`, which replays Skia paint operations. Images and textures cross processes as `SharedImage`s.
- **Skia backends:** Graphite (Skia's current GPU backend, built on Dawn over Metal, Vulkan and Direct3D) and Ganesh (Skia's earlier GPU backend, on GL through ANGLE, Vulkan or Metal). Each Chromium milestone's GPU feature list states which backend runs on each OS and GPU, and devicelab's browser data records that per milestone.
- **ANGLE backends:** Direct3D 11 on Windows, Metal on macOS, OpenGL or Vulkan on Linux and ChromeOS, OpenGL ES or Vulkan on Android, and Vulkan on SwiftShader for the software path; selected with `--use-gl=angle` and `--use-angle=d3d11|gl|gles|vulkan|metal|swiftshader`.
- **WebGPU:** Dawn in the GPU process, fed by `dawn::wire` from the renderer; WGSL compiled by Tint into DXIL (Direct3D 12), MSL (Metal) or SPIR-V (Vulkan).
- **Viz:** aggregates `CompositorFrame`s from every renderer and draws them with `SkiaRenderer`, using overlays (DirectComposition on Windows, `CALayer` overlays on macOS, `SurfaceControl` on Android).
- **Software path:** with the GPU blocklisted or `--disable-gpu`, WebGL runs on SwiftShader through ANGLE's Vulkan backend and the page uses software compositing.

### A2. Firefox

```text
 Content process                                    GPU process
 ┌──────────────────────────────┐                   ┌──────────────────────────────────────────┐
 │ Gecko layout → display list  ├──WebRender DL────►│ WebRender (GPU) or SWGL (software WR)    │
 │ Canvas 2D: Skia / DrawTarget-│──remote canvas───►│ Canvas: Skia or DrawTargetWebgl          │
 │            Webgl (accel.)    │                   │                                          │
 │ WebGL ── ClientWebGLContext ─┼──IPC─────────────►│ HostWebGLContext → ANGLE (Windows: D3D11)│
 │                              │                   │                   or native GL elsewhere │
 │ WebGPU ── wgpu client ───────┼──IPC─────────────►│ wgpu-core → wgpu-hal (D3D12/Metal/Vulkan)│
 └──────────────────────────────┘                   └──────────────────────────────────────────┘
```
- **WebRender** draws the page from a display list as GPU primitives; **SWGL** is its software rasteriser.
- **Canvas 2D** uses Skia, with an accelerated path (`DrawTargetWebgl`) that draws through Firefox's WebGL implementation.
- **WebGL** runs out of process, through ANGLE on Windows and native OpenGL elsewhere.
- **WebGPU** is wgpu (wgpu-core and wgpu-hal), with WGSL compiled by Naga.

### A3. Safari and WebKit

```text
 WebContent process                                 GPU process (macOS, iOS)
 ┌──────────────────────────────┐                   ┌──────────────────────────────────────────┐
 │ WebCore render tree           │                   │ RemoteRenderingBackend                   │
 │  └ GraphicsLayers ────────────┼──layer commits───►│  Core Animation (remote layer tree)      │
 │ Canvas 2D ── display list ────┼──IPC─────────────►│  Core Graphics, accelerated drawing      │
 │ WebGL ── ANGLE client side ───┼──IPC─────────────►│  ANGLE (Metal backend)                   │
 │ WebGPU ── WebGPU.framework ───┼──IPC─────────────►│  WebKit's WebGPU on Metal, WGSL compiler │
 └──────────────────────────────┘                   └──────────────────────────────────────────┘
```
- Compositing through **Core Animation**; **Canvas 2D** with Core Graphics; **WebGL** on **ANGLE's Metal backend**; **WebGPU** is WebKit's own implementation on Metal with its own WGSL compiler.

### A4. The three browsers side by side

| Area | Chromium | Firefox | Safari |
|---|---|---|---|
| Page raster | Skia (Graphite or Ganesh), out of process | WebRender (GPU) or SWGL | Core Graphics + Core Animation |
| Compositor | Viz + `SkiaRenderer` | WebRender | Core Animation remote layer tree |
| Canvas 2D | Skia | Skia, or `DrawTargetWebgl` | Core Graphics |
| WebGL | ANGLE (D3D11, Metal, GL, Vulkan, SwiftShader) | ANGLE on Windows, native GL elsewhere | ANGLE (Metal) |
| WebGPU | Dawn + Tint | wgpu + Naga | WebKit WebGPU on Metal |
| Software rendering | SwiftShader | SWGL | — (Apple GPUs on every device) |
| GPU identity exposure | full ANGLE renderer string; WebGPU vendor and architecture | sanitised renderer buckets | `Apple GPU` |

### A5. What changes a pixel
GPU model and driver version; ANGLE backend; Skia backend; MSAA sample count; GPU or software raster; the OS text rasteriser and fonts; color profile and gamut; HDR state; device pixel ratio and zoom; hardware-acceleration settings; the driver workarounds active for that GPU. Each is a field of the profile or of a part it references, so every render is reproducible from its profile.

---

## Part B. GPU identity, blocklists and workarounds

### B1. Identity values
**Expected behaviour.** A page reads:
- `WEBGL_debug_renderer_info`: `UNMASKED_VENDOR_WEBGL` and `UNMASKED_RENDERER_WEBGL`, plus the masked `VENDOR` and `RENDERER` (`WebKit` and `WebKit WebGL` in Chromium and Safari, `Mozilla` in Firefox).
- WebGPU `GPUAdapter.info` (`GPUAdapterInfo`): `vendor`, `architecture`, `device`, `description`, `subgroupMinSize`, `subgroupMaxSize`, `isFallbackAdapter`.
- Indirectly: limits, extensions, features, shader precision formats, MSAA counts and performance.

**Renderer string formats.**

| Browser and backend | Shape of `UNMASKED_RENDERER_WEBGL` |
|---|---|
| Chromium, ANGLE D3D11 | `ANGLE (<Vendor>, <Device name> (0x<device id>) Direct3D11 vs_5_0 ps_5_0, D3D11)` |
| Chromium, ANGLE Metal | `ANGLE (<Vendor>, ANGLE Metal Renderer: <Device name>, Unspecified Version)` |
| Chromium, ANGLE OpenGL or Vulkan | `ANGLE (<Vendor>, <driver renderer string>, <API and driver version>)` |
| Chromium, SwiftShader | `ANGLE (Google, Vulkan <version> (SwiftShader Device (<JIT backend>) ...), SwiftShader driver)` |
| Firefox | a sanitised bucket string chosen from Firefox's table of representative GPUs, controlled by `webgl.sanitize-unmasked-renderer` |
| Safari | `Apple GPU`, with vendor `Apple Inc.` |

The exact strings, including whitespace, device-ID formatting and version suffixes, are harvested from each browser version on each GPU and backend and stored in the GPU part, so a lite session returns byte-identical strings.

**WebGPU adapter info.** Chromium exposes `vendor` and `architecture` and leaves `device` and `description` empty unless `--enable-webgpu-developer-features` is set; Firefox and Safari apply their own exposure policies. Values live in the GPU part under `webgpu.adapterInfo.<browser>`, and the rules engine checks that each `architecture` is one that browser reports for that vendor.

### B2. Blocklists and driver workarounds
**Expected behaviour.** Chromium decides per GPU, driver and OS which features run on the GPU and which workarounds apply:
- `gpu/config/software_rendering_list.json`: entries that disable GPU features (GPU compositing, accelerated canvas, WebGL, WebGL 2, WebGPU, hardware video decode) for matching GPUs and drivers.
- `gpu/config/gpu_driver_bug_list.json`: workarounds (disable an extension, clamp a limit, rewrite a shader construct, avoid a driver path).
- Dawn toggles and ANGLE feature overrides implement the per-GPU workarounds at the API level. Firefox's `gfxInfo` blocklist plays the same role for Firefox.

**Technique: decision tables evaluated against the profile's GPU.** A collector parses both JSON lists, the Dawn toggle defaults and the ANGLE feature conditions from each supported Chromium milestone's source into `@devicelab/graphics` tables (and Firefox's blocklist from each Firefox release). At session start, `@devicelab/graphics` evaluates every entry against the profile's GPU part (vendor and device IDs, driver version and date, OS version, GPU count) exactly as Chromium's `GpuControlList` does, and produces:
- the feature-status map (`enabled`, `blocklisted`, `software`), which gates WebGL, WebGPU, accelerated canvas and GPU compositing in lite mode;
- the active workaround list, passed to ANGLE as feature overrides, to the shader translator as compile options, and to Dawn as toggles.

In full mode, the session runs on a grid host with the profile's exact GPU and driver, so the browser evaluates its own lists against the real hardware.

**Usage.**
```ts
const env = await launch('win11-chrome-stable-intel-uhd620-1080p', { engine: 'lite' });
env.report().graphics.decisions;
// { gpuCompositing: 'enabled', acceleratedCanvas: 'enabled', webgl: 'enabled', webgl2: 'enabled',
//   webgpu: 'enabled', workarounds: ['<workaround name>', ...], lists: 'chromium@<milestone>' }
```
```bash
devicelab gpu info win11-chrome-stable-intel-uhd620-1080p   # identity, limits, decisions, workarounds
```

**Testing and acceptance.** For every M1 GPU, the decisions devicelab computes match `chrome://gpu` (read through CDP `SystemInfo.getInfo`) on a real host with that GPU: 100% agreement on feature status and on the active workaround list.

### B3. Dual GPUs and `powerPreference`
- A profile can describe an integrated and a discrete GPU (`gpu.secondary`). WebGL's `powerPreference` (`default`, `low-power`, `high-performance`) and WebGPU's `requestAdapter({ powerPreference })` choose between them following the browser's per-OS rules: Chromium on macOS activates the discrete GPU for `high-performance` contexts; on Windows the adapter is chosen by DXGI's GPU preference ordering.
- Lite mode reports the chosen GPU's identity, limits and features; full mode uses a grid host with both GPUs.

```json
"gpu": { "ref": "gpu/intel-iris-xe", "secondary": { "ref": "gpu/nvidia-rtx-3050-laptop" }, "backend": "d3d11" }
```
```ts
const vendor = await page.evaluate(async () =>
  (await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }))!.info.vendor);
// 'nvidia' on this profile; 'intel' with 'low-power'
```

### B4. Testing and acceptance for identity
- The probe reads every identity value in a page, an iframe and every worker type with WebGL or WebGPU (`OffscreenCanvas` in dedicated workers) and compares it with the profile: 100% exact match in both engines.
- The rules engine rejects renderer strings whose template doesn't match the browser and backend: 100% of M1 GPU parts pass.

---

## Part C. Backends

### C1. Full mode
**Expected behaviour.** The browser's own GPU process draws on the profile's own GPU, so identity, limits, extensions, features, blocklist decisions, workarounds, precision and pixels are all the device's.

**Technique: exact-GPU grid placement.** The grid holds hosts with each profile GPU's model and driver version. A full-mode session is placed on a host whose GPU part matches the profile's (vendor ID, device ID, driver version); the browser launches with the ANGLE backend of the profile's OS (`--use-angle=d3d11` for Windows profiles, `metal` for macOS, `vulkan` for Android and Linux profiles where the profile's GPU part names Vulkan). Every graphics value then comes from the real hardware.

For parity comparisons with lite mode's software rendering, a session can run the browser's software path on the same host (`--use-angle=swiftshader`, `--use-webgpu-adapter=swiftshader`, `--disable-gpu-compositing`).

**Usage.**
```ts
await launch('win11-edge-stable-rtx3060-1440p', { engine: 'full' });                     // hardware path on an RTX 3060 host
await launch('win11-edge-stable-rtx3060-1440p', { engine: 'full', gpuPath: 'software' }); // SwiftShader in the browser
```
Report: `graphics.backend` = `{ engine: 'full', path: 'hardware', host: 'grid-gpu-12', device: 'NVIDIA GeForce RTX 3060 Laptop GPU', driver: '<version>', angle: 'd3d11', skia: 'graphite' }`.

### C2. The lite-mode `GpuBackend` interface
Lite mode provides WebGL contexts and WebGPU adapters through one interface with four user-facing modes: `swiftshader`, `host`, `farm` and `wgpu`.

```ts
interface GpuBackend {
  readonly kind: 'swiftshader' | 'host' | 'farm' | 'wgpu';
  describe(): GpuBackendInfo;                              // device, driver, API, limit ceilings
  createGlContext(opts: GlContextOptions): GlContext;       // ANGLE EGL context, GLES 2.0 / 3.0
  requestAdapter(opts: AdapterOptions): Promise<WgpuAdapter | null>;
  importSharedImage(img: SharedImageHandle): GpuTexture;    // video frames, ImageBitmaps, canvases
  readback(target: Surface, region?: Rect): Promise<PixelBuffer>;
  simulateLoss(api: 'webgl' | 'webgpu', reason: 'reset' | 'destroyed' | 'oom'): void;
  stats(): GpuStats;                                        // memory, queue depth, frame timings
}
```

```text
  WebGL / WebGPU bindings (lite DOM)
          │
  @devicelab/graphics: identity + limits + extension/feature gating + decisions + workarounds
          │
  GpuBackend ─┬─ swiftshader: ANGLE(Vulkan) + Dawn(Vulkan) → SwiftShader Vulkan ICD (CPU)
              ├─ host:        ANGLE(D3D11|Metal|Vulkan) + Dawn(D3D12|Metal|Vulkan) → host GPU
              ├─ farm:        GLES stream + dawn::wire ──network──► farm worker → profile's GPU
              └─ wgpu:        wgpu-core + wgpu-hal → SwiftShader (Vulkan) or host GPU
```
- **Profile limits layer:** above every backend, `@devicelab/graphics` reports the profile's limits and validates every call against them, so an allocation over the profile's `MAX_TEXTURE_SIZE` fails exactly as on the device.
- **Shared images:** canvases, video frames and `ImageBitmap`s are shared between Skia, ANGLE and Dawn as backend textures (EGL images, Vulkan external memory, `IOSurface`, DXGI shared handles), mirroring Chromium's `SharedImage` system.

### C3. `swiftshader` (the default)
**Technologies.**

| Component | Role | Source and tracking | Licence | Platforms |
|---|---|---|---|---|
| SwiftShader | CPU implementation of Vulkan 1.3 (a Vulkan ICD) | Latest release, and the revision each Chromium milestone pins in `DEPS` | Apache-2.0 | Windows, macOS, Linux; x64 and Arm64 |
| Reactor (Subzero JIT) | Compiles SPIR-V shaders and pipeline state into host machine code | Same revision | Apache-2.0 | as above |
| ANGLE (Vulkan backend) | OpenGL ES 2.0/3.0 on SwiftShader | Revision per milestone | BSD-3-Clause | as above |
| Dawn (Vulkan backend) | WebGPU on SwiftShader | Revision per milestone | BSD-3-Clause | as above |

**Architecture.** ANGLE and Dawn load SwiftShader's Vulkan ICD directly from devicelab's package, with no system Vulkan loader. Reactor JIT-compiles each pipeline into routines; rasterisation is tiled across a thread pool whose size is fixed per profile.

**Technique: profile-configured device limits.** SwiftShader's physical-device limits are compiled from a table. devicelab builds SwiftShader with that table replaced by a runtime limits structure, filled at device creation from the profile's GPU part (texture dimensions, sample counts, uniform and storage buffer sizes, bind-group counts, compute workgroup limits). ANGLE and Dawn then derive their WebGL and WebGPU limits from the Vulkan device exactly as they do on real hardware, and the `@devicelab/graphics` limits layer reports and enforces the profile's values. Each configured limit is verified by running the Khronos tests and the WebGPU CTS at that value.

**Determinism.** Output is byte-identical across hosts of the same CPU architecture for the same thread count and JIT backend. x64 and Arm64 hosts can differ in the last bit of fused multiply-add and transcendental results, so references are stored per architecture.

**Usage.**
```ts
const env = await launch('linux-chrome-stable-amd-rx6600-1080p', { engine: 'lite' });   // gpu: 'swiftshader'
const page = await env.newPage();
await page.goto('https://app.test/viewer');
await page.screenshot({ path: 'viewer.png' });                 // identical on every x64 host
env.report().graphics.backend;
// { kind: 'swiftshader', jit: 'subzero', threads: 8, limits: 'profile', limitSource: 'gpu/amd-rx6600' }
```

**Performance.** A 1920×1080 frame of the reference WebGL scenes renders in under 200 ms at 8 threads; context creation takes under 30 ms with a warm shader cache.

**Technical constraints.** CPU rendering time grows with resolution and shader complexity and shrinks with cores; very large limits use host memory (a 16384² RGBA8 texture is 1 GiB); compressed-texture formats are exposed when SwiftShader decodes them (BC, ETC2 and ASTC are implemented).

### C4. `host`
**Technique.** ANGLE and Dawn run on the host's real GPU with the native API of the profile's OS: Direct3D 11 (ANGLE) and Direct3D 12 (Dawn) on Windows, Metal on macOS, Vulkan on Linux. The limits layer reports the profile's limits; the report records, per limit, whether the host GPU's ceiling is at least the profile's value.

```ts
await launch(profile, { engine: 'lite', gpu: 'host' });
env.report().graphics.backend;
// { kind: 'host', device: 'NVIDIA GeForce RTX 4070', angle: 'd3d11', dawn: 'd3d12', profileGpu: 'nvidia-rtx-3060-laptop', limitsWithinHost: true }
```
**Performance.** Within 1.5× of the browser's own frame time on the same GPU for the reference scenes.

### C5. `farm`: the render farm (`@devicelab/render-farm`)
**Expected behaviour.** Rendering runs on a real GPU of the profile's exact model and driver. Pixels, precision behaviour and driver behaviour are the real device's.

**Architecture.**
```text
 Lite session (any host)                          Render farm worker (GPU host)
 ┌───────────────────────────────┐   QUIC        ┌──────────────────────────────────────────┐
 │ WebGPU binding → dawn::wire   │ ───────────►  │ dawn::wire::WireServer → Dawn native     │
 │   WireClient + serializer     │   streams     │   → D3D12 / Metal / Vulkan → GPU         │
 │ WebGL binding → GLES encoder  │ ───────────►  │ GLES decoder → ANGLE → D3D11/Metal/Vulkan│
 │ readbacks/frames ◄────────────┤ ◄───────────  │ readback encoder (lossless, zstd)        │
 └───────────────────────────────┘               │ worker agent: isolation, reset, metrics  │
            ▲                                    └──────────────────────────────────────────┘
            │ placement                                       ▲
 ┌──────────┴──────────┐   inventory, health, queue           │
 │ @devicelab/grid       │──────────────────────────────────────┘
 └──────────────────────┘
```

**Technique: API-level command streaming.**
- **WebGPU over `dawn::wire`:** the same client/server split Chrome uses between renderer and GPU process. The client serialises commands into buffers; the server deserialises and calls Dawn native; object handles, mapped-buffer contents, errors and callbacks return as wire messages. Client and server are built from the same Dawn revision as the profile's milestone.
- **WebGL over a GLES command stream:** an encoder generated from the Khronos `gl.xml` registry serialises every OpenGL ES 2.0 and 3.0 entry point, resolving client-side state (client vertex arrays, pixel-store parameters) into explicit uploads, in the style of Chromium's GLES2 command buffer. The server replays the stream into ANGLE. State queries (`getParameter`, `getError`, `getShaderPrecisionFormat`, `getProgramParameter`) are answered from client-side shadow state that mirrors the server's, so only real readbacks (`readPixels`, `getBufferSubData`, `finish`) wait for a round trip.
- **Transport:** one QUIC connection per session with separate streams for commands, uploads and readbacks; uploads are compressed with zstd; readbacks are lossless.
- **Placement:** the grid places a session on a worker whose GPU model, driver version and OS match the profile's GPU part.
- **Isolation:** each session gets its own worker process, its own D3D/Metal/Vulkan device and its own Dawn and ANGLE instances; a device reset is performed between tenants after any error.
- **Driver pinning:** each worker image pins one driver version, and the profile's `gpu.driver` selects it.

**Usage.**
```ts
const env = await launch('win11-edge-stable-rtx3060-1440p', { engine: 'lite', gpu: 'farm' });
await launch(profile, { engine: 'lite', gpu: { kind: 'farm', driver: '<driver version>' } });
env.report().graphics.backend;
// { kind: 'farm', worker: 'farm-eu-07', device: 'NVIDIA GeForce RTX 3060 Laptop GPU', driver: '<version>', rttMs: 4.1 }
```
```bash
devicelab grid status --gpus      # farm GPUs, drivers, queue depth, health
```

**Performance.** Placement under 2 s; round trip under 10 ms within a region; readback of a 1920×1080 RGBA8 frame under 25 ms; draw-heavy WebGL scenes sustain at least 30 frames per second.

**Technical constraints.** Synchronous readbacks pay one network round trip each; `dawn::wire`'s format changes between Dawn revisions, which is why client and server are always built from the same revision.

**Testing.** Farm renders are compared with real-device captures of the same GPU and driver: byte-identical on at least 95% of reference scenes (Part L).

### C6. `wgpu`
**Technique.** wgpu-core, wgpu-hal and Naga at the revision each Firefox release vendors, driving WebGPU for Firefox profiles, so validation messages, limit handling and WGSL errors follow Firefox. wgpu runs on SwiftShader through its Vulkan backend (deterministic) or on the host GPU's native API.
```ts
await launch('linux-firefox-stable-intel-1080p', { engine: 'lite', gpu: 'wgpu' });
```

### C7. Mode selection
- `swiftshader` is the default for every profile; `wgpu` is the WebGPU implementation for Firefox profiles in every mode; `host` and `farm` are chosen with the `gpu` launch option.
- The report records the mode in use, and a session whose mode can't start ends with an error naming the missing resource (for example "no farm worker with this GPU and driver").

---

## Part D. Canvas 2D

### D1. Expected behaviour and specs
The HTML Standard's canvas section: `CanvasRenderingContext2D`, `OffscreenCanvasRenderingContext2D`, `Path2D`, `ImageBitmap`, `TextMetrics`, `ImageData`, `CanvasRenderingContext2DSettings` (`alpha`, `desynchronized`, `colorSpace`, `colorType`, `willReadFrequently`), filters, `roundRect`, `reset()`, conic gradients, and the text properties (`letterSpacing`, `wordSpacing`, `fontKerning`, `fontStretch`, `fontVariantCaps`, `textRendering`).

### D2. Technologies

| Component | Role | Source and tracking | Licence | Platforms |
|---|---|---|---|---|
| Skia | Path rendering, text drawing, images, filters, encoding | Latest, and the revision each Chromium milestone pins | BSD-3-Clause | all |
| HarfBuzz and the profile's fonts | Text shaping for `fillText` and `measureText` | Latest, and per-milestone revision | MIT | all |
| skcms | Color-space conversion | Bundled with Skia | BSD-3-Clause | all |
| libpng, zlib, libjpeg-turbo, libwebp | `toBlob` and `toDataURL` encoders | Per-milestone versions | BSD / zlib | all |

### D3. Technique: Skia with Chromium's canvas resource model
- Each call maps to Skia calls on an `SkCanvas`, with state handling (save and restore, shadows, filters, clipping) implemented as Blink's `BaseRenderingContext2D` does it.
- **Raster path decision:** a canvas uses GPU raster (Skia Graphite on the session's `GpuBackend`) or CPU raster (Skia raster) by Chromium's rules: GPU raster when accelerated canvas is enabled for the profile's GPU and the canvas is within the accelerated size range; CPU raster when `willReadFrequently: true` is set or after the canvas is switched by repeated `getImageData` readbacks; the thresholds and switch counts are taken from each milestone's canvas code into data.
- **Recording and flushing:** operations are recorded into a paint-op buffer and flushed at the same points Chromium flushes (readback, compositing, `drawImage` of the canvas into another), so readback timing and pixels match.
- **Text:** `fillText` and `strokeText` shape with HarfBuzz and rasterise with the profile OS's text rasteriser behaviour (DirectWrite on Windows profiles, Core Text on Apple profiles, FreeType on Linux, ChromeOS and Android profiles); `measureText` returns the target's metrics, including `actualBoundingBox*`, `fontBoundingBox*`, `emHeight*` and baselines.
- **Encoders:** `toDataURL` and `toBlob` use the milestone's encoder libraries and settings: PNG with Chromium's zlib level and filter choice, JPEG default quality 0.92, WebP default quality 0.8.
- **`OffscreenCanvas`:** `transferControlToOffscreen()` moves a canvas to a worker; frames committed from the worker appear on the next compositor frame without the main thread; `convertToBlob()`, `transferToImageBitmap()` and `ImageBitmapRenderingContext` follow the same encoders and transfer semantics (sources detach after transfer).
- **Context loss:** GPU-raster canvases are lost and restored with `contextlost` and `contextrestored` events when the backend loses its device.

### D4. Usage
```ts
const page = await env.newPage();
await page.setContent('<canvas id=c width=300 height=150></canvas>');
const url = await page.evaluate(() => {
  const c = document.getElementById('c') as HTMLCanvasElement;
  const ctx = c.getContext('2d', { colorSpace: 'display-p3', willReadFrequently: true })!;
  ctx.font = '16px system-ui'; ctx.fillText('Hello', 10, 30);
  return c.toDataURL('image/png');
});
await env.graphics.canvasPath(page, '#c');   // 'cpu' (willReadFrequently) or 'gpu'
```
Report: `graphics.canvas2d` = `{ defaultPath: 'gpu', encoders: { png: '<libpng version>', ... }, textRasterizer: 'directwrite' }`.

### D5. Reference scene library
Text at many sizes, weights and scripts; gradients; curves and paths; every compositing and blend mode; image smoothing levels; shadows and filters; color-space conversions; high-DPI scaling; large canvases; `OffscreenCanvas` in workers. Each scene is a deterministic script under `reference/scenes/canvas2d/` with metadata (size, color space, expected raster path).

### D6. Performance
Lite CPU raster within 1.5× of Chromium's CPU canvas on the scene library; `getImageData` of 1920×1080 in under 15 ms.

### D7. Technical constraints
- GPU and CPU Skia raster differ in anti-aliasing of some paths and in blur implementation, so the raster path decision determines pixels.
- Text pixels depend on the rasteriser and the exact font files.
- PNG bytes are identical only with the same zlib version, level and filter strategy.

### D8. Testing and acceptance
- The web-platform-tests `html/canvas` suite: full mode identical to the unmodified browser; lite mode agreeing with full mode on at least 95% of tests at v1.0 and at least 99% at the parity bar.
- Scene library: FLIP mean ≤ 0.005 against full mode on the same raster path for at least 95% of scenes.

---

## Part E. WebGL 1 and 2

### E1. Expected behaviour and specs
Khronos WebGL 1.0 and 2.0, the WebGL extension registry, and the HTML canvas context rules.

### E2. Capabilities from the profile
- **Limits by category:** texture (`MAX_TEXTURE_SIZE`, `MAX_CUBE_MAP_TEXTURE_SIZE`, `MAX_3D_TEXTURE_SIZE`, `MAX_ARRAY_TEXTURE_LAYERS`, `MAX_TEXTURE_IMAGE_UNITS`, `MAX_COMBINED_TEXTURE_IMAGE_UNITS`, `MAX_VERTEX_TEXTURE_IMAGE_UNITS`, `MAX_TEXTURE_LOD_BIAS`); framebuffer (`MAX_RENDERBUFFER_SIZE`, `MAX_VIEWPORT_DIMS`, `MAX_DRAW_BUFFERS`, `MAX_COLOR_ATTACHMENTS`, `MAX_SAMPLES`); shader (`MAX_VERTEX_ATTRIBS`, `MAX_VERTEX_UNIFORM_VECTORS`, `MAX_FRAGMENT_UNIFORM_VECTORS`, `MAX_VARYING_VECTORS`, uniform-block and transform-feedback limits); rasteriser (`ALIASED_LINE_WIDTH_RANGE`, `ALIASED_POINT_SIZE_RANGE`); misc (`MAX_ELEMENT_INDEX`, `MAX_SERVER_WAIT_TIMEOUT`).
- **Extension list** per browser, backend and GPU, in the order the browser returns it.
- **Shader precision formats** for every shader type and precision.
- **Unmasked vendor and renderer strings** (Part B), and `getContextAttributes()` defaults.

### E3. Context behaviour
- `antialias` with the device's MSAA sample count; `preserveDrawingBuffer`; `desynchronized`; `premultipliedAlpha`; `alpha`; `depth`; `stencil`.
- `powerPreference` choosing between the profile's integrated and discrete GPUs on dual-GPU profiles.
- `failIfMajorPerformanceCaveat` following the profile's software or hardware path: on a profile whose GPU is blocklisted, context creation with the flag fails, as in the browser.
- Context-creation failures fire `webglcontextcreationerror` with the browser's `statusMessage`.

### E4. Technique: ANGLE WebGL-compatibility contexts with Blink-equivalent bindings
- Each WebGL context is an ANGLE EGL context created with `EGL_ANGLE_webgl_compatibility`, the mode Chromium's GPU process uses: ANGLE enforces WebGL's GL-level restrictions, and extensions are enabled on request through `GL_ANGLE_request_extension`.
- devicelab's WebGL bindings (generated from the WebGL IDL) implement the binding-level behaviour Blink's `WebGLRenderingContextBase` implements: argument conversion, `null` handling, `INVALID_*` error generation order, lost-context no-ops, the per-page context limit and oldest-context eviction.
- **Shader pipeline:**
```text
 GLSL ES 1.00 / 3.00 ─► ANGLE translator (WebGL spec mode + profile's workaround compile options)
                         ├─► HLSL ─► D3D compiler ─► D3D11 driver          (Windows profiles)
                         ├─► MSL  ─► Metal compiler                         (Apple profiles)
                         └─► SPIR-V ─► Vulkan driver or SwiftShader Reactor  (Linux, Android, software)
```
Compile errors and info logs come from the same translator revision the browser ships, so messages match.

### E5. Context loss
- Simulated GPU resets and `WEBGL_lose_context`, with the browser's event sequence (`webglcontextlost`, `preventDefault` to allow restore, `webglcontextrestored`) and restore behaviour, so apps can test recovery.
```ts
await env.gpu.loseContext({ api: 'webgl', page, reason: 'reset' });                      // every WebGL context in the page
await env.gpu.loseContext({ api: 'webgl', page, selector: '#scene', restoreAfterMs: 500 });
```
In full mode, the reset is a real GPU-process context loss triggered through Chromium's GPU-process crash test URL (`chrome://gpucrash`) navigated in a separate tab, which loses every context exactly as a driver reset does.

### E6. Why it matters
Apps can test that they choose the right quality tier and fallback path for each GPU class, and recover from context loss, without owning the hardware.

### E7. Usage: a complete example
```ts
const env = await launch('win11-chrome-stable-intel-uhd620-1080p', { engine: 'lite' });
const page = await env.newPage();
await page.goto('https://app.test/3d');
const caps = await page.evaluate(() => {
  const gl = document.createElement('canvas').getContext('webgl2')!;
  const ext = gl.getExtension('WEBGL_debug_renderer_info')!;
  return { max: gl.getParameter(gl.MAX_TEXTURE_SIZE), r: gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) };
});
expect(caps.max).toBe(16384);
expect(await page.locator('#quality').textContent()).toBe('medium');   // the app picked the right tier
```

### E8. Configuration and platforms

| Host OS | ANGLE backend used by `host` mode | System dependency |
|---|---|---|
| Windows x64 and Arm64 | Direct3D 11 | `d3dcompiler_47.dll` (part of Windows) |
| macOS x64 and Arm64 | Metal | none |
| Linux x64 and Arm64 | Vulkan | the GPU vendor's Vulkan driver |
| any | SwiftShader (`swiftshader` mode) | none (bundled) |

### E9. Performance
Context creation under 30 ms with a warm cache; `getParameter` answered from the limits layer in under 1 µs.

### E10. Technical constraints
- After translation, the driver compiles the shader, so on `host` mode compile timing and some precision behaviour are the host driver's.
- Extensions tied to hardware features (for example `EXT_texture_compression_bptc`, `WEBGL_compressed_texture_astc`) are available when the backend device supports them.

### E11. Testing and acceptance
- The Khronos WebGL conformance tests in both engines: full mode identical to the unmodified browser; lite mode on `swiftshader` agreeing with full mode on SwiftShader on at least 99% of tests.
- Every M1 GPU's limits, extensions and precision formats reported exactly (100%) and honoured (allocation at each limit succeeds; one above fails with the browser's error).

---

## Part F. WebGPU

### F1. Expected behaviour and specs
W3C WebGPU and WGSL: adapters, devices, queues, buffers, textures, samplers, bind groups, pipelines, render and compute passes, canvas contexts, error scopes, device loss, and the limits and features model.

### F2. Capabilities from the profile
- **Adapter info** (Part B1).
- **Limits** with each browser's tiering applied: Chromium reports adapter limits rounded down to tier values so that adapters of the same class report identical limits; the tier tables for each milestone are stored as data and applied to the GPU's raw limits.
- **Features:** `texture-compression-bc`, `texture-compression-etc2`, `texture-compression-astc`, `shader-f16`, `timestamp-query`, `float32-filterable`, `float32-blendable`, `depth32float-stencil8`, `rg11b10ufloat-renderable`, `bgra8unorm-storage`, `dual-source-blending`, `clip-distances`, `subgroups` and every later feature as it ships.
- **Preferred canvas format** (`navigator.gpu.getPreferredCanvasFormat()`: `bgra8unorm` on desktop platforms, `rgba8unorm` on Android), `powerPreference`, and fallback adapters (`forceFallbackAdapter`).
- **WGSL language features** (`navigator.gpu.wgslLanguageFeatures`).

### F3. Technique: Dawn over an in-process `dawn::wire`
```text
 WebGPU bindings (generated from webgpu.idl)
      │
 dawn::wire client ──(in-process ring buffer, or QUIC to the farm)──► dawn::wire server
      │                                                                   │
      ▼                                                                   ▼
 callbacks delivered on the event loop                         Dawn native + Tint
                                                               → D3D12 | Metal | Vulkan | SwiftShader
```
- The bindings talk to a `dawn::wire` client; a wire server on a native thread drives Dawn. This is the split Chrome uses, so asynchronous operations (`mapAsync`, `onSubmittedWorkDone`, `createRenderPipelineAsync`), error delivery and callback ordering follow Chrome, and the same path serves the `farm` mode.
- WGSL compiles with Tint at the profile's milestone revision, so `GPUCompilationInfo` messages match Chrome. Firefox profiles use the `wgpu` mode (Part C6) with Naga.
- Canvas configuration (`configure({ device, format, alphaMode, colorSpace, toneMapping })`) presents through the lite compositor (Part I).
- Timestamp queries are quantised to the target browser's resolution.

### F4. Device loss and errors
Simulated device loss (`device.lost` with `destroyed` or `unknown`), out-of-memory and validation errors, with the browser's error scopes (`pushErrorScope`, `popErrorScope`), `uncapturederror` events and message text.
```ts
await env.gpu.loseDevice({ page, reason: 'unknown' });
await env.gpu.injectError({ page, type: 'out-of-memory', on: 'createBuffer', count: 1 });
```

### F5. Usage
```ts
const env = await launch('macos15-chrome-stable-m3-pro', { engine: 'lite', gpu: 'host' });
const r = await (await env.newPage()).evaluate(async () => {
  const a = (await navigator.gpu.requestAdapter())!;
  return { maxBuf: a.limits.maxBufferSize, f16: a.features.has('shader-f16'), arch: a.info.architecture };
});
```
Report: `graphics.webgpu` = `{ implementation: 'dawn@<rev>', compiler: 'tint@<rev>', limitsTier: '<tier>', limits: 'exact', features: 'exact' }`.

### F6. Configuration and platforms

| Host OS | Dawn backend (`host` mode) | wgpu backend (`wgpu` mode on host GPU) |
|---|---|---|
| Windows | Direct3D 12 | Direct3D 12 |
| macOS | Metal | Metal |
| Linux | Vulkan | Vulkan |
| any (`swiftshader`) | Vulkan on SwiftShader | Vulkan on SwiftShader |

### F7. Performance
Adapter request under 50 ms warm; pipelines cached per profile, backend and shader hash.

### F8. Technical constraints
- Feature availability follows the device: BC compression on desktop GPUs, ETC2 and ASTC on mobile and Apple GPUs and on SwiftShader.
- WGSL error text is compiler-specific (Tint, Naga, WebKit's compiler), which is why the compiler follows the browser family.

### F9. Testing and acceptance
- The WebGPU CTS (gpuweb/cts) in both engines: full mode identical to the unmodified browser; lite mode on `swiftshader` agreeing with full mode on SwiftShader on at least 98% of cases.
- Limits and features for every M1 profile reported exactly (100%) and enforced (`requestDevice` above a limit fails as in the browser).

---

## Part G. WebNN

**Expected behaviour.** W3C Web Neural Network API: `navigator.ml.createContext({ deviceType })`, `MLGraphBuilder`, operators and data types, `MLContext.opSupportLimits()`, tensor creation and graph dispatch.

**Technique: Chromium's per-OS WebNN backends.** WebNN graphs compile and run on the backend Chromium ships for the host OS:

| Host OS | Backend | Devices |
|---|---|---|
| Windows | Windows ML (ONNX Runtime with the DirectML, NPU and CPU execution providers) | CPU, GPU, NPU |
| macOS | Core ML | CPU, GPU, Neural Engine |
| Linux, ChromeOS, Android | LiteRT (CPU with XNNPACK, GPU delegate) | CPU, GPU |

The profile's operator and data-type support (`opSupportLimits()` answers harvested from the target browser on the target device) gates graph building, so a graph that the target can't build fails the same way.

**Usage.**
```json
"ml": { "webnn": { "devices": ["cpu", "gpu", "npu"] } }
```
```ts
const ok = await page.evaluate(async () => !!(await navigator.ml.createContext({ deviceType: 'npu' })));
```
Report: `graphics.webnn` = `{ backend: 'windows-ml', executionProvider: 'directml', devicesExecuted: ['gpu'] }`.

**Testing.** The web-platform-tests `webnn/` suite in both engines; numerical results within each operator's WPT tolerance.

---

## Part H. WebXR

**Expected behaviour.** WebXR Device API sessions (`inline`, `immersive-vr`, `immersive-ar`) render to simulated headsets through the WebXR Test API (`navigator.xr.test`: `simulateDeviceConnection`, `FakeXRDevice` with views, poses, input sources and hit-test results), with each headset's resolution, field of view and refresh rate from the profile.

**Technique.** Both engines expose the WebXR Test API, driven by devicelab's headset model: in full mode, Chromium's test API (the one Chromium's own WebXR web-platform-tests use) is enabled for the session and controlled through `@devicelab/instrumentation`; in lite mode, devicelab implements the same API surface and renders each eye's view through the session's `GpuBackend`.

**Usage.**
```json
"devices": { "xr": ["xr/meta-quest-3"] }
```
```ts
const hmd = env.devices.xr.headset('meta-quest-3');
await hmd.setPose({ position: [0, 1.6, 0], orientation: [0, 0, 0, 1] });
await hmd.pressButton('trigger');
```

**Testing.** The web-platform-tests `webxr/` suite in both engines; per-eye frames compared with full mode at the Part L thresholds.

---

## Part I. Compositing

**Expected behaviour.** Stacking contexts, layer promotion (`will-change`, 3D transforms, video, canvases, fixed-position elements in scrollers), 3D transforms with `preserve-3d` and `perspective`, `backdrop-filter`, `mix-blend-mode`, `isolation`, compositor-driven animations, compositor scrolling, video overlays.

**Technique: a lite compositor modelled on Chromium's `cc`.**
```text
 layout tree ─► paint (Skia display lists per layer) ─► layer tree (promotion rules as data)
     ─► tiles rasterised (CPU or GPU) ─► frame aggregation (one CompositorFrame per page)
     ─► surface: screenshot, farm readback, or video capture of the page
```
- Layer promotion follows each engine's compositing reasons, extracted as data per version.
- Compositor animations (transform, opacity, filter and scroll-driven animations) run on the compositor clock and continue while the main thread is busy.
- Scrolling of composited scrollers happens on the compositor thread, so `scroll` events and visual position relate as in the browser.

**Usage.**
```ts
await page.screenshot({ path: 'modal.png' });                              // includes backdrop-filter
const layers = await env.graphics.layers(page);                            // layers with promotion reasons
expect(layers.find(l => l.selector === '.toolbar')?.reason).toBe('will-change: transform');
```

**Testing.** Compositing reference pages within the Part L thresholds against full mode; promotion reasons equal to Chromium's CDP `LayerTree` domain output for Chromium profiles (100% on the compositing suite).

---

## Part J. Color management and display

### J1. Expected behaviour and specs
CSS Color 4 and 5; Media Queries 4 and 5 (`color-gamut`, `dynamic-range`, `video-dynamic-range`, `color`, `color-index`); canvas `colorSpace` and `colorType`; WebGPU canvas `colorSpace` and `toneMapping`; image color profiles (ICC v2 and v4, CICP); HDR images and video.

### J2. Technique: skcms end to end
- Images are decoded with their embedded profiles and converted by skcms into the compositor's working space; canvases keep their declared color space through `getImageData` and `putImageData`; the compositor composes in the profile's output color space.
- **Output color spaces:** sRGB, Display P3, Rec. 2020, and HDR outputs (scRGB linear, PQ, HLG) for displays with HDR.
- **HDR:** where the profile's display has HDR, `dynamic-range: high` matches, float16 canvases (`colorType: 'float16'`) and WebGPU `toneMapping: { mode: 'extended' }` keep values above 1.0; HDR screenshots are 16-bit PNG with a PQ or linear profile.
- **Full mode:** `--force-color-profile=<srgb|display-p3-d65|rec2020|scrgb-linear|hdr10|generic-rgb|color-spin-gamma24>` sets Chromium's output space; Firefox uses `gfx.color_management.mode` and `gfx.color_management.display_profile`; each grid host's display output carries a programmable EDID emulator that presents the profile's display (gamut, HDR metadata, resolution and refresh rate), so the browser and OS read the profile's display as connected hardware.

### J3. Usage
```json
"display": { "ref": "display/macbook-pro-14-xdr", "colorProfile": "display-p3-d65", "hdr": true }
```
```ts
expect(await page.evaluate(() => matchMedia('(color-gamut: p3)').matches)).toBe(true);
await page.screenshot({ path: 'hero.png', colorSpace: 'display-p3' });
await page.screenshot({ path: 'hero-hdr.png', hdr: 'pq-16bit' });
```

### J4. Testing
Color scenes (gamut boundaries, ICC-tagged images, CICP video frames, wide-gamut canvas round trips): `getImageData` values exact against full mode; ΔE2000 ≤ 1.0 on at least 99% of pixels against full mode with the same forced profile.

---

## Part K. Video and WebCodecs in graphics

**Expected behaviour.** Hardware decode and encode capabilities per GPU drive `MediaCapabilities.decodingInfo` and `encodingInfo` (`supported`, `smooth`, `powerEfficient`) and WebCodecs `isConfigSupported` answers. Video frames enter graphics through `drawImage(video)`, `texImage2D(video | VideoFrame)`, `createImageBitmap(VideoFrame)`, `copyExternalImageToTexture` and WebGPU `importExternalTexture`.

**Technique: FFmpeg's libavcodec with hardware acceleration.** Lite mode decodes with libavcodec, using its hardware-acceleration interfaces on the host's video engine (D3D11VA and D3D12VA on Windows, VideoToolbox on macOS, VA-API on Linux) and its software decoders (dav1d for AV1, libvpx for VP8 and VP9) for the deterministic `swiftshader` mode. Decoded frames stay on the GPU as NV12 or P010 textures and are shared with ANGLE and Dawn through the same shared-image path; in `farm` mode, decoding runs on the farm worker, next to the GPU that draws the frames. The capability answers come from the profile's GPU part, so a page sees the target device's `smooth` and `powerEfficient` values.

**Usage.**
```ts
const info = await page.evaluate(() => navigator.mediaCapabilities.decodingInfo({
  type: 'media-source',
  video: { contentType: 'video/mp4; codecs="av01.0.08M.08"', width: 3840, height: 2160, bitrate: 2e7, framerate: 60 } }));
// { supported: true, smooth: true, powerEfficient: true }
```

**Testing.** The web-platform-tests `webcodecs/` and `media-capabilities/` suites in both engines; video-to-texture scenes within the Part L thresholds.

---

## Part L. Reference renders and comparison

### L1. Capture pipeline
```text
 reference/scenes/*  ─► capture runner (full mode, unmodified browser)
                          on: device farm | reference host pool | render farm | device cloud
                      ─► PNG (and 16-bit HDR variants) + metadata JSON
                      ─► Git LFS: reference/captures/<gpu>/<driver>/<os>/<browser>-<version>/<scene>.png
```
- Reference scenes are captured on real devices and stored with full metadata: GPU and driver version, ANGLE and Skia backend, color profile, DPR, font-manifest hash, browser version, switches, CPU architecture and thread count.
- Renders are captured on both the hardware and software paths, so every lite mode has a matching reference.
- The render farm holds every M1 GPU, so `farm` renders are compared with real-device captures pixel for pixel.
- Validation uses them to measure how far each engine's output is from each real device, as one part of the accuracy score.

### L2. The comparison metric set
Every comparison runs the same two-stage metric:
1. **Exact match:** byte equality of the decoded pixels. Equal images pass immediately.
2. **FLIP** (NVIDIA's perceptual image-difference metric) for images that differ: the per-pixel FLIP error map is stored as the diff image, and the mean and 99th-percentile FLIP values are the scores. Color scenes add the mean ΔE2000 in CIELAB.

### L3. Usage
```bash
devicelab scenes capture --profile win11-edge-stable-rtx3060-1440p --path hardware
devicelab scenes run --profile win11-edge-stable-rtx3060-1440p --engine lite --gpu swiftshader
devicelab scenes compare --against reference --report out/scenes.html
```
```ts
const result = await env.graphics.compareScene('webgl/pbr-helmet', { against: 'reference' });
// { exact: false, flipMean: 0.0031, flipP99: 0.041, diff: 'out/pbr-helmet.flip.png' }
```

### L4. Acceptance thresholds (ADR 5 records them)
- Software path: lite (`swiftshader`) vs full mode on SwiftShader byte-identical on at least 90% of WebGL and WebGPU scenes, and FLIP mean ≤ 0.01 on the rest.
- Hardware path: `farm` vs the real device with the same GPU and driver byte-identical on at least 95% of scenes.
- Canvas 2D: FLIP mean ≤ 0.005 against full mode on the same raster path for at least 95% of scenes.

### L5. Determinism, caches and GPU memory
- **Determinism:** SwiftShader's thread count is fixed per profile and recorded with each render; the JIT backend is pinned per milestone; screenshots are taken at a frame boundary after pending GPU work completes (`glFinish`, `queue.onSubmittedWorkDone`); under the virtual clock, canvases redrawn from `requestAnimationFrame` give the same frame for the same virtual time.
- **Shader and pipeline caches:** ANGLE's program binary cache, Dawn's pipeline cache and SwiftShader's routine cache are stored per profile, mode and component revision, so the second run of a scene skips compilation. `launch(p, { gpuCache: 'persistent' | 'session' | 'off' })`; `devicelab cache clear --gpu`. A warm cache cuts context and pipeline creation for the reference WebGL scenes by at least 70%. Timing tests that measure compilation use `'off'`.
- **GPU memory:** every mode counts texture, buffer and renderbuffer bytes per context, and the limits layer enforces the profile's video memory (`gpu.memoryMB`), so `OUT_OF_MEMORY` in WebGL and `GPUOutOfMemoryError` in WebGPU happen where they happen on the device.
```json
"gpu": { "ref": "gpu/intel-uhd-620", "memoryMB": 1536 }
```
```ts
const s = await env.gpu.stats();   // { textureBytes, bufferBytes, contexts, oomEvents }
```

### L6. Build and dependencies
- `third_party/` pins Skia, ANGLE, SwiftShader and Dawn at the revisions each supported Chromium milestone uses (read from Chromium's `DEPS`), and wgpu crates at the revisions each Firefox release vendors.
- Skia, ANGLE, Dawn and SwiftShader build with GN and Ninja; devicelab's Rust crates link them through `cxx` bridges; results ship as prebuilt binaries for the six platform targets.
- One build per milestone is a versioned optional package (`@devicelab/lite-gpu-<milestone>-<platform>`), downloaded the first time a profile needs it; under 60 MB compressed per milestone and platform.

---

## Part M. The graphics section of the applied report
```json
"graphics": {
  "backend": { "mode": "farm", "device": "NVIDIA GeForce RTX 3060 Laptop GPU", "driver": "<version>", "angle": "d3d11", "skia": "graphite" },
  "identity": { "status": "exact", "mechanism": "data", "verifiedBy": "probe" },
  "decisions": { "status": "exact", "lists": "chromium@<milestone>", "verifiedBy": "probe" },
  "webgl": { "limits": "exact", "extensions": "exact", "conformance": { "agreeWithFull": 0.995 } },
  "webgpu": { "implementation": "dawn@<rev>", "limitsTier": "<tier>", "cts": { "agreeWithFull": 0.985 } },
  "canvas2d": { "defaultPath": "gpu", "textRasterizer": "directwrite" },
  "color": { "outputProfile": "srgb", "hdr": false },
  "memory": { "videoMemoryMB": 1536, "oomEvents": 0 }
}
```
Each entry carries `status`, `mechanism`, `verifiedBy` and `measurements`.

## Part N. API and CLI summary

| Item | Use |
|---|---|
| `launch(p, { gpu })` | `'swiftshader'` (default), `'host'`, `'farm'`, `'wgpu'`, or `{ kind, driver }` |
| `launch(p, { engine: 'full', gpuPath })` | `'hardware'` (default) or `'software'` |
| `launch(p, { gpuCache })` | `'persistent'`, `'session'`, `'off'` |
| `env.gpu.loseContext()`, `env.gpu.loseDevice()`, `env.gpu.injectError()`, `env.gpu.stats()` | Loss, error and memory control |
| `env.graphics.layers(page)`, `env.graphics.canvasPath(page, sel)`, `env.graphics.compareScene(id)` | Inspect compositing and canvas decisions; compare a scene |
| `env.devices.xr.headset(id)` | Drive a simulated headset |
| `devicelab gpu info <profile>` | Identity, limits, decisions, workarounds |
| `devicelab scenes capture | run | compare` | Reference renders |
| `devicelab grid status --gpus` | Render farm inventory |
| `devicelab cache clear --gpu` | Clear shader and pipeline caches |

## Exit criteria
- Every capability value in every profile is sourced and checked by the rules engine.
- Khronos, WebGPU CTS and web-platform-tests canvas results in full mode match the unmodified browser.
- Reference renders exist for every M1 device on both paths.
- Lite-mode Canvas 2D, WebGL and WebGPU results agree with full mode on the matching path at the levels in Part L4.
- SwiftShader-backed lite mode reports and honours the limits of every M1 profile's GPU, confirmed by the Khronos tests and the CTS run at those limits.
- Blocklist and workaround decisions in lite mode match `chrome://gpu` on real hosts for every M1 GPU.
- `farm` renders match real-device captures of the same GPU and driver at the Part L4 thresholds.
