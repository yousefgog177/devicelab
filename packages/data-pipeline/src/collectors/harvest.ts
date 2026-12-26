/**
 * Harvest records (plans/12 section 1): the files research/os/harvest/run.mjs writes, one per OS build and browser
 * version, and how the theme and fonts collectors find them.
 *
 * research/os/harvest-status.json lists every harvest; a record with status `observed` cites its harvest file as a
 * probe source (`{ kind: "probe", run: "research/os/harvest/...", host }`). Only those files are read. A harvest run
 * on a host that is not a reference host (the development host, S8) gives measured values with reference: false, so
 * they stay `unverified` until a reference host repeats them.
 */
import type { RecordSource } from '@devicelab/schema';
import { type ResearchCitation, toRecordSources } from '../research.js';

export const HARVEST_DIR = 'research/os/harvest';

/** `chrome-159` -> chromium, `firefox-162` -> gecko, `safari-26` -> webkit. */
export function engineFamilyOf(browser: string): 'chromium' | 'gecko' | 'webkit' | undefined {
  const name = browser.split('-')[0] ?? '';
  if (['chrome', 'chromium', 'edge', 'brave', 'devicelab'].includes(name)) return 'chromium';
  if (name === 'firefox') return 'gecko';
  if (name === 'safari') return 'webkit';
  return undefined;
}

/** One platform font a harvest saw for a sample (only families that ship with the OS are written). */
export interface HarvestFont {
  family: string;
  glyphs: number;
}

/** The parts of a harvest record (research/os/harvest/run.mjs) the collectors read. */
export interface HarvestRecord {
  run: string;
  provenance: 'measured';
  date: string;
  host: { id: string; referenceHost: boolean; os: string; osBuild?: string };
  browser: { name: string; version: string | null; engine?: string; mode?: string; graphicsBackend?: string | null };
  hostAppearance?: { accentColor?: string | null; accentIsWindowsDefault?: boolean; appsUseLightTheme?: boolean };
  schemes?: Record<
    string,
    {
      systemColors?: Record<string, string | null>;
      deprecatedSystemColors?: Record<string, string | null>;
      focusRing?: { color?: string; style?: string; width?: number; offset?: number };
    }
  >;
  controls?: Record<string, Record<string, Record<string, number | number[]>>>;
  controlsDarkDiff?: Record<string, unknown>;
  controlsDprDiff?: Record<string, Record<string, unknown>>;
  scrollbars?: Record<string, { vertical: number; horizontal: number }>;
  pixels?: Record<
    string,
    {
      activeSelectionBackground?: string;
      progressFill?: string;
      scrollbar?: { arrows?: boolean; thumbVisibleWithoutHover?: boolean };
    }
  >;
  fonts?: {
    generics?: Record<string, HarvestFont[]>;
    scripts?: Record<string, { text: string; lang?: string; fonts: HarvestFont[] }>;
    excludedFaces?: number;
  };
  osFonts?: { file: string; method?: string; shippedFamilies?: number };
  notHarvested?: Record<string, string>;
  sources?: ResearchCitation[];
}

export interface HarvestFile {
  collector: string;
  revision: string;
  generated: string;
  records: HarvestRecord[];
}

/** A harvest file as read from research, with its repository path. */
export interface LoadedHarvest {
  file: string;
  harvest: HarvestFile;
}

/** The harvest-status record fields the lookup needs. */
export interface HarvestStatusLike {
  os: string;
  browser?: string;
  status?: string;
  sources?: ResearchCitation[];
}

/** Harvest files cited by `observed` harvest-status records (probe sources under research/os/harvest/). */
export function harvestFilesOf(records: readonly HarvestStatusLike[]): string[] {
  const files = new Set<string>();
  for (const r of records) {
    if (r.status !== 'observed') continue;
    for (const s of r.sources ?? []) {
      if (s.kind === 'probe' && s.run.startsWith(`${HARVEST_DIR}/`) && s.run.endsWith('.json')) files.add(s.run);
    }
  }
  return [...files].sort();
}

/** A harvest record with the file it came from. */
export interface FoundHarvest {
  file: string;
  record: HarvestRecord;
  /** `edge-159`: the browser id research uses. */
  browserId: string;
}

/** Every harvest record of an OS build whose browser belongs to the engine family, sorted by file. */
export function harvestsFor(
  loaded: readonly LoadedHarvest[],
  os: string,
  family: 'chromium' | 'gecko' | 'webkit',
): FoundHarvest[] {
  const out: FoundHarvest[] = [];
  for (const { file, harvest } of [...loaded].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))) {
    for (const record of harvest.records) {
      const major = record.browser.version?.split('.')[0];
      if (record.host.os !== os || major === undefined) continue;
      const browserId = `${record.browser.name}-${major}`;
      if (engineFamilyOf(browserId) !== family) continue;
      out.push({ file, record, browserId });
    }
  }
  return out;
}

/** The probe source of a harvest record, with OS, browser and date. */
export function harvestSources(h: FoundHarvest): RecordSource[] {
  return toRecordSources([{ kind: 'probe', run: h.file, host: h.record.host.id }], {
    os: h.record.host.os,
    browser: `${h.record.browser.name}-${h.record.browser.version ?? '?'}`,
    date: h.record.date,
  });
}

/**
 * The context a harvested value is valid for: the OS build, the browser and the session's graphics backend (the
 * capture-context form the rules ask of a measured browser value, rule provenance.measured-has-capture).
 */
export function harvestValidFor(h: FoundHarvest): { os: string[]; browsers: string[]; backend?: string[] } {
  const backend = h.record.browser.graphicsBackend;
  return { os: [h.record.host.os], browsers: [h.browserId], ...(backend ? { backend: [backend] } : {}) };
}

/** `NON-REFERENCE host dev-win11-local (windows-11-26300.10251), edge 159.0.4402.78 headless=new, 2026-12-26`. */
export function harvestNote(h: FoundHarvest): string {
  const r = h.record;
  return `${r.host.referenceHost ? 'reference' : 'NON-REFERENCE'} host ${r.host.id} (${r.host.os}${r.host.osBuild ? `, build ${r.host.osBuild}` : ''}), ${r.browser.name} ${r.browser.version ?? '?'}${r.browser.mode ? ` ${r.browser.mode}` : ''}, harvest ${r.date}`;
}
