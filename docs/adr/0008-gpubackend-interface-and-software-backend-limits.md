# ADR 0008: The `GpuBackend` interface and software-backend limits

- Status: accepted (owner, 2026-12-25; drafted the same day). Open questions inside take their recommended options
- Records: how contexts and adapters are created per backend, and how profile limits are applied and verified (plans/02-architecture.md "ADRs", row 8).
- Implementation state: the lite-mode `GpuBackend` is **not implemented**. Full mode has a stand-in GPU planner (`packages/full/src/plan/gpu-fallback.ts`), and the devicelab Chromium build has drafted, uncompiled patches (research/gpu-dataset/chromium-patches/). `@devicelab/graphics` was being written while this ADR was drafted and was not used as a source. This ADR therefore fixes the rules both engines share. It proposes the interface but does not record an implementation of it.

## Context

- **Plans.**
  - plans/02-architecture.md "Core interfaces → `GpuBackend`": `id`, `probe()`, `createCanvas2DSurface`, `createWebGLContext(version, attrs, profile)`, `requestAdapter(opts, profile)`, `simulateLoss(target, 'gpu-reset' | 'destroyed' | 'unknown')`, `readback`.
  - plans/06-graphics.md Part C:
    - C1: full mode on exact-GPU grid placement;
    - C2: a different interface sketch, with `kind`, `describe()`, `createGlContext`, `requestAdapter`, `importSharedImage`, `readback`, `simulateLoss(api, 'reset' | 'destroyed' | 'oom')` and `stats()`, plus "the profile limits layer above every backend";
    - C3: SwiftShader with a runtime limits table in place of the compiled one;
    - C4: `host`, which records whether the host's ceiling covers each limit;
    - C5: `farm`;
    - C6: `wgpu`;
    - C7: mode selection.
  - plans/06 Part M: the graphics section of the applied report.
- **Principle.** PLAN.md principle 4: "every value devicelab reports is backed by whatever actually executes … capability limits from a backend configured to deliver them."
- **Research.**
  - research/gpu-identity-options.md §8 sets three full-mode tiers:
    - `identity`: stock browser on a superset host, clamp-only, enforced at wrapped entry points;
    - `native`: the devicelab Chromium build;
    - `hardware`: matching GPU and driver.
  - research/gpu-identity-options.md Part II §12 lists four injection options:
    - A1: build hooks, which cannot raise limits on hardware;
    - A2: a SwiftShader-fork Vulkan ICD, which can raise limits because SwiftShader's limits are compile-time constants in `src/Device/Config.hpp` and the fork implements the larger values;
    - A3: the Vulkan Profiles layer, lower-only and not enforced;
    - A4: a reported-only overlay.
  - The fidelity ceilings are in §21.2.
  - research/gpu-dataset/chromium-patches/PLAN.md:
    - §2.2 gives the lower-only rule per value class;
    - §4 says which patches report and which also enforce (0005 ANGLE caps clamp, 0006 Dawn limits and features, 0008 decode table);
    - §6 lists what is left out on purpose: no raising above the host, no override of `subgroupMinSize/MaxSize`, `isFallbackAdapter` or non-limit WebGL parameters;
    - §7 states the acceptance rule: "100% of hooked fields match the profile wherever profile ≤ host; every host-limited field is reported as such, never silently".
- **Code.**
  - `packages/full/src/types.ts` has `GpuTier = 'identity' | 'native' | 'hardware'` and the `GraphicsPlanner` contract.
  - `packages/full/src/plan/gpu-fallback.ts` implements the `hardware` and `identity` tiers from the GPU part alone. It emits `--use-angle`, per-workaround and ANGLE-feature switches, a script overlay marked `reported` with the reason "clamp-only overlay: values can be lowered to the profile, not raised above the host GPU", and a `gpu.rendering` entry marked `approximate`.
  - Profile GPU data is keyed by backend (`gpu.webgl2.<backend>`, `gpu.webgpu.<family>`; `packages/schema/src/sections.ts`).

## Decision

### 1. One limits layer, shared by every backend and both engines
`@devicelab/graphics` owns a single function that turns the profile's GPU data and a backend's **ceilings** into the **effective capability set** and a report entry for each value:

```text
effective = clamp(profile value, backend ceiling)   per value class, table below
report    = { requested: profile, ceiling, applied: effective, status, reason }
```

Three consumers use it:
- the lite `GpuBackend` implementations (`swiftshader`, `host`, `farm`, `wgpu`);
- the full-mode `identity` tier, where the effective set drives the script overlay and the wrapped entry points;
- the full-mode `native` tier, where the effective set is what the devicelab Chromium hooks must produce. The hooks clamp independently, inside ANGLE and Dawn, and the read-back verifies that both agree.

### 2. The lower-only rule (from chromium-patches/PLAN.md §2.2)

| Value class | Rule |
|---|---|
| Identity strings and ids (renderer, vendor, PCI ids, driver version, WebGPU vendor and architecture) | Replaced. They grant no capability. A backend-templated string (`ANGLE (…, D3D11)`) is used only when the profile's backend equals the running backend |
| "Larger is better" limits (texture sizes, uniform vectors, `maxBufferSize`, …) | `min(ceiling, profile)` |
| "Smaller is better" limits (`MIN_PROGRAM_TEXEL_OFFSET`) | `max(ceiling, profile)`, only when the profile value ≤ 0 |
| Alignments (`UNIFORM_BUFFER_OFFSET_ALIGNMENT`, `min*BufferOffsetAlignment`) | Raised to the profile value only if it is a power of two and a multiple of the ceiling, else the ceiling stays |
| Sets (WebGL extensions, WebGPU features, per-format sample counts, decode profiles) | Intersection: hide what the profile lacks, never add what the backend lacks |
| Shader precision formats | Lowered only, and **reported only** (D3D11 computes in fp32 regardless) |
| Execution properties (`subgroupMinSize/MaxSize`, `isFallbackAdapter`, non-limit WebGL parameters such as `RED_BITS`, `SUBPIXEL_BITS`, `IMPLEMENTATION_COLOR_READ_*`) | Not overridden. The backend's value stays, and a difference from the profile is reported as host-limited |

### 3. Enforcement goes with the value
- A lowered limit or hidden set member is applied **where the backend enforces it**, so the page cannot use more than it is told it has:
  - ANGLE `Caps`, read by validation and the shader translator;
  - Dawn adapter limits and `requiredFeatures` / `requiredLimits` validation;
  - Blink's `disabled_webgl_extensions`;
  - in the stock `identity` tier, the wrapped entry points: texture and renderbuffer sizes, `requestDevice`, `getExtension`.
- A value the backend cannot enforce, such as precision formats, or any overlay value on a path that is not wrapped, is **reported only**. Its status is `reported`, never `exact` (ADR 10).

### 4. Software backends follow the same rule until they are configured to deliver more
- **Today.** SwiftShader's physical-device limits are compile-time constants (research §12, option A2). Until devicelab ships a SwiftShader build whose limits table is filled at device creation from the profile (plans/06 C3; the "vgpu-sw" device, research §21.1 phase 2), `swiftshader` is a clamp-only backend like any hardware backend. A profile value above SwiftShader's compiled ceiling is applied at the ceiling and reported host-limited.
- **After the fork.** A software backend may report a limit **above** its stock ceiling only when its own implementation executes that limit, because then the claim is backed (principle 4). Before such a value can be `exact`, the Khronos WebGL conformance tests and the WebGPU CTS must pass at that value (plans/06 C3).
- **The deterministic-software path in full mode** (WARP, or SwiftShader through `--use-angle=swiftshader`; research §8) is also clamp-only. Its pixels are labelled as not the target GPU's.

### 5. Reporting rules (both engines)
- **One entry per value.** Every profile GPU value gets an entry. When `applied < requested`, or a set member is missing, the entry is `approximate` with `reason: host-limited`, and both the requested value and the ceiling are shown. A host-limited value is never silent (chromium-patches/PLAN.md §7).
- **Backend summary.** `graphics.backend` records the mode or tier, the device and driver that actually execute, the ANGLE and Dawn backends, the source of the limits (`profile` and the part id), and `limitsWithinHost` (true when no value was clamped).
- **Rendering.** Pixels, arithmetic precision, timing and hardware decode are those of the executing device. They are `approximate` unless the device is the profile's own model and driver (`farm`, `hardware` tier), and `exact` only with parity evidence (plans/06 Part L).
- **Profiles built on inferred data.** A value whose profile data is `inferred` keeps that basis in the report. ADR 10 decides how it is labelled. A native hook or a software backend applying it does not make it a measured value of the card.

### 6. Proposed `GpuBackend` shape (to reconcile plans/02 and plans/06 C2)

```ts
interface GpuBackend {
  readonly kind: 'swiftshader' | 'host' | 'farm' | 'wgpu';
  describe(): GpuBackendInfo;   // executing device, driver, API backends, and ceilings for every value class above
  createCanvas2DSurface(size: Size, opts: Canvas2DOptions): Promise<Canvas2DSurfaceHandle>;
  createWebGLContext(version: 1 | 2, attrs: WebGLContextAttributes, caps: EffectiveWebGLCaps):
    Promise<WebGLContextHandle | ContextCreationError>;
  requestAdapter(opts: GPURequestAdapterOptions, caps: EffectiveWebGPUCaps): Promise<GPUAdapterHandle | null>;
  importSharedImage(img: SharedImageHandle): GpuTexture;
  readback(target: SurfaceId, rect?: Rect): Promise<PixelBuffer>;
  simulateLoss(target: ContextId, reason: 'gpu-reset' | 'destroyed' | 'oom' | 'unknown'): Promise<void>;
  stats(): GpuStats;
}
```

- `describe()` replaces plans/02's `probe()` and returns the ceilings the limits layer needs.
- The context and adapter calls take the **effective** caps computed in §1, not the raw profile. A backend never sees a value it would have to clamp itself, and the clamp logic exists once.
- `importSharedImage` and `stats` come from plans/06 C2. `createCanvas2DSurface` comes from plans/02.
- The loss reasons are the union of the two sketches. Each maps to the WebGL `webglcontextlost` status and to the WebGPU `GPUDeviceLostReason` in the bindings.

### 7. Mode selection and failures (plans/06 C7)
- `swiftshader` is the lite default. `wgpu` implements WebGPU for Firefox profiles. `host` and `farm` are chosen with the `gpu` launch option.
- A mode that cannot start ends the session with an error naming the missing resource. A mode that starts but must clamp runs, and its clamped values are reported host-limited (§5).

## Alternatives considered
- **Report the profile's values without enforcing them.** Every backend would look like the profile, but a page could allocate past the reported limits. That breaks principle 4 and makes test results wrong for the very code paths a limit is meant to exercise. Kept only as the `reported` status, for values that cannot be enforced.
- **Raise limits on hardware backends.** This is not possible without unbacked claims: the driver does not implement the larger value (research §12, A1 "no on a hardware device"; chromium-patches/PLAN.md §6).
- **Clamp logic inside each backend.** Four lite backends plus two full-mode tiers would each implement the value-class rules. Rejected: the rules would drift, and the report would differ per backend for the same clamp.
- **Vulkan Profiles layer (`VK_LAYER_KHRONOS_profiles`) as the limits mechanism.** It is lower-only and does not enforce ("cannot add emulated capabilities"; research §12, A3). It could serve as a stock-Linux supplement after a probe, not as the shared mechanism.
- **Pass the raw profile to the backend (plans/02 sketch).** Each backend would need the profile schema and the clamp rules. Rejected in favour of the effective caps.

## Consequences
- **Grid placement.** Placing full-mode `identity`-tier sessions and lite `host` sessions on a host whose GPU is a superset of the profile becomes the way to avoid host-limited entries (research §8, tier 1).
- **SwiftShader until the fork.** Lite `swiftshader` sessions report SwiftShader's compiled ceilings as host-limited for any profile that exceeds them. Large desktop limits (for example `MAX_TEXTURE_SIZE` 16384) need the fork before they can be `exact`.
- **Shared tests.** The capture kit needs enforcement probes for both engines: over-limit `texImage2D` and `renderbufferStorageMultisample`, a hidden `getExtension`, an over-limit `requestDevice`, hidden `requiredFeatures`, and software decode of a removed codec (chromium-patches/PLAN.md §7 gap b). It also needs a field-by-field comparer that classifies each field as `equal`, `host-limited` or `mismatch` (gap a).
- **Planner hand-off.** `packages/full/src/plan/gpu-fallback.ts` must be replaced by the `@devicelab/graphics` planner and keep its `GraphicsPlanner` contract, as its own TODO says.
- **Plan updates.** plans/02 "Core interfaces → `GpuBackend`" and plans/06 C2 should both be updated to the §6 shape once it is accepted.

## Open questions
1. **Interface.** Accept the §6 shape, in particular passing effective caps rather than the profile, and folding `probe()` into `describe()`?
2. **Host-limited policy.** Should a clamped value be a warning by default (as today), with an opt-in `gpu: { onHostLimited: 'error' }`? Or should CI default to failing a session that cannot deliver the profile?
3. **SwiftShader fork.** Commit to the runtime limits table (plans/06 C3, research §21.1 phase 2, 3–6 months estimated) as the way lite mode reaches desktop limits? Until then, is clamp-only SwiftShader acceptable for M1?
4. **Alignment rule.** Raising an alignment to a stricter power-of-two multiple changes allocation behaviour. Confirm it counts as "lower capability" and is allowed.
5. **WARP plus identity.** Should identity strings be applied on software devices (chromium-patches/README.md open question 4)? It affects both engines' deterministic-software baselines.
6. **Confidence floor.** Which provenance and confidence may feed the effective caps at all? `inferred` values with confidence below 0.8 might be dropped so the backend value stays (research/gpu-dataset/phase0-plan.md §8.2 item 4; `make-profile.mjs --min-confidence` implements the mechanism only).
7. **Cross-vendor workarounds.** With a cross-vendor profile on a `host` backend or in the `native` tier, the host runs the profile vendor's workarounds and loses its own. Should a curated set of the host vendor's stability workarounds always be re-added (chromium-patches/README.md open question 1)?
8. **`wgpu` limits.** For Firefox profiles, do the effective caps come from the same Chromium-tiered profile data, or from a separate Firefox capture? Firefox's wgpu applies its own limit handling.
