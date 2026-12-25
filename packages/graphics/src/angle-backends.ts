/**
 * ANGLE Vulkan and GL feature conditions keyed on the GPU (vendor, device, driver, OS): an evaluator over the
 * statements scripts/angle-backends.mjs extracts from vk_renderer.cpp Renderer::initFeatures and
 * renderergl_utils.cpp InitializeFeatures at the bundled ANGLE revision (src/generated/angle-backends.ts).
 *
 * Each condition is evaluated in three-valued logic: identity inputs (vendor id, device id, Vulkan driver version and
 * driver id, OS) are known; everything the profile does not carry (Vulkan device properties and extensions, GL
 * strings and extensions, device-id constants that are not bundled, other features that depend on them) is unknown.
 * A condition that the known inputs decide is `enabled` / `disabled` (e.g. `isNvidia && x` is disabled on AMD
 * whatever `x` is); otherwise it is `conditional` and names the missing inputs. Nothing is guessed. Only conditions
 * that reference an identity input (directly or through a local bool) are reported; the rest follow the host.
 */
import type { AngleBackendSource } from './data-types.js';
import { ANGLE_DATA } from './generated/angle.js';
import { ANGLE_BACKENDS } from './generated/angle-backends.js';
import { requireId } from './util.js';

export type AngleOs = 'windows' | 'linux' | 'android' | 'chromeos' | 'macos' | 'ios' | 'fuchsia';

export interface AngleBackendSubject {
  vendorId: number | string;
  deviceId: number | string;
  os?: AngleOs | string;
  /**
   * Driver version in ANGLE's parsed form (`major.minor.subMinor`), as ANGLE compares it: NVIDIA `552.44.0`, Intel
   * Windows `101.6000`, Mesa `24.1.0`, Qualcomm `512.762.12`, ARM `44.1.0`. Not a Windows DXGI version.
   */
  driverVersion?: string;
  /** VkDriverId without the prefix (`NVIDIA_PROPRIETARY`, `MESA_RADV`, `MESA_TURNIP`, `MESA_PANVK`, ...). */
  driverId?: string;
}

export type AngleFeatureStatus = 'enabled' | 'disabled' | 'conditional';

export interface AngleBackendFeatureState {
  name: string;
  status: AngleFeatureStatus;
  /** Condition as written in ANGLE (enclosing if guards prefixed with `if (...)`). */
  condition: string;
  /** `vk_renderer.cpp:6041` style reference into the ANGLE revision. */
  source: string;
  /** Inputs the condition needs that the subject does not carry (empty unless `conditional`). */
  missing: string[];
}

// ---------------------------------------------------------------------------------------------------------------
// Three-valued values.
type Val =
  | { k: 'b'; v: boolean }
  | { k: 'n'; v: number }
  | { k: 't'; v: [number, number, number] }
  | { k: 'u'; missing: string[] };
const B = (v: boolean): Val => ({ k: 'b', v });
const isConstant = (m: string) => /^[A-Z][A-Z0-9_]+$/.test(m) || /^angle::\w+::\w+$/.test(m);
const U = (...missing: string[]): Val => {
  const all = [...new Set(missing)];
  const real = all.filter((m) => !isConstant(m));
  return { k: 'u', missing: real.length ? real : all };
};
const miss = (...vs: Val[]): string[] => vs.flatMap((x) => (x.k === 'u' ? x.missing : []));
const truth = (x: Val): boolean | undefined =>
  x.k === 'b' ? x.v : x.k === 'n' ? x.v !== 0 : x.k === 't' ? true : undefined;

const VENDOR = {
  AMD: 0x1002,
  Apple: 0x106b,
  ARM: 0x13b5,
  Broadcom: 0x14e4,
  Google: 0x1ae0,
  ImgTec: 0x1010,
  Intel: 0x8086,
  NVIDIA: 0x10de,
  Qualcomm: 0x5143,
  QualcommDXGI: 0x4d4f4351,
  Samsung: 0x144d,
  VMWare: 0x15ad,
};
const HARDWARE = new Set(
  Object.entries(VENDOR)
    .filter(([k]) => k !== 'Google' && k !== 'VMWare')
    .map(([, v]) => v),
);

function vendorFlags(v: number) {
  return {
    isAMD: v === VENDOR.AMD,
    isApple: v === VENDOR.Apple,
    isARM: v === VENDOR.ARM,
    isIntel: v === VENDOR.Intel,
    isNvidia: v === VENDOR.NVIDIA,
    isPowerVR: v === VENDOR.ImgTec,
    isQualcomm: v === VENDOR.Qualcomm || v === VENDOR.QualcommDXGI,
    isBroadcom: v === VENDOR.Broadcom,
    isSamsung: v === VENDOR.Samsung,
    isVMWare: v === VENDOR.VMWare,
  };
}
const VENDOR_CALL: Record<string, string> = {
  IsAMD: 'isAMD',
  IsAppleGPU: 'isApple',
  IsARM: 'isARM',
  IsIntel: 'isIntel',
  IsNvidia: 'isNvidia',
  IsPowerVR: 'isPowerVR',
  IsQualcomm: 'isQualcomm',
  IsBroadcom: 'isBroadcom',
  IsSamsung: 'isSamsung',
  IsVMWare: 'isVMWare',
};
const OS_CALL: Record<string, (os: string) => boolean> = {
  IsWindows: (o) => o === 'windows',
  IsLinux: (o) => o === 'linux', // android / chromeos: see LINUX_AMBIGUOUS
  IsAndroid: (o) => o === 'android',
  IsChromeOS: (o) => o === 'chromeos',
  IsApple: (o) => o === 'macos' || o === 'ios',
  IsMac: (o) => o === 'macos',
  IsIOS: (o) => o === 'ios',
  IsFuchsia: (o) => o === 'fuchsia',
};

/** Whether ANGLE_PLATFORM_LINUX (IsLinux()) is defined on these is not in the bundled sources: reported unknown. */
const LINUX_AMBIGUOUS = new Set(['android', 'chromeos']);
const PP_PLATFORM: Record<string, string> = {
  ANGLE_PLATFORM_WINDOWS: 'IsWindows()',
  ANGLE_PLATFORM_LINUX: 'IsLinux()',
  ANGLE_PLATFORM_ANDROID: 'IsAndroid()',
  ANGLE_PLATFORM_CHROMEOS: 'IsChromeOS()',
  ANGLE_PLATFORM_APPLE: 'IsApple()',
  ANGLE_PLATFORM_FUCHSIA: 'IsFuchsia()',
};
/** A `#if` guard as an expression: platform macros become the Is*() calls, other macros stay unknown atoms. */
const ppExpr = (g: string): string =>
  g.slice(1).replace(/defined\s*\(\s*(\w+)\s*\)/g, (_, m: string) => PP_PLATFORM[m] ?? `build_macro_${m}`);

function parseTriple(s: string | undefined): [number, number, number] | undefined {
  if (!s) return undefined;
  const p = s.split('.').map((x) => Number.parseInt(x, 10));
  if (!p.length || p.some((x) => Number.isNaN(x))) return undefined;
  return [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0];
}

// ---------------------------------------------------------------------------------------------------------------
// A small parser for the C++ condition subset ANGLE uses; anything it does not resolve is an unknown atom.
interface Env {
  resolve(chain: string, args: Val[] | undefined, raw: string): Val;
}

const TOKEN =
  /\s*(0x[0-9a-fA-F]+u?|\d+(?:\.\d+)?[uUfF]?|[A-Za-z_]\w*|\|\||&&|==|!=|<=|>=|->|::|[!<>()?:,.+\-*/&|[\]])/y;

function tokenize(s: string): string[] {
  const out: string[] = [];
  TOKEN.lastIndex = 0;
  let m: RegExpExecArray | null = TOKEN.exec(s);
  while (m) {
    out.push(m[1] as string);
    if (TOKEN.lastIndex >= s.length) break;
    m = TOKEN.exec(s);
  }
  if (out.join('').length !== s.replace(/\s+/g, '').length) throw new Error(`untokenizable: ${s}`);
  return out;
}

function evaluate(expr: string, env: Env): Val {
  let t: string[];
  try {
    t = tokenize(expr);
  } catch {
    return U(`unparsed condition \`${expr.slice(0, 80)}\``);
  }
  let i = 0;
  const peek = () => t[i];
  const eat = (x: string) => {
    if (t[i] !== x) throw new Error(`expected ${x} at ${i} in ${expr}`);
    i++;
  };
  const ternary = (): Val => {
    const c = or();
    if (peek() !== '?') return c;
    i++;
    const a = ternary();
    eat(':');
    const b = ternary();
    const tc = truth(c);
    if (tc === true) return a;
    if (tc === false) return b;
    if (JSON.stringify(a) === JSON.stringify(b) && a.k !== 'u') return a;
    return U(...miss(c, a, b));
  };
  const or = (): Val => {
    let l = and();
    while (peek() === '||') {
      i++;
      const r = and();
      const a = truth(l);
      const b = truth(r);
      l = a === true || b === true ? B(true) : a === false && b === false ? B(false) : U(...miss(l, r));
    }
    return l;
  };
  const and = (): Val => {
    let l = bitor();
    while (peek() === '&&') {
      i++;
      const r = bitor();
      const a = truth(l);
      const b = truth(r);
      l = a === false || b === false ? B(false) : a === true && b === true ? B(true) : U(...miss(l, r));
    }
    return l;
  };
  const arith = (op: string, l: Val, r: Val): Val => {
    if (l.k !== 'n' || r.k !== 'n') return l.k === 'u' || r.k === 'u' ? U(...miss(l, r)) : U(`operator ${op}`);
    const f: Record<string, (a: number, b: number) => number> = {
      '+': (a, b) => a + b,
      '-': (a, b) => a - b,
      '*': (a, b) => a * b,
      '/': (a, b) => Math.trunc(a / b),
      '&': (a, b) => a & b,
      '|': (a, b) => a | b,
    };
    return { k: 'n', v: (f[op] as (a: number, b: number) => number)(l.v, r.v) };
  };
  const bitor = (): Val => {
    let l = eq();
    while (peek() === '|' || peek() === '&') {
      const op = t[i++] as string;
      l = arith(op, l, eq());
    }
    return l;
  };
  const eq = (): Val => {
    let l = rel();
    while (peek() === '==' || peek() === '!=') {
      const op = t[i++];
      const r = rel();
      if (l.k === 'u' || r.k === 'u') l = U(...miss(l, r));
      else {
        const same =
          JSON.stringify(l.k === 'b' ? Number(l.v) : l.v) === JSON.stringify(r.k === 'b' ? Number(r.v) : r.v);
        l = B(op === '==' ? same : !same);
      }
    }
    return l;
  };
  const cmpVals = (l: Val, r: Val): number | undefined => {
    if (l.k === 'n' && r.k === 'n') return l.v - r.v;
    if (l.k === 't' && r.k === 't') return l.v[0] - r.v[0] || l.v[1] - r.v[1] || l.v[2] - r.v[2];
    return undefined;
  };
  const rel = (): Val => {
    let l = add();
    while (['<', '>', '<=', '>='].includes(peek() as string)) {
      const op = t[i++];
      const r = add();
      const c = cmpVals(l, r);
      if (c === undefined) l = l.k === 'u' || r.k === 'u' ? U(...miss(l, r)) : U(`comparison \`${expr.slice(0, 60)}\``);
      else l = B(op === '<' ? c < 0 : op === '>' ? c > 0 : op === '<=' ? c <= 0 : c >= 0);
    }
    return l;
  };
  const add = (): Val => {
    let l = unary();
    while (peek() === '+' || peek() === '-' || peek() === '*' || peek() === '/') {
      const op = t[i++] as string;
      l = arith(op, l, unary());
    }
    return l;
  };
  const unary = (): Val => {
    if (peek() === '!') {
      i++;
      const v = unary();
      const b = truth(v);
      return b === undefined ? v : B(!b);
    }
    if (peek() === '-') {
      i++;
      const v = unary();
      return v.k === 'n' ? { k: 'n', v: -v.v } : v;
    }
    return primary();
  };
  const primary = (): Val => {
    const tok = t[i];
    if (tok === undefined) throw new Error('unexpected end');
    if (tok === '(') {
      i++;
      const v = ternary();
      eat(')');
      return v;
    }
    if (/^0x/.test(tok)) {
      i++;
      return { k: 'n', v: Number.parseInt(tok, 16) };
    }
    if (/^\d/.test(tok)) {
      i++;
      return { k: 'n', v: Number.parseFloat(tok) };
    }
    if (!/^[A-Za-z_]/.test(tok)) throw new Error(`unexpected ${tok}`);
    // Postfix chain: a::b.c->d(args)[x]...
    let raw = t[i++] as string;
    let args: Val[] | undefined;
    let unknownTail = false;
    for (;;) {
      const p = peek();
      if (p === '::' || p === '.' || p === '->') {
        i++;
        raw += p + (t[i++] as string);
        if (args) unknownTail = true;
      } else if (p === '(') {
        if (raw === 'ExtensionFound' && /^[A-Z]/.test(t[i + 1] ?? '')) raw = `extension ${t[i + 1]}`;
        i++;
        const a: Val[] = [];
        while (peek() !== ')') {
          a.push(ternary());
          if (peek() === ',') i++;
        }
        eat(')');
        if (args) unknownTail = true;
        else args = a;
        if (!raw.startsWith('extension ')) raw += '()';
      } else if (p === '[') {
        i++;
        ternary();
        eat(']');
        raw += '[]';
        unknownTail = true;
      } else break;
    }
    if (raw.startsWith('extension ')) return U(raw);
    if (unknownTail && !/^(getFeatures\(\)|mFeatures|features->)/.test(raw)) return U(raw);
    return env.resolve(raw, args, raw);
  };
  try {
    const v = ternary();
    if (i !== t.length) return U(`unparsed condition \`${expr.slice(0, 80)}\``);
    return v;
  } catch {
    return U(`unparsed condition \`${expr.slice(0, 80)}\``);
  }
}

// ---------------------------------------------------------------------------------------------------------------
type Backend = 'vulkan' | 'gl';

const IDENTITY_ATOM =
  /\b(is(?:AMD|Apple|ARM|Intel|Nvidia|PowerVR|Qualcomm|Broadcom|Samsung|VMWare|Mali)\b|Is[A-Z]\w*\s*\(|driverVersion\b|deviceID\b|vendorID\b|vendor\b)/;

/** Feature / def names whose conditions reference an identity input (transitively through local bools). */
function identityKeyed(src: AngleBackendSource): Set<number> {
  const defs = new Set<string>();
  const keyed = new Set<number>();
  src.statements.forEach((s, idx) => {
    const text = [s.expr, ...(s.guards ?? [])].join(' ');
    const ids = text.match(/[A-Za-z_]\w*/g) ?? [];
    const hit = IDENTITY_ATOM.test(text) || ids.some((x) => defs.has(x));
    if (!hit) return;
    if (s.kind === 'def') defs.add(s.name);
    else keyed.add(idx);
  });
  return keyed;
}

function run(backend: Backend, s: AngleBackendSubject): AngleBackendFeatureState[] {
  const src = ANGLE_BACKENDS[backend];
  const vendor = requireId(s.vendorId, 'vendorId');
  const device = requireId(s.deviceId, 'deviceId');
  const os = s.os?.toLowerCase();
  const flags = vendorFlags(vendor);
  const vars = new Map<string, Val>(Object.entries(flags).map(([k, v]) => [k, B(v)]));
  const driverId = s.driverId?.toUpperCase().replace(/^VK_DRIVER_ID_/, '');
  const needDriverId = (desc: string) => (driverId ? undefined : U(`driverId (${desc})`));
  const hw = HARDWARE.has(vendor);
  // Predefined locals whose ANGLE initializers call helpers that read inputs other than ids.
  const pre: Record<string, Val> = {};
  if (backend === 'vulkan') {
    pre.isSwiftShader =
      vendor === VENDOR.Google && device === 0xc0de ? B(true) : hw ? B(false) : U('IsSwiftshader(vendorID, deviceID)');
    pre.isLavapipe = hw ? B(false) : U('IsLavapipe(vendorID, deviceID)');
    pre.isQualcommOpenSource = !flags.isQualcomm
      ? B(false)
      : (needDriverId('Turnip vs proprietary') ?? B(driverId === 'MESA_TURNIP'));
    pre.isMesaPanVK = !flags.isARM ? B(false) : (needDriverId('PanVK vs proprietary') ?? B(driverId === 'MESA_PANVK'));
    pre.isRADV = !flags.isAMD ? B(false) : (needDriverId('RADV vs AMD proprietary') ?? B(driverId === 'MESA_RADV'));
    pre.isMaliJobManagerBasedGPU = !flags.isARM ? B(false) : U('limits.maxDrawIndirectCount');
  } else {
    pre.isMali = B(flags.isARM);
    // The profile GPU is identified by its vendor / device ids, i.e. ANGLE's system-info query succeeded.
    pre.isGetSystemInfoSuccess = B(true);
  }
  const features = new Map<string, Val>();
  const tripleIn = parseTriple(s.driverVersion);
  let driverVersionVal: Val | undefined;
  const vkDriverVersion = (): Val => {
    // ANGLE parses the driver version only for these driver families; otherwise it stays 0.0.0.
    const parsed = evaluate(
      'isARMProprietary || isQualcommProprietary || isNvidia || (IsLinux() && (isIntel || isRADV)) || (IsWindows() && isIntel) || (isAMD && !isRADV) || isSamsung',
      env,
    );
    const p = truth(parsed);
    if (p === false) return { k: 't', v: [0, 0, 0] };
    if (p === undefined) return U(...miss(parsed));
    return tripleIn ? { k: 't', v: tripleIn } : U('driverVersion');
  };
  const env: Env = {
    resolve(chain, args) {
      if (chain === 'true') return B(true);
      if (chain === 'false') return B(false);
      if (chain === 'VK_TRUE') return { k: 'n', v: 1 };
      if (chain === 'VK_FALSE') return { k: 'n', v: 0 };
      if (vars.has(chain)) return vars.get(chain) as Val;
      if (chain === 'driverVersion' && backend === 'vulkan') {
        driverVersionVal ??= vkDriverVersion();
        return driverVersionVal;
      }
      if (chain === 'vendor' && backend === 'gl') return { k: 'n', v: vendor };
      if (chain === 'device' && backend === 'gl') return { k: 'n', v: device };
      if (chain === 'angle::VersionTriple()' && args?.length === 3) {
        if (args.every((a) => a.k === 'n'))
          return { k: 't', v: args.map((a) => (a as { v: number }).v) as [number, number, number] };
        return U(...miss(...args));
      }
      const fn = chain.replace(/^angle::/, '').replace(/\(\)$/, '');
      if (chain.endsWith('()') && OS_CALL[fn] && (args?.length ?? 0) === 0)
        return !os
          ? U('os')
          : fn === 'IsLinux' && LINUX_AMBIGUOUS.has(os)
            ? U(`IsLinux() on ${os}`)
            : B((OS_CALL[fn] as (o: string) => boolean)(os));
      if (chain.endsWith('()') && VENDOR_CALL[fn] && args?.length === 1) {
        const a = args[0] as Val;
        if (a.k === 'n') return B((vendorFlags(a.v) as Record<string, boolean>)[VENDOR_CALL[fn] as string] ?? false);
        return U(...miss(a));
      }
      const table = chain.match(/^(?:angle::)?Is(\w+)\(\)$/)?.[1];
      const ids = table ? ANGLE_DATA.intelDeviceTables[table] : undefined;
      if (ids && args?.length === 1) {
        const a = args[0] as Val;
        // driver_utils.cpp: Is<Family>(DeviceID) is a table lookup (the vendor is checked by the caller).
        return a.k === 'n' ? B(ids.some((d) => Number.parseInt(d, 16) === a.v)) : U(...miss(a));
      }
      if (/(^|\.)deviceID$/.test(chain)) return { k: 'n', v: device };
      if (/(^|\.)vendorID$/.test(chain)) return { k: 'n', v: vendor };
      const feat = chain.match(/^(?:mFeatures|getFeatures\(\)|features->|features)\.?(?:->)?(\w+)\.enabled$/);
      if (feat) return features.get(feat[1] as string) ?? U(`feature ${feat[1]} (not keyed on the GPU identity)`);
      return U(chain.length > 80 ? `${chain.slice(0, 77)}...` : chain);
    },
  };

  const keyed = identityKeyed(src);
  const file = src.file.split('/').pop() as string;
  const out = new Map<string, AngleBackendFeatureState>();
  src.statements.forEach((st, idx) => {
    const guard = (st.guards ?? []).map((g) =>
      g.startsWith('<') ? U(`opaque block ${g}`) : evaluate(g.startsWith('#') ? ppExpr(g) : g, env),
    );
    const gTruth = guard.map(truth);
    if (st.kind === 'def') {
      if (st.name in pre) {
        vars.set(st.name, pre[st.name] as Val);
        return;
      }
      if (gTruth.includes(false)) return;
      const v = evaluate(st.expr, env);
      vars.set(st.name, gTruth.every((g) => g === true) ? v : U(...miss(v, ...guard)));
      return;
    }
    if (gTruth.includes(false)) return;
    const v = evaluate(st.expr, env);
    const b = truth(v);
    const guarded = gTruth.every((g) => g === true);
    const val: Val = guarded && b !== undefined ? B(b) : U(...miss(v, ...guard));
    features.set(st.name, val);
    if (!keyed.has(idx)) {
      out.delete(st.name);
      return;
    }
    const condition = [...(st.guards ?? []).map((g) => `if (${g})`), st.expr].join(' ');
    out.set(st.name, {
      name: st.name,
      status: val.k === 'b' ? (val.v ? 'enabled' : 'disabled') : 'conditional',
      condition,
      source: `${file}:${st.line}`,
      missing: val.k === 'u' ? val.missing.sort() : [],
    });
  });
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** GPU-keyed ANGLE Vulkan features (vk_renderer.cpp Renderer::initFeatures) for a subject. */
export function angleVulkanFeatures(s: AngleBackendSubject): AngleBackendFeatureState[] {
  return run('vulkan', s);
}

/** GPU-keyed ANGLE GL features (renderergl_utils.cpp InitializeFeatures) for a subject. */
export function angleGlFeatures(s: AngleBackendSubject): AngleBackendFeatureState[] {
  return run('gl', s);
}

export interface AngleBackendFeatureDiff {
  backend: Backend;
  /** Decided on for the profile, decided off for the host: `--enable-angle-features`. */
  enable: string[];
  /** Decided off for the profile, decided on for the host: `--disable-angle-features`. */
  disable: string[];
  /** Features undecided for the profile or the host, with the missing inputs (no switch is emitted). */
  conditional: { name: string; missing: string[]; source: string }[];
}

/** ANGLE feature overrides that make the host's Vulkan / GL renderer take the profile GPU's keyed paths. */
export function angleBackendFeatureDiff(
  backend: Backend,
  profile: AngleBackendSubject,
  host: AngleBackendSubject,
): AngleBackendFeatureDiff {
  const p = run(backend, profile);
  const h = new Map(run(backend, host).map((f) => [f.name, f]));
  const enable: string[] = [];
  const disable: string[] = [];
  const conditional: AngleBackendFeatureDiff['conditional'] = [];
  for (const f of p) {
    const hf = h.get(f.name);
    if (!hf) continue;
    if (f.status === 'conditional' || hf.status === 'conditional') {
      conditional.push({ name: f.name, missing: [...new Set([...f.missing, ...hf.missing])].sort(), source: f.source });
      continue;
    }
    if (f.status === 'enabled' && hf.status === 'disabled') enable.push(f.name);
    if (f.status === 'disabled' && hf.status === 'enabled') disable.push(f.name);
  }
  return { backend, enable: enable.sort(), disable: disable.sort(), conditional };
}

export const ANGLE_VK_FEATURE_NAMES: readonly string[] = ANGLE_BACKENDS.vulkan.featureNames;
export const ANGLE_GL_FEATURE_NAMES: readonly string[] = ANGLE_BACKENDS.gl.featureNames;
export const ANGLE_BACKENDS_REVISION: string = ANGLE_BACKENDS.revision;
