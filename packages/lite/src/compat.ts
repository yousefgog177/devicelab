/**
 * Browser compatibility data for feature gating: which Web API interfaces and members, JavaScript built-ins, CSS
 * properties, types, selectors and at-rules a browser version supports, from @mdn/browser-compat-data as collected in
 * research/browsers/bcd-ranges.json and bcd-diff.json. `scripts/generate-compat-data.mjs` writes the subset lite
 * uses to `data/compat.ndjson` (shipped with the package); this module reads it once per process and answers
 * "what does <browser> <version> support" per record. Pure: no DOM.
 *
 * Range strings keep the research form: `66-` (from 66), `11.1-12.1` (from 11.1, removed in 12.1), `no`, and the
 * qualifiers `partial`, `flag` (behind a flag: off by default), `prefix:<p>` and `alt:<name>` (supported under another
 * name only), `≤18-` (from 18 or earlier) and `preview-` (preview builds only, never a release).
 */
import { readFileSync } from 'node:fs';

export type BcdBrowser = 'chrome' | 'edge' | 'firefox' | 'safari';

/** Support of one record in one browser version, from strongest to weakest. */
export type Support = 'yes' | 'partial' | 'prefixed' | 'flag' | 'no';

const RANK: Record<Support, number> = { yes: 4, partial: 3, prefixed: 2, flag: 1, no: 0 };

export interface CompatData {
  source: { dataset: string; files: string[] };
  revision: string;
  generated: string;
  currentStable: Record<string, { version: string; engine: string; engineVersion: string; released: string }>;
  browsers: BcdBrowser[];
  counts: { features: number; kept: number; differing: number };
  /** `[id, ranges per browser (in `browsers` order), 1 when the feature differs among current stable browsers]`. */
  records: [string, string[][], 1?][];
}

let data: CompatData | undefined;

/** The generated compatibility data (read once per process). */
export function compatData(): CompatData {
  if (!data) {
    const lines = readFileSync(new URL('../data/compat.ndjson', import.meta.url), 'utf8').split('\n');
    const header = JSON.parse(lines[0] as string) as Omit<CompatData, 'records'>;
    const records: CompatData['records'] = [];
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i] as string;
      if (line) records.push(JSON.parse(line) as CompatData['records'][number]);
    }
    data = { ...header, records };
  }
  return data;
}

/** Numeric dotted-version comparison; missing segments count as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => Number.parseInt(x, 10));
  const pb = b.split('.').map((x) => Number.parseInt(x, 10));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (Number.isNaN(x) || Number.isNaN(y)) return Number.NaN;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** Support at `version` of one browser's range list. */
export function supportAt(ranges: readonly string[], version: string): Support {
  let best: Support = 'no';
  for (const r of ranges) {
    if (r === 'no') continue;
    const [span = '', ...quals] = r.split(' ');
    const dash = span.indexOf('-');
    if (dash < 0) continue;
    const start = span.slice(0, dash).replace(/^≤/, '');
    const end = span.slice(dash + 1);
    if (start === 'preview' || !/^\d/.test(start)) continue;
    const from = compareVersions(version, start);
    if (!(from >= 0)) continue;
    if (end && !(compareVersions(version, end) < 0)) continue;
    const flag = quals.includes('flag');
    const renamed = quals.some((q) => q.startsWith('prefix:') || q.startsWith('alt:'));
    const kind: Support = flag ? 'flag' : renamed ? 'prefixed' : quals.includes('partial') ? 'partial' : 'yes';
    if (RANK[kind] > RANK[best]) best = kind;
  }
  return best;
}

/** Whether a support state makes the feature available under its own name by default. */
export const available = (s: Support): boolean => s === 'yes' || s === 'partial';

/** The prefixes a record is available under at `version` (`-webkit-` for `prefix:-webkit-`). */
export function prefixesAt(ranges: readonly string[], version: string): string[] {
  const out: string[] = [];
  for (const r of ranges) {
    const [span = '', ...quals] = r.split(' ');
    if (quals.includes('flag')) continue;
    const prefix = quals.find((q) => q.startsWith('prefix:'))?.slice(7);
    if (!prefix) continue;
    const dash = span.indexOf('-');
    const start = span.slice(0, dash).replace(/^≤/, '');
    const end = span.slice(dash + 1);
    if (!/^\d/.test(start) || !(compareVersions(version, start) >= 0)) continue;
    if (end && !(compareVersions(version, end) < 0)) continue;
    out.push(prefix);
  }
  return out;
}

export interface CompatTarget {
  browser: BcdBrowser;
  /** The version compared with BCD's (a major for Chromium browsers and Firefox). */
  version: string;
  /** Why the target differs from the profile browser (Brave and Chromium use Chrome's data). */
  note?: string;
}

/** The BCD browser and version for a profile browser, or undefined when BCD has no data for it. */
export function compatTargetFor(name: string, version: string, chromiumMajor?: number): CompatTarget | undefined {
  const major = version.split('.')[0] ?? version;
  switch (name) {
    case 'chrome':
      return { browser: 'chrome', version: String(chromiumMajor ?? major) };
    case 'brave':
      // Brave's own version is not a Chromium milestone; without the Chromium major there is no data to use.
      return chromiumMajor === undefined
        ? undefined
        : {
            browser: 'chrome',
            version: String(chromiumMajor),
            note: "brave uses Chrome's compatibility data at the same Chromium major",
          };
    case 'chromium':
      return chromiumMajor === undefined && !/^\d/.test(major)
        ? undefined
        : {
            browser: 'chrome',
            version: String(chromiumMajor ?? major),
            note: `${name} uses Chrome's compatibility data at the same Chromium major`,
          };
    case 'edge':
      return { browser: 'edge', version: major };
    case 'firefox':
      return { browser: 'firefox', version: major };
    case 'safari':
      return { browser: 'safari', version };
    default:
      return undefined;
  }
}

export interface CompatTable {
  target: CompatTarget;
  revision: string;
  /** Support by record id. */
  support: Map<string, Support>;
  /** Prefixes a record is available under at the version (alongside or instead of its own name). */
  prefixes: Map<string, string[]>;
  /** Ids listed in bcd-diff.json (support differs among the current stable browsers). */
  differing: Set<string>;
}

const tables = new Map<string, CompatTable>();

/** Support of every record for one browser version (computed once per browser and version). */
export function compatTable(target: CompatTarget): CompatTable {
  const key = `${target.browser}@${target.version}`;
  const cached = tables.get(key);
  if (cached) return cached;
  const d = compatData();
  const col = d.browsers.indexOf(target.browser);
  const support = new Map<string, Support>();
  const prefixes = new Map<string, string[]>();
  const differing = new Set<string>();
  for (const [id, ranges, diff] of d.records) {
    const r = ranges[col] ?? ['no'];
    const s = supportAt(r, target.version);
    support.set(id, s);
    if (r.some((x) => x.includes(' prefix:'))) {
      const px = prefixesAt(r, target.version);
      if (px.length) prefixes.set(id, px);
    }
    if (diff) differing.add(id);
  }
  const table: CompatTable = { target, revision: d.revision, support, prefixes, differing };
  tables.set(key, table);
  return table;
}
