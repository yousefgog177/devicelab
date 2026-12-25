/**
 * Step 3 (normalise): unit conversion, name-to-id mapping and deduplication (plans/03 section 5).
 */
import { SourceRecord } from '@devicelab/schema';
import { jsonEqual } from './json.js';
import type { NormalisedValue } from './records.js';

// ---------------------------------------------------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------------------------------------------------

/**
 * Vendor cache sizes in MB to the part's KB. Intel and AMD state cache sizes in binary megabytes (a "24 MB" cache is
 * 24 x 1024 KB), so the factor is 1024.
 */
export function mbToKb(mb: number): number {
  return Math.round(mb * 1024);
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Chromium's gfx::ScaleToEnclosingRect(rect, 1 / scale) (ui/display/win/screen_win.cc, research S15): converts a
 * physical-pixel rect to the smallest DIP (CSS px) rect that encloses it. Left and top round down, right and bottom up.
 */
export function cssRectFromPhysical(px: Rect, scale: number): Rect {
  if (!(scale > 0)) throw new Error(`scale ${scale} must be positive`);
  const eps = 1e-9;
  const left = Math.floor(px.left / scale + eps);
  const top = Math.floor(px.top / scale + eps);
  const right = Math.ceil((px.left + px.width) / scale - eps);
  const bottom = Math.ceil((px.top + px.height) / scale - eps);
  return { left, top, width: right - left, height: bottom - top };
}

/** `[x, y, width, height]` as Windows probes write rectangles. */
export function rectFromTuple(t: readonly number[]): Rect {
  if (t.length !== 4 || t.some((n) => !Number.isFinite(n))) throw new Error(`expected [x, y, w, h], got ${t}`);
  return { left: t[0] as number, top: t[1] as number, width: t[2] as number, height: t[3] as number };
}

// ---------------------------------------------------------------------------------------------------------------
// Names to ids
// ---------------------------------------------------------------------------------------------------------------

const ARCH: Readonly<Record<string, 'x64' | 'arm64' | 'x86' | 'arm'>> = {
  'x86-64': 'x64',
  x86_64: 'x64',
  amd64: 'x64',
  x64: 'x64',
  arm64: 'arm64',
  aarch64: 'arm64',
  x86: 'x86',
  i686: 'x86',
  arm: 'arm',
};

/** Research architecture names (`x86-64`, `arm64`) to the profile's `Arch` enum. */
export function normaliseArch(name: string): 'x64' | 'arm64' | 'x86' | 'arm' {
  const a = ARCH[name.toLowerCase()];
  if (!a) throw new Error(`unknown architecture "${name}"`);
  return a;
}

/** PCI vendor record (research/hardware/pci-ids.json `kind: vendor`). */
export interface PciVendorRecord {
  kind: 'vendor';
  vendor: string;
  name: string;
}

/** Short vendor names as profiles write them, keyed by PCI vendor id (research S6). */
const SHORT_VENDOR: Readonly<Record<string, string>> = {
  '0x8086': 'Intel',
  '0x10de': 'NVIDIA',
  '0x1002': 'AMD',
  '0x106b': 'Apple',
  '0x5143': 'Qualcomm',
};

/**
 * Maps a vendor name from any source ("Intel", "Intel Corporation", "GenuineIntel") to its PCI vendor id and the
 * short name, using the pci.ids vendor records. Returns undefined when the name matches no vendor record.
 */
export function vendorId(
  name: string,
  pciVendors: readonly PciVendorRecord[],
): { pciVendor: string; short: string } | undefined {
  const n = name.toLowerCase().replace(/^genuine/, '');
  for (const v of pciVendors) {
    const short = SHORT_VENDOR[v.vendor];
    const candidates = [v.name.toLowerCase(), ...(short ? [short.toLowerCase()] : [])];
    if (candidates.some((c) => c === n || c.startsWith(`${n} `) || c.startsWith(`${n},`))) {
      return { pciVendor: v.vendor, short: short ?? v.name };
    }
  }
  return undefined;
}

/** A research map key (`ubuntu-24.04`) as a part key: dots are not allowed in part provenance paths. */
export function partKey(key: string): string {
  return key.replace(/\./g, '-');
}

// ---------------------------------------------------------------------------------------------------------------
// Deduplication
// ---------------------------------------------------------------------------------------------------------------

export interface DedupeResult {
  values: NormalisedValue[];
  /** Ids with two different values: the caller cross-checks or flags them; neither value is merged silently. */
  conflicts: { id: string; values: NormalisedValue[] }[];
}

/**
 * Removes duplicate records (same id). Equal values merge their sources (first record wins for everything else);
 * different values, or sources that cannot share one label, are reported as conflicts and left out of `values`.
 */
export function dedupe(values: readonly NormalisedValue[]): DedupeResult {
  const byId = new Map<string, NormalisedValue[]>();
  for (const v of values) byId.set(v.record.id, [...(byId.get(v.record.id) ?? []), v]);
  const out: NormalisedValue[] = [];
  const conflicts: DedupeResult['conflicts'] = [];
  for (const [id, group] of byId) {
    const first = group[0] as NormalisedValue;
    if (group.every((g) => jsonEqual(g.record.value, first.record.value))) {
      const sources = [...first.record.sources];
      const sourceIds = [...first.sourceIds];
      for (const g of group.slice(1)) {
        for (const s of g.record.sources) if (!sources.some((x) => jsonEqual(x, s))) sources.push(s);
        for (const s of g.sourceIds) if (!sourceIds.includes(s)) sourceIds.push(s);
      }
      // Re-validated: merging a probe source into a public record would break the label's evidence rule.
      const merged = SourceRecord.safeParse({ ...first.record, sources });
      if (merged.success) out.push({ ...first, record: merged.data, sourceIds });
      else conflicts.push({ id, values: group });
    } else {
      conflicts.push({ id, values: group });
    }
  }
  return { values: out, conflicts };
}
