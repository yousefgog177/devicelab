// graphics: gpu.* rules (plans/03 §1.5 and §6).

import type { AngleData, WebgpuLimitTiers } from '../data.js';
import { defineRule, type RuleContext } from '../engine.js';
import type { GpuBackend, GpuFormFactor, GpuPartData, RulesProfile, WebglParameters } from '../types.js';
import { asRecord, chromiumMajor, fmtHex8, isChromiumFamily, jsonEqual, show, sortedKeys } from '../util.js';

function gpuPart(p: RulesProfile, ctx: RuleContext): GpuPartData | undefined {
  const ref = p.gpu?.ref;
  return ref?.startsWith('gpu/') ? ctx.part(ref as `gpu/${string}`)?.data : undefined;
}

/** Backends that have a Chromium ANGLE string format record for the OS (research/hardware/angle-strings.json). */
function chromiumBackendsFor(angle: AngleData, os: string): string[] {
  return angle.formats
    .filter((f) => f.family === 'chromium' && f.backend !== undefined && f.os.includes(os))
    .map((f) => f.backend as string);
}

export const backendForOs = defineRule({
  id: 'gpu.backend-for-os',
  category: 'graphics',
  severity: 'error',
  title: 'The ANGLE backend exists on that OS for that browser',
  cites: ['research/hardware/angle-strings.json', 'research/rendering.md'],
  appliesTo: (p, ctx) =>
    isChromiumFamily(p) && p.gpu?.backend !== undefined && chromiumBackendsFor(ctx.data.angle, p.os.name).length > 0,
  check(p, report, ctx) {
    const backend = p.gpu?.backend as GpuBackend;
    const allowed = chromiumBackendsFor(ctx.data.angle, p.os.name);
    if (!allowed.includes(backend)) {
      report.fail(
        'gpu.backend',
        `ANGLE in ${p.browser.name} has no ${backend} backend on ${p.os.name}; backends on ${p.os.name}: ${allowed.join(', ')}`,
        { fix: { 'gpu.backend': allowed[0] } },
      );
    }
  },
});

type WebglContextKey = 'webgl' | 'webgl2';

export const webglLimitsMatch = defineRule({
  id: 'gpu.webgl-limits-match',
  category: 'graphics',
  severity: 'error',
  title: 'WebGL limits and extensions match the GPU part for that backend',
  cites: [
    'https://registry.khronos.org/webgl/specs/latest/1.0/#GETPARAMETER',
    'https://registry.khronos.org/webgl/specs/latest/1.0/#EXTENSION_QUERIES',
    'parts/gpu/*#webgl',
    'research/gpu-dataset/parts/gpu/',
  ],
  appliesTo: (p, ctx) =>
    p.gpu !== undefined && (p.gpu.webgl !== undefined || p.gpu.webgl2 !== undefined) && gpuPart(p, ctx) !== undefined,
  check(p, report, ctx) {
    const gpu = p.gpu;
    const part = gpuPart(p, ctx);
    if (!gpu || !part) return;
    const ref = gpu.ref;

    // The selected backend must be one the part has WebGL data for, or the exposed values are not backed.
    const partBackends = [...new Set([...Object.keys(part.webgl ?? {}), ...Object.keys(part.webgl2 ?? {})])].sort();
    if (gpu.backend !== undefined && partBackends.length > 0 && !partBackends.includes(gpu.backend)) {
      report.fail(
        'gpu.backend',
        `${ref} has WebGL data for ${partBackends.join(', ')} only, so WebGL values on ${gpu.backend} are not backed`,
      );
    }

    for (const key of ['webgl', 'webgl2'] as const satisfies readonly WebglContextKey[]) {
      const profileSide = gpu[key] ?? {};
      for (const backend of sortedKeys(profileSide) as GpuBackend[]) {
        const values = profileSide[backend] as WebglParameters;
        const expected = part[key]?.[backend];
        const base = `gpu.${key}.${backend}`;
        if (expected === undefined) {
          report.fail(base, `${ref} has no ${key} data for ${backend}`);
          continue;
        }
        for (const name of sortedKeys(values)) {
          const path = `${base}.${name}`;
          if (!Object.hasOwn(expected, name)) {
            report.fail(path, `${name} is not in ${ref}'s ${key} data for ${backend}`);
          } else if (name === 'extensions') {
            const have = new Set(values.extensions ?? []);
            const want = new Set(expected.extensions ?? []);
            const extra = [...have].filter((x) => !want.has(x)).sort();
            const missing = [...want].filter((x) => !have.has(x)).sort();
            if (extra.length > 0 || missing.length > 0) {
              const parts = [];
              if (extra.length > 0) parts.push(`not on the GPU: ${extra.join(', ')}`);
              if (missing.length > 0) parts.push(`missing: ${missing.join(', ')}`);
              report.fail(path, `${key} extensions on ${backend} differ from ${ref} (${parts.join('; ')})`, {
                fix: { [path]: expected.extensions },
              });
            }
          } else if (!jsonEqual(values[name], expected[name])) {
            report.fail(path, `${name} is ${show(values[name])} but ${ref} has ${show(expected[name])} on ${backend}`, {
              fix: { [path]: expected[name] },
            });
          }
        }
      }
    }
  },
});

/** Tiers whose value for this limit equals `value`; symbolic tier values count as possible matches. */
function candidateTiers(limit: WebgpuLimitTiers, value: number): string[] {
  const numeric = Object.entries(limit.values)
    .filter(([, v]) => typeof v === 'number' && v === value)
    .map(([t]) => t);
  if (numeric.length > 0) return numeric;
  return Object.entries(limit.values)
    .filter(([, v]) => typeof v !== 'number')
    .map(([t]) => t);
}

function describeTiers(limit: WebgpuLimitTiers): string {
  return Object.entries(limit.values)
    .map(([t, v]) => `${t}=${typeof v === 'number' ? v : v.symbolic}`)
    .join(', ');
}

export const webgpuTier = defineRule({
  id: 'gpu.webgpu-tier',
  category: 'graphics',
  severity: 'error',
  title: "WebGPU limits match the GPU and the browser version's tiers",
  cites: [
    'https://gpuweb.github.io/gpuweb/#limits',
    'research/hardware/webgpu-tiers.json',
    'parts/gpu/*#webgpu.chromium.limits',
  ],
  appliesTo: (p, ctx) =>
    isChromiumFamily(p) &&
    p.gpu?.webgpu?.chromium?.limits !== undefined &&
    chromiumMajor(p) === ctx.data.webgpuTiers.chromiumMajor,
  check(p, report, ctx) {
    const limits = p.gpu?.webgpu?.chromium?.limits ?? {};
    const tiers = ctx.data.webgpuTiers;
    const base = 'gpu.webgpu.chromium.limits';
    const byName = new Map(tiers.groups.flatMap((g) => g.limits.map((l) => [l.name, l] as const)));

    for (const name of sortedKeys(limits)) {
      const value = limits[name] as number;
      const limit = byName.get(name);
      if (!limit) {
        report.fail(`${base}.${name}`, `${name} is not a limit Dawn tiers in Chromium ${tiers.chromiumVersion}`);
        continue;
      }
      // NormalizeLimits clamps maxStorageBufferBindingSize to maxBufferSize after tiering (tieringRule).
      const normalised = name === 'maxStorageBufferBindingSize' && value === limits.maxBufferSize;
      if (candidateTiers(limit, value).length === 0 && !normalised) {
        report.fail(
          `${base}.${name}`,
          `${name} = ${value} is not a tier value in Chromium ${tiers.chromiumVersion} (${describeTiers(limit)})`,
        );
      }
    }

    // Dawn clamps every limit of a group to one tier, so the group's values must share a tier.
    for (const group of tiers.groups) {
      const present = group.limits.filter((l) => typeof limits[l.name] === 'number');
      if (present.length < 2) continue;
      const sets = present.map((l) => new Set(candidateTiers(l, limits[l.name] as number)));
      if (sets.some((s) => s.size === 0)) continue; // already reported above
      const common = group.tiers.filter((t) => sets.every((s) => s.has(t)));
      if (common.length === 0) {
        const detail = present
          .map((l, i) => `${l.name}=${limits[l.name]} (${[...(sets[i] ?? [])].join('/')})`)
          .join(', ');
        report.fail(
          present.map((l) => `${base}.${l.name}`),
          `limits of ${group.group} fall in different tiers, but Dawn clamps a group to one tier: ${detail}`,
        );
      }
    }

    const storage = limits.maxStorageBufferBindingSize;
    const buffer = limits.maxBufferSize;
    if (storage !== undefined && buffer !== undefined && storage > buffer) {
      report.fail(
        [`${base}.maxStorageBufferBindingSize`, `${base}.maxBufferSize`],
        `maxStorageBufferBindingSize ${storage} exceeds maxBufferSize ${buffer}; NormalizeLimits keeps it at or below`,
      );
    }

    const expected = gpuPart(p, ctx)?.webgpu?.chromium?.limits;
    if (expected) {
      for (const name of sortedKeys(limits)) {
        if (Object.hasOwn(expected, name) && expected[name] !== limits[name]) {
          report.fail(`${base}.${name}`, `${name} is ${limits[name]} but ${p.gpu?.ref} has ${expected[name]}`, {
            fix: { [`${base}.${name}`]: expected[name] },
          });
        }
      }
    }
  },
});

interface CompiledTemplate {
  readonly regex: RegExp;
  /** Placeholder name per capture group (`g0`, `g1`, …). */
  readonly names: readonly string[];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Turns an angle-strings.json template into an anchored regular expression. `{name}` placeholders match a
 * comma-free element (Chromium's ANGLE frontend removes commas from each element); `{deviceId:0x%08X}` matches
 * gl::FmtHex output; a repeated placeholder must repeat the same text; `{"X " if Y}` may be empty.
 */
export function compileTemplate(template: string): CompiledTemplate {
  const names: string[] = [];
  const firstGroup = new Map<string, number>();
  let source = '^';
  let last = 0;
  for (const m of template.matchAll(/\{([^{}]*)\}/g)) {
    source += escapeRegExp(template.slice(last, m.index));
    last = (m.index ?? 0) + m[0].length;
    const content = m[1] ?? '';
    const [rawName = '', format] = content.split(':');
    const name = rawName.trim();
    const seen = firstGroup.get(name);
    if (seen !== undefined) {
      source += `\\k<g${seen}>`;
      continue;
    }
    const index = names.length;
    names.push(name);
    firstGroup.set(name, index);
    const pattern =
      format === '0x%08X' ? '0x[0-9A-F]{8}' : name === 'sm' ? '\\d_\\d' : / if /.test(name) ? '[^,]*?' : '[^,]+?';
    source += `(?<g${index}>${pattern})`;
  }
  source += `${escapeRegExp(template.slice(last))}$`;
  return { regex: new RegExp(source), names };
}

function matchTemplate(template: string, value: string): Map<string, string> | undefined {
  const { regex, names } = compileTemplate(template);
  const m = regex.exec(value);
  if (!m) return;
  return new Map(names.map((n, i) => [n, m.groups?.[`g${i}`] ?? '']));
}

export const rendererFormat = defineRule({
  id: 'gpu.renderer-format',
  category: 'graphics',
  severity: 'error',
  title: "The renderer string follows that browser's and backend's format",
  cites: [
    'https://registry.khronos.org/webgl/extensions/WEBGL_debug_renderer_info/',
    'research/hardware/angle-strings.json',
  ],
  appliesTo: (p) => isChromiumFamily(p) && p.gpu?.identity?.webgl?.chromium !== undefined,
  check(p, report, ctx) {
    const angle = ctx.data.angle;
    const identities = p.gpu?.identity?.webgl?.chromium ?? {};
    const pci = p.gpu?.pci;
    const vendorShort = pci ? angle.pciVendorShort[pci.vendor.toLowerCase()] : undefined;
    const deviceId = pci ? fmtHex8(pci.device) : undefined;
    const vendorFormat = angle.formats.find((f) => f.id === 'chromium-unmasked-vendor');

    for (const backend of sortedKeys(identities) as GpuBackend[]) {
      const id = identities[backend] ?? {};
      const base = `gpu.identity.webgl.chromium.${backend}`;
      const format = angle.formats.find((f) => f.family === 'chromium' && f.backend === backend);

      if (id.unmaskedRenderer !== undefined) {
        if (!format) {
          report.fail(`${base}.unmaskedRenderer`, `Chromium's ANGLE has no renderer string format for ${backend}`);
        } else {
          const bound = matchTemplate(format.template, id.unmaskedRenderer);
          if (!bound) {
            report.fail(
              `${base}.unmaskedRenderer`,
              `${show(id.unmaskedRenderer)} does not follow the ${format.id} format ${show(format.template)}`,
            );
          } else {
            const gotVendor = bound.get('vendorShort');
            if (vendorShort !== undefined && gotVendor !== undefined && gotVendor !== vendorShort) {
              report.fail(
                [`${base}.unmaskedRenderer`, 'gpu.pci.vendor'],
                `renderer vendor "${gotVendor}" is not ANGLE's name "${vendorShort}" for PCI vendor ${pci?.vendor}`,
              );
            }
            const gotDevice = bound.get('deviceId') ?? bound.get('deviceID');
            if (deviceId !== undefined && gotDevice !== undefined && gotDevice !== deviceId) {
              report.fail(
                [`${base}.unmaskedRenderer`, 'gpu.pci.device'],
                `renderer device id ${gotDevice} is not the part's PCI device ${pci?.device} (${deviceId})`,
              );
            }
          }
        }
      }

      if (id.unmaskedVendor !== undefined && vendorFormat) {
        const bound = matchTemplate(vendorFormat.template, id.unmaskedVendor);
        const expectVendor = angle.backendVendorFromPci.includes(backend) ? vendorShort : undefined;
        if (!bound) {
          report.fail(
            `${base}.unmaskedVendor`,
            `${show(id.unmaskedVendor)} does not follow the ${vendorFormat.id} format ${show(vendorFormat.template)}`,
          );
        } else if (expectVendor !== undefined && bound.get('backendVendor') !== expectVendor) {
          report.fail(
            [`${base}.unmaskedVendor`, 'gpu.pci.vendor'],
            `on ${backend} the unmasked vendor names ANGLE's vendor for PCI ${pci?.vendor}: expected "Google Inc. (${expectVendor})"`,
          );
        }
      }

      const masked = angle.chromiumMasked;
      if (id.renderer !== undefined && id.renderer !== masked.renderer) {
        report.fail(`${base}.renderer`, `RENDERER without the debug extension is "${masked.renderer}" in Chromium`, {
          fix: { [`${base}.renderer`]: masked.renderer },
        });
      }
      if (id.vendor !== undefined && id.vendor !== masked.vendor) {
        report.fail(`${base}.vendor`, `VENDOR without the debug extension is "${masked.vendor}" in Chromium`, {
          fix: { [`${base}.vendor`]: masked.vendor },
        });
      }
    }
  },
});

export const hwDecodeMatches = defineRule({
  id: 'gpu.hw-decode-matches',
  category: 'graphics',
  severity: 'warning',
  title: 'Hardware-decode codecs match the GPU',
  cites: [
    'https://w3c.github.io/webcodecs/#dom-videodecoder-isconfigsupported',
    'https://w3c.github.io/media-capabilities/#dom-mediacapabilities-decodinginfo',
    'parts/gpu/*#video',
  ],
  appliesTo: (p, ctx) =>
    (p.gpu?.video?.videoDecoderConfig !== undefined || p.gpu?.video?.decodingInfo !== undefined) &&
    gpuPart(p, ctx)?.video !== undefined,
  check(p, report, ctx) {
    const video = p.gpu?.video ?? {};
    const expected = gpuPart(p, ctx)?.video ?? {};
    for (const key of ['videoDecoderConfig', 'decodingInfo'] as const) {
      const have = asRecord(video[key]) ?? {};
      const want = asRecord(expected[key]);
      if (want === undefined) continue;
      for (const name of sortedKeys(have)) {
        const path = `gpu.video.${key}.${name}`;
        if (!Object.hasOwn(want, name)) {
          report.fail(path, `${p.gpu?.ref} has no ${key} answer for ${name}`);
        } else if (!jsonEqual(have[name], want[name])) {
          report.fail(path, `${key} ${name} is ${show(have[name])} but ${p.gpu?.ref} answers ${show(want[name])}`, {
            fix: { [path]: want[name] },
          });
        }
      }
    }
  },
});

const INTEGRATED: ReadonlySet<GpuFormFactor> = new Set(['integrated', 'soc']);

/** `gpu.formFactor` of the profile; dataset parts do not carry the record's `subject.formFactor` yet. */
function formFactor(p: RulesProfile): GpuFormFactor | undefined {
  return p.gpu?.formFactor;
}

export const dualGpuRequired = defineRule({
  id: 'gpu.dual-gpu-required',
  category: 'graphics',
  severity: 'error',
  title: '`powerPreference: high-performance` comes with a discrete GPU part or a dual-GPU device',
  cites: [
    'https://gpuweb.github.io/gpuweb/#dom-gpurequestadapteroptions-powerpreference',
    'research/schemas/gpu-dataset-record.schema.json',
  ],
  // Without a form factor on the part (or a secondary GPU) the rule cannot decide, so it does not apply.
  appliesTo: (p) =>
    p.gpu?.powerPreference === 'high-performance' && (p.gpu.secondary !== undefined || formFactor(p) !== undefined),
  check(p, report) {
    const ff = formFactor(p);
    if (p.gpu?.secondary === undefined && ff !== undefined && INTEGRATED.has(ff)) {
      report.fail(
        ['gpu.powerPreference', 'gpu.ref'],
        `powerPreference is high-performance but ${p.gpu?.ref} is ${ff} and there is no secondary GPU`,
        { fix: { 'gpu.powerPreference': 'default' } },
      );
    }
  },
});

export const gpuRules = [backendForOs, webglLimitsMatch, webgpuTier, rendererFormat, hwDecodeMatches, dualGpuRequired];
