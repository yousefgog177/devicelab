// Small pure helpers shared by the rules.

import type { BrowserName, EngineFamily, OsName, RulesProfile } from './types.js';

const CHROMIUM_FAMILY: ReadonlySet<BrowserName> = new Set([
  'chrome',
  'chromium',
  'edge',
  'brave',
  'samsung-internet',
  'devicelab-chromium',
]);

export function engineFamily(name: BrowserName): EngineFamily {
  if (CHROMIUM_FAMILY.has(name)) return 'chromium';
  return name === 'firefox' ? 'gecko' : 'webkit';
}

export function isChromiumFamily(p: RulesProfile): boolean {
  return engineFamily(p.browser.name) === 'chromium';
}

/**
 * The Chromium milestone of a Chromium-family profile: `browser.engine.chromium` when given (Brave, Samsung
 * Internet), else read from `browser.version` (`159.0.4402.72` or `159`). Undefined when neither starts with a
 * Chromium milestone: unresolved aliases (`stable`), Brave's own numbering (`1.101.67`) and Samsung Internet's.
 */
export function chromiumMajor(p: RulesProfile): number | undefined {
  if (!isChromiumFamily(p)) return undefined;
  const engine = p.browser.engine?.chromium;
  if (engine === undefined && p.browser.name === 'samsung-internet') return undefined;
  const m = /^(\d+)(?:\.|$)/.exec(engine ?? p.browser.version);
  if (!m) return undefined;
  const major = Number(m[1]);
  // Brave's own versions start at 1.x; Chromium milestones used by browsers in the field are far above that.
  return major >= 30 ? major : undefined;
}

export const DESKTOP_OSES: ReadonlySet<OsName> = new Set(['windows', 'macos', 'linux', 'chromeos']);

/** Floating-point equality for values derived by multiplication or division (scale factors, pixel ratios). */
export function nearlyEqual(a: number, b: number, epsilon = 1e-9): boolean {
  return Math.abs(a - b) <= epsilon * Math.max(1, Math.abs(a), Math.abs(b));
}

/** Structural equality for JSON values. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => jsonEqual(x, b[i]));
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const keys = Object.keys(ao);
  return keys.length === Object.keys(bo).length && keys.every((k) => Object.hasOwn(bo, k) && jsonEqual(ao[k], bo[k]));
}

export function show(value: unknown): string {
  return typeof value === 'string' ? `"${value}"` : JSON.stringify(value);
}

/** `0x2c05` -> `0x00002C05` (ANGLE's gl::FmtHex: "0x" and 8 upper-case hex digits). */
export function fmtHex8(pciId: string): string | undefined {
  const m = /^0x([0-9a-fA-F]{1,8})$/.exec(pciId);
  return m?.[1] ? `0x${m[1].toUpperCase().padStart(8, '0')}` : undefined;
}

/** A JSON object value as a record, or undefined for anything else (GPU part `video` answers are open objects). */
export function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

export function sortedKeys(o: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(o).sort();
}

/**
 * The OS identifiers fonts and theme parts are keyed by (`os` field, `windows-11-26300`, `ubuntu-24.04`): `base` names
 * the OS and version (`windows-11`, `ubuntu-24.04`), `full` adds the build when the profile gives one.
 */
export function osKey(p: RulesProfile): { readonly base: string; readonly full: string } {
  const { name, version, build, distribution } = p.os;
  const base = name === 'linux' && distribution ? `${distribution}-${version}` : `${name}-${version}`;
  return { base, full: build ? `${base}-${build}` : base };
}

/** How a part's `os` identifier relates to the profile's OS: same build, same OS and version on another build, or other. */
export function compareOs(p: RulesProfile, partOs: string): 'match' | 'other-build' | 'other-os' {
  const { base, full } = osKey(p);
  if (partOs === full) return 'match';
  if (partOs === base) return 'match';
  if (partOs.startsWith(`${base}-`)) return full === base ? 'match' : 'other-build';
  return 'other-os';
}

/** Compares dotted numeric versions (`27.3` < `27.10`); missing parts count as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * The @mdn/browser-compat-data browser key and version to look a desktop profile up with (research/browsers/
 * bcd-ranges.json holds the desktop keys `chrome`, `edge`, `firefox`, `safari`). Chromium-family browsers without their
 * own key follow Chrome at their Chromium milestone. Undefined where BCD has no answer for the profile: mobile OSes,
 * Samsung Internet, unresolved version aliases.
 */
export function bcdTarget(p: RulesProfile): { readonly browser: string; readonly version: string } | undefined {
  const os = p.os.name;
  if (p.browser.name === 'safari') {
    const m = /^(\d+(?:\.\d+)?)/.exec(p.browser.version);
    return os === 'macos' && m?.[1] ? { browser: 'safari', version: m[1] } : undefined;
  }
  if (!DESKTOP_OSES.has(os)) return undefined;
  if (p.browser.name === 'firefox') {
    const m = /^(\d+)(?:\.|$)/.exec(p.browser.version);
    return m?.[1] ? { browser: 'firefox', version: m[1] } : undefined;
  }
  const major = chromiumMajor(p);
  if (major === undefined || p.browser.name === 'samsung-internet') return undefined;
  return { browser: p.browser.name === 'edge' ? 'edge' : 'chrome', version: String(major) };
}

/**
 * Whether one BCD range list covers `version`: an entry `A-` or `A-B` (B is the release that removed it) counts when it
 * is enabled by default under the standard name, so entries behind a flag, a prefix or an alternative name do not;
 * `partial` support counts. `no` covers nothing.
 */
export function bcdCovers(ranges: readonly string[], version: string): boolean {
  for (const entry of ranges) {
    if (/\b(flag|prefix:|alt:)/.test(entry)) continue;
    const m = /^(?:<=)?(\d+(?:\.\d+)*)-(?:<=)?(\d+(?:\.\d+)*|preview)?(?:\s+partial)?$/.exec(entry.trim());
    if (!m?.[1]) continue;
    const from = m[1];
    const until = m[2] === undefined || m[2] === 'preview' ? undefined : m[2];
    if (compareVersions(version, from) >= 0 && (until === undefined || compareVersions(version, until) < 0))
      return true;
  }
  return false;
}
