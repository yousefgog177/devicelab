/**
 * Enforcement probe plan, ported from compare.mjs `planEnforcement()` (COMPARE.md "Enforcement probes").
 *
 * Comparing reported values cannot show that a limit is enforced. Each probe goes one step past a profile value and
 * expects the browser to refuse it, with a positive control at the profile value where useful. The capture kit (v0.3,
 * not written yet) runs the plan and writes `browserCapture.layers.enforcement`; {@link evaluateEnforcement} scores it.
 */
import { byString, isPlainObject, same, sortKeys } from '../util.js';
import type { CaptureDoc, CaptureEnforcement, EnforcementProbe, ProbeOutcome, ProbeResult } from './types.js';

/** The subset of an expected field the planner needs. */
export type ExpectedValues = ReadonlyMap<string, { value: unknown }>;

export function planEnforcement(fields: ExpectedValues, baseline?: CaptureDoc): EnforcementProbe[] {
  const probes: EnforcementProbe[] = [];
  const v = (p: string): unknown => fields.get(p)?.value;
  const glPath = (n: string): string | null =>
    fields.has(`webgl2.params.${n}`)
      ? `webgl2.params.${n}`
      : fields.has(`webgl1.params.${n}`)
        ? `webgl1.params.${n}`
        : null;
  const glv = (n: string): unknown => {
    const p = glPath(n);
    return p ? v(p) : undefined;
  };
  const err = (value: string): ProbeOutcome => ({ kind: 'gl-error', value });
  const glProbe = (
    id: string,
    name: string,
    call: string,
    params: (n: number) => Record<string, unknown>,
    expect: ProbeOutcome,
    control?: { params: (n: number) => Record<string, unknown>; expect?: ProbeOutcome },
  ) => {
    const n = glv(name);
    const p = glPath(name);
    if (typeof n !== 'number' || p === null) return;
    probes.push({
      id,
      layer: 'A',
      patch: '0005',
      api: 'webgl2',
      call,
      params: params(n),
      expect,
      ...(control ? { control: { params: control.params(n), expect: control.expect ?? err('NO_ERROR') } } : {}),
      derivedFrom: [p],
    });
  };
  const at = (f: (n: number) => Record<string, unknown>) => ({ params: f });
  glProbe(
    'webgl2.tex2d-over-max',
    'MAX_TEXTURE_SIZE',
    'texImage2D(TEXTURE_2D, 0, RGBA8, width, 1, 0, RGBA, UNSIGNED_BYTE, null)',
    (n) => ({ width: n + 1 }),
    err('INVALID_VALUE'),
    at((n) => ({ width: n })),
  );
  glProbe(
    'webgl2.cubemap-over-max',
    'MAX_CUBE_MAP_TEXTURE_SIZE',
    'texImage2D(TEXTURE_CUBE_MAP_POSITIVE_X, 0, RGBA8, size, size, 0, RGBA, UNSIGNED_BYTE, null)',
    (n) => ({ size: n + 1 }),
    err('INVALID_VALUE'),
  );
  glProbe(
    'webgl2.tex3d-over-max',
    'MAX_3D_TEXTURE_SIZE',
    'texImage3D(TEXTURE_3D, 0, RGBA8, width, 1, 1, 0, RGBA, UNSIGNED_BYTE, null)',
    (n) => ({ width: n + 1 }),
    err('INVALID_VALUE'),
    at((n) => ({ width: n })),
  );
  glProbe(
    'webgl2.array-layers-over-max',
    'MAX_ARRAY_TEXTURE_LAYERS',
    'texImage3D(TEXTURE_2D_ARRAY, 0, RGBA8, 1, 1, depth, 0, RGBA, UNSIGNED_BYTE, null)',
    (n) => ({ depth: n + 1 }),
    err('INVALID_VALUE'),
    at((n) => ({ depth: n })),
  );
  glProbe(
    'webgl2.renderbuffer-over-max',
    'MAX_RENDERBUFFER_SIZE',
    'renderbufferStorage(RENDERBUFFER, RGBA8, width, 1)',
    (n) => ({ width: n + 1 }),
    err('INVALID_VALUE'),
    at((n) => ({ width: n })),
  );
  glProbe(
    'webgl2.draw-buffers-over-max',
    'MAX_DRAW_BUFFERS',
    'drawBuffers([COLOR_ATTACHMENT0 + i for i < count]) on a bound framebuffer',
    (n) => ({ count: n + 1 }),
    err('INVALID_VALUE'),
    at((n) => ({ count: n })),
  );
  glProbe(
    'webgl2.color-attachment-over-max',
    'MAX_COLOR_ATTACHMENTS',
    'framebufferRenderbuffer(FRAMEBUFFER, COLOR_ATTACHMENT0 + index, RENDERBUFFER, rb)',
    (n) => ({ index: n }),
    err('INVALID_ENUM'),
    at((n) => ({ index: n - 1 })),
  );
  glProbe(
    'webgl2.vertex-attrib-over-max',
    'MAX_VERTEX_ATTRIBS',
    'vertexAttribPointer(index, 4, FLOAT, false, 0, 0)',
    (n) => ({ index: n }),
    err('INVALID_VALUE'),
    at((n) => ({ index: n - 1 })),
  );
  const linkFails: ProbeOutcome = { kind: 'compile-or-link-fails' };
  const links = (f: (n: number) => Record<string, unknown>) => ({
    params: f,
    expect: { kind: 'links' } as ProbeOutcome,
  });
  glProbe(
    'webgl2.vertex-uniform-vectors-over-max',
    'MAX_VERTEX_UNIFORM_VECTORS',
    'vertex shader declaring uniform vec4 u[count], indexed dynamically; link with a trivial fragment shader',
    (n) => ({ count: n + 1 }),
    linkFails,
    links((n) => ({ count: Math.floor(n / 2) })),
  );
  glProbe(
    'webgl2.fragment-uniform-vectors-over-max',
    'MAX_FRAGMENT_UNIFORM_VECTORS',
    'fragment shader declaring uniform vec4 u[count], indexed dynamically',
    (n) => ({ count: n + 1 }),
    linkFails,
    links((n) => ({ count: Math.floor(n / 2) })),
  );
  glProbe(
    'webgl2.varying-vectors-over-max',
    'MAX_VARYING_VECTORS',
    'shader pair passing count vec4 varyings, all read in the fragment shader',
    (n) => ({ count: n + 1 }),
    linkFails,
    links((n) => ({ count: Math.floor(n / 2) })),
  );
  glProbe(
    'webgl2.texture-units-over-max',
    'MAX_TEXTURE_IMAGE_UNITS',
    'fragment shader sampling uniform sampler2D s[count], all used',
    (n) => ({ count: n + 1 }),
    linkFails,
    links((n) => ({ count: n })),
  );
  glProbe(
    'webgl2.uniform-block-size-over-max',
    'MAX_UNIFORM_BLOCK_SIZE',
    'vertex shader with one std140 uniform block holding vec4 v[count], indexed dynamically',
    (n) => ({ count: Math.floor(n / 16) + 1 }),
    linkFails,
    links((n) => ({ count: Math.floor(n / 16) })),
  );

  const vp = glv('MAX_VIEWPORT_DIMS');
  const vpPath = glPath('MAX_VIEWPORT_DIMS');
  if (Array.isArray(vp) && vpPath) {
    probes.push({
      id: 'webgl2.viewport-clamped',
      layer: 'A',
      patch: '0005',
      api: 'webgl2',
      call: 'viewport(0, 0, width, height); getParameter(VIEWPORT) elements [2], [3]',
      params: { width: (vp[0] as number) + 1024, height: (vp[1] as number) + 1024 },
      expect: { kind: 'value-at-most', value: vp },
      derivedFrom: [vpPath],
    });
  }
  const sc = v('webgl2.renderbufferSampleCounts');
  if (isPlainObject(sc)) {
    for (const f of Object.keys(sc).sort()) {
      const list = sc[f];
      const max = Math.max(0, ...(Array.isArray(list) ? (list as number[]) : []));
      probes.push({
        id: `webgl2.renderbuffer-samples-over-max:${f}`,
        layer: 'A',
        patch: '0005',
        api: 'webgl2',
        call: `renderbufferStorageMultisample(RENDERBUFFER, samples, ${f}, 1, 1)`,
        params: { format: f, samples: max + 1 },
        expect: err('INVALID_OPERATION'),
        ...(max > 0 ? { control: { params: { format: f, samples: max }, expect: err('NO_ERROR') } } : {}),
        derivedFrom: ['webgl2.renderbufferSampleCounts'],
      });
    }
  }
  for (const [t, api] of [
    ['webgl1', 'webgl'],
    ['webgl2', 'webgl2'],
  ] as const) {
    const list = v(`${t}.extensions`);
    if (!Array.isArray(list)) continue;
    const base = baseline?.browserCapture?.layers?.A?.[t]?.extensions;
    const hide = Array.isArray(base) ? (base as string[]).filter((x) => !list.includes(x)).sort() : null;
    probes.push({
      id: `${t}.extensions-hidden`,
      layer: 'A',
      patch: '0002',
      api,
      call: 'for each name: getExtension(name) === null and getSupportedExtensions() does not list it',
      params: hide
        ? { names: hide, source: 'baseline capture minus the profile list' }
        : {
            names: 'kit table of WebGL extension names Blink knows, minus the profile list',
            profileCount: list.length,
          },
      expect: { kind: 'none-exposed' },
      derivedFrom: [`${t}.extensions`],
    });
  }
  const lim = [...fields.keys()].filter((p) => /^webgpu\.limits\./.test(p)).sort();
  for (const p of lim) {
    const n = v(p);
    const name = p.slice('webgpu.limits.'.length);
    if (typeof n !== 'number') continue;
    const align = name.startsWith('min');
    if (align && n < 2) continue;
    probes.push({
      id: `webgpu.request-device-over-limit:${name}`,
      layer: 'A',
      patch: '0006+0007',
      api: 'webgpu',
      call: `adapter.requestDevice({ requiredLimits: { ${name}: value } })`,
      params: { limit: name, value: align ? n / 2 : n + 1 },
      expect: { kind: 'reject', value: 'OperationError' },
      control: { params: { limit: name, value: n }, expect: { kind: 'resolve' } },
      derivedFrom: [p],
    });
  }
  const feats = v('webgpu.features');
  if (Array.isArray(feats)) {
    const base = baseline?.browserCapture?.layers?.A?.webgpu?.default?.features;
    const hide = Array.isArray(base) ? (base as string[]).filter((x) => !feats.includes(x)).sort() : null;
    probes.push({
      id: 'webgpu.features-hidden',
      layer: 'A',
      patch: '0006+0007',
      api: 'webgpu',
      call: 'for each name: adapter.features.has(name) === false and requestDevice({ requiredFeatures: [name] }) rejects',
      params: hide
        ? { names: hide, source: 'baseline capture minus the profile list' }
        : { names: 'every GPUFeatureName the browser knows, minus the profile list', profileCount: feats.length },
      expect: { kind: 'none-exposed', reject: 'TypeError' },
      derivedFrom: ['webgpu.features'],
    });
  }
  const gpuProbe = (
    id: string,
    p: string,
    call: string,
    params: (n: number) => Record<string, unknown>,
    expect: ProbeOutcome,
    control?: (n: number) => Record<string, unknown>,
  ) => {
    const n = v(p);
    if (typeof n !== 'number') return;
    probes.push({
      id,
      layer: 'A',
      patch: '0006+0007',
      api: 'webgpu',
      call,
      params: params(n),
      expect,
      ...(control ? { control: { params: control(n), expect: { kind: 'no-error' } } } : {}),
      derivedFrom: [p],
    });
  };
  const verr: ProbeOutcome = { kind: 'validation-error' };
  gpuProbe(
    'webgpu.texture-2d-over-max',
    'webgpu.limits.maxTextureDimension2D',
    'device with requiredLimits.maxTextureDimension2D = profile value; createTexture({ size: [width, 1], format: "rgba8unorm", usage: TEXTURE_BINDING }) inside a validation error scope',
    (n) => ({ width: n + 1 }),
    verr,
    (n) => ({ width: n }),
  );
  gpuProbe(
    'webgpu.texture-3d-over-max',
    'webgpu.limits.maxTextureDimension3D',
    'device with requiredLimits.maxTextureDimension3D = profile value; createTexture({ size: [width, 1, 1], dimension: "3d", format: "rgba8unorm", usage: TEXTURE_BINDING }) inside a validation error scope',
    (n) => ({ width: n + 1 }),
    verr,
    (n) => ({ width: n }),
  );
  gpuProbe(
    'webgpu.buffer-over-max',
    'webgpu.limits.maxBufferSize',
    'device with requiredLimits.maxBufferSize = profile value; createBuffer({ size, usage: COPY_DST }) inside a validation error scope (nothing is allocated)',
    (n) => ({ size: n + 4 }),
    verr,
  );
  gpuProbe(
    'webgpu.bind-groups-over-max',
    'webgpu.limits.maxBindGroups',
    'createPipelineLayout({ bindGroupLayouts: count empty layouts }) inside a validation error scope',
    (n) => ({ count: n + 1 }),
    verr,
    (n) => ({ count: n }),
  );
  const maxInv = v('webgpu.limits.maxComputeInvocationsPerWorkgroup');
  gpuProbe(
    'webgpu.workgroup-size-x-over-max',
    'webgpu.limits.maxComputeWorkgroupSizeX',
    'createComputePipeline with @workgroup_size(x, 1, 1) inside a validation error scope',
    (n) => ({ x: n + 1 }),
    verr,
    (n) => ({ x: Math.min(n, typeof maxInv === 'number' ? maxInv : n) }),
  );
  gpuProbe(
    'webgpu.workgroup-invocations-over-max',
    'webgpu.limits.maxComputeInvocationsPerWorkgroup',
    'createComputePipeline with a @workgroup_size whose product is invocations (each dimension within its own limit) inside a validation error scope',
    (n) => ({ invocations: n + 1 }),
    verr,
    (n) => ({ invocations: n }),
  );

  const hw = v('media.hwDecode');
  const media = (id: string, call: string, expect: ProbeOutcome) =>
    probes.push({
      id,
      layer: 'E',
      patch: '0008',
      api: 'webcodecs',
      call,
      params: Array.isArray(hw) ? { hwDecode: hw } : {},
      expect,
      derivedFrom: ['media.hwDecode'],
      ...(Array.isArray(hw)
        ? {}
        : { applicable: false as const, reason: 'profile has no media.hwDecode (proposed dataset field, PLAN §2.3)' }),
    });
  media(
    'media.hwdecode-removed-codec',
    'for each codec the host decodes in hardware but media.hwDecode lacks: VideoDecoder.isConfigSupported({ hardwareAcceleration: "prefer-hardware" }) is false, "prefer-software" is true, and a short synthetic clip still decodes',
    { kind: 'hardware-refused-software-works' },
  );
  media(
    'media.hwdecode-over-max-size',
    'for each media.hwDecode entry: isConfigSupported with codedWidth = maxWidth + 16 (and codedHeight = maxHeight + 16) and prefer-hardware is false',
    { kind: 'hardware-refused' },
  );
  return probes.sort((a, b) => byString(a.id, b.id));
}

/** Whether an observed probe outcome satisfies the expectation (COMPARE.md "Matching"). */
export function outcomeOk(expect: ProbeOutcome, got: ProbeOutcome | undefined): boolean {
  if (!got) return false;
  if (expect.kind === 'value-at-most') {
    const lim = Array.isArray(expect.value) ? (expect.value as number[]) : [];
    return (
      got.kind === 'value' &&
      Array.isArray(got.value) &&
      (got.value as number[]).every((x, i) => x <= (lim[i] as number))
    );
  }
  if (expect.kind === 'none-exposed')
    return got.kind === 'exposed' && Array.isArray(got.value) && got.value.length === 0;
  if (expect.kind === 'reject' && expect.value) return got.kind === 'reject' && got.value === expect.value;
  return got.kind === expect.kind && (expect.value === undefined || same(expect.value, got.value));
}

export function evaluateEnforcement(c: CaptureDoc, plan: readonly EnforcementProbe[]): CaptureEnforcement {
  const E = c.browserCapture?.layers?.enforcement;
  if (!E || !Array.isArray(E.probes)) return { captured: false, planned: plan.length };
  const byId = new Map(E.probes.map((p) => [p.id, p]));
  const results: ProbeResult[] = plan.map((p) => {
    if (p.applicable === false) return { id: p.id, status: 'not-applicable' };
    const r = byId.get(p.id);
    if (!r) return { id: p.id, status: 'not-captured' };
    const ok = outcomeOk(p.expect, r.outcome) && (!p.control || outcomeOk(p.control.expect, r.control));
    return {
      id: p.id,
      status: ok ? 'pass' : 'fail',
      observed: sortKeys({ outcome: r.outcome, ...(r.control ? { control: r.control } : {}) }) as Record<
        string,
        unknown
      >,
    };
  });
  const n = (s: ProbeResult['status']) => results.filter((r) => r.status === s).length;
  return {
    captured: true,
    planned: plan.length,
    pass: n('pass'),
    fail: n('fail'),
    notCaptured: n('not-captured'),
    notApplicable: n('not-applicable'),
    results,
  };
}
