/**
 * Fonts collector: fonts parts (plans/03 section 1.10, plans/12 section 4) for every OS research has a font set for
 * (research/os/font-sets/<os>.json).
 *
 * - `families` and `files` come from a font inventory (research/os/fonts/<host>.json, collector fonts-inventory) and
 *   are measured. Only the development host has one; it is not a reference host, so its values are `unverified`.
 * - Default family per generic and per script come from browser source (research/os/font-defaults.json) and are
 *   public. Chromium's Windows monospace default depends on the host's ClearType setting
 *   (`ShouldUseAlternateDefaultFixedFont`): where a probe recorded the setting, the default is inferred with rule
 *   R-FONT-CLEARTYPE-FIXED; where not, it stays missing (needs-probe).
 * - Per-script fallback, the emoji font and the system-ui family need the harvest probe. Where a Chromium-family
 *   harvest of the OS build has run (harvest.ts), they are measured; the harvest's resolved family for each generic
 *   is also a second source for the defaults above. Without a harvest they stay missing.
 *
 * Every value goes into the part's `data` (FontsPart: `os`, `families`, `files`, `generics`, `defaultGeneric`,
 * `perScript`, `fallback`) with its provenance entry. `families` is optional: an OS build without an inventory still
 * gets a part with its public defaults, and `families` and `files` are listed missing. An OS build with neither an
 * inventory nor any default is reported as skipped.
 */
import type { SecondSource } from '../crosscheck.js';
import {
  inferredValue,
  type MissingValue,
  measuredValue,
  missingValue,
  type NormalisedValue,
  type Origin,
  publicValue,
  type Subject,
  sortNormalised,
  subjectDefinition,
} from '../records.js';
import { sourceIdForCitation } from '../registry.js';
import { type ResearchCitation, type ResearchFile, type ResearchReview, toRecordSources } from '../research.js';
import {
  type FoundHarvest,
  harvestNote,
  harvestSources,
  harvestsFor,
  harvestValidFor,
  type LoadedHarvest,
} from './harvest.js';
import { devHostOsId, HARVEST_STATUS_FILE, type OsInfoProbe } from './os.js';
import { type CollectedSubject, type CollectorOutput, partIdFor, type SkippedSubject } from './types.js';

export const FONT_DEFAULTS_FILE = 'research/os/font-defaults.json';
export const FONT_SETS_DIR = 'research/os/font-sets';
export const R9_VERDICTS_FILE = 'research/crosscheck/R9-verdicts.json';
/** Inference rule: Chromium's alternate default fixed font under ClearType. */
export const RULE_CLEARTYPE_FIXED = 'R-FONT-CLEARTYPE-FIXED';

/** research/os/font-sets/<os>.json (os-font-set.schema.json). */
export interface OsFontSet {
  os: string;
  fontSet: string;
  files: number | null;
  manifest: string | null;
  defaults: Record<string, unknown>;
  status: 'observed' | 'needs-probe';
  probe?: string;
  referenceHost?: boolean;
  sources: ResearchCitation[];
  review: ResearchReview;
  note?: string;
}

/** research/os/fonts/<host>.json (font-inventory.schema.json). */
export interface FontInventory {
  collector: string;
  generated: string;
  host: string;
  referenceHost?: boolean;
  os?: OsInfoProbe;
  families: string[];
  summary?: { files?: number; faces?: number; families?: number };
  records: {
    file: string;
    dir: string;
    sha256: string;
    format: string;
    faces: { family: string | null; typographicFamily?: string | null }[];
  }[];
  sources?: ResearchCitation[];
  review?: ResearchReview;
}

/** research/os/font-defaults.json records (font-defaults.schema.json). */
export interface FontDefaultsRecord {
  engine: 'blink' | 'gecko' | 'webkit';
  browsers: string[];
  os: string;
  defaults: Record<string, string | null> | null;
  alternates?: Record<string, string>;
  perScript?: Record<string, Record<string, string>> | string[];
  rule?: string;
  note?: string;
  sources: ResearchCitation[];
  review: ResearchReview;
}

/** research/crosscheck/R9-verdicts.json entries. */
export interface ResearchVerdict {
  id: string;
  recordRef: string;
  crossCheck?: Record<string, unknown>;
  verdict: string;
}

export interface FontsCollectorInput {
  fontSets: { file: string; set: OsFontSet }[];
  fontDefaults: ResearchFile<FontDefaultsRecord>;
  /** Reads a font inventory by its repository path (font set `manifest`). */
  readInventory: (file: string) => FontInventory | undefined;
  /** Reads a raw probe text file by its repository path (font-smoothing.txt). */
  readProbeText: (file: string) => string | undefined;
  verdicts?: ResearchVerdict[];
  harvestStatus?: { records?: { os: string; browser?: string; status?: string; probe?: string }[] };
  /** Harvest files cited by observed harvest-status records (harvest.ts `harvestFilesOf`). */
  harvests?: readonly LoadedHarvest[];
  /**
   * The font families that ship with an OS build (research/os/harvest/<os>/os-font-families.json), when a harvest
   * recorded them. `families` and `files` are then limited to that set, so fonts installed by applications on the
   * measured machine stay out of the part.
   */
  readShippedFamilies?: (osId: string) => ShippedFamilies | undefined;
}

/** research/os/harvest/<os>/os-font-families.json: the families of the font files that ship with the OS build. */
export interface ShippedFamilies {
  file: string;
  families: string[];
  method?: string;
}

/** Chromium generics whose browser default the harvest's resolved family cross-checks. */
const HARVEST_CHECKED_GENERICS = [
  'standard',
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'math',
] as const;

/** Families a harvest saw for one sample, most glyphs first (the harvest record's order). */
function harvestFamilies(fonts: readonly { family: string }[] | undefined): string[] | undefined {
  if (fonts === undefined || fonts.length === 0) return undefined;
  return [...new Set(fonts.map((f) => f.family))];
}

const ENGINE_FAMILY = { blink: 'chromium', gecko: 'gecko', webkit: 'webkit' } as const;

/** The generic keys copied from research defaults (font-defaults `defaults`); `ntp (new tab page UI)` is browser UI. */
const GENERIC_KEYS = new Set([
  'standard',
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'math',
  'emoji',
  'pictograph',
]);

/** `windows-11-26100` -> windows, `ubuntu-24.04` -> linux. */
export function osFamilyOf(osId: string): 'windows' | 'linux' | 'macos' | undefined {
  if (/^windows-/.test(osId)) return 'windows';
  if (/^(ubuntu|fedora|debian)-/.test(osId)) return 'linux';
  if (/^macos-/.test(osId)) return 'macos';
  return undefined;
}

/**
 * A browser font list as an ordered array: Chromium lists start with a comma (`,Noto Sans JP,Meiryo`: the first
 * installed family wins) and Gecko name-lists are comma-separated (`Segoe UI Emoji, Twemoji Mozilla`).
 */
export function fontList(value: string): string[] {
  return value
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** `FontSmoothingType REG_DWORD 0x2` in a `reg query` dump -> 2. */
export function parseFontSmoothingType(text: string): number | undefined {
  const m = /FontSmoothingType\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(text);
  return m ? Number.parseInt(m[1] as string, 16) : undefined;
}
/** FE_FONTSMOOTHINGCLEARTYPE (WinUser.h). */
const FE_FONTSMOOTHINGCLEARTYPE = 2;

function sourceIdsOf(cs: readonly ResearchCitation[]): string[] {
  return [...new Set(cs.map((c) => sourceIdForCitation(c as Record<string, unknown>)).filter((s) => s !== undefined))];
}

/** `chrome-159`, `edge-159 (unverified: Edge may override)` -> verified and unverified browser ids. */
function splitBrowsers(browsers: readonly string[]): { verified: string[]; unverified: string[] } {
  const verified: string[] = [];
  const unverified: string[] = [];
  for (const b of browsers) {
    const id = b.replace(/\s*\(.*\)\s*$/, '').trim();
    if (/unverified|unconfirmed/i.test(b)) unverified.push(id);
    else verified.push(id);
  }
  return { verified, unverified };
}

export function collectFonts(input: FontsCollectorInput): CollectorOutput {
  const out: CollectorOutput = { subjects: [], skipped: [] };
  const sets = [...input.fontSets].sort((a, b) => (a.set.os < b.set.os ? -1 : a.set.os > b.set.os ? 1 : 0));
  for (const { file, set } of sets) {
    const r = collectOne(file, set, input);
    if ('skipped' in r) out.skipped.push(r.skipped);
    else out.subjects.push(r.subject);
  }
  return out;
}

function collectOne(
  file: string,
  set: OsFontSet,
  input: FontsCollectorInput,
): { subject: CollectedSubject } | { skipped: SkippedSubject } {
  const inventory = set.status === 'observed' && set.manifest !== null ? input.readInventory(set.manifest) : undefined;
  // A font set named after a host (dev-win11-local) is filed under the OS build the host runs.
  const osId = osFamilyOf(set.os) !== undefined ? set.os : devHostOsId(inventory?.os);
  if (osId === undefined) {
    return {
      skipped: {
        kind: 'fonts',
        subjectId: set.os,
        status: 'needs-probe',
        note: `${file}: no OS build known for font set ${set.os}`,
      },
    };
  }
  const osFamily = osFamilyOf(osId);
  const subject: Subject = { kind: 'fonts', id: osId };
  const values: NormalisedValue[] = [];
  const missing: MissingValue[] = [];
  const seconds: SecondSource[] = [];
  const host = inventory?.host;
  const reference = inventory?.referenceHost === true;
  const hostWord = reference ? 'reference' : 'NON-REFERENCE';

  // os and families / files
  if (inventory !== undefined && set.manifest !== null && host !== undefined) {
    const manifest = set.manifest;
    const probe = toRecordSources([{ kind: 'probe', run: manifest, host }], { os: osId, date: inventory.generated });
    const osInfoSource = toRecordSources(
      (inventory.sources ?? []).filter((c) => c.kind === 'probe' && /os-info/.test(c.run)),
      { os: osId },
    );
    const sfntFiles = inventory.records.filter((r) => r.faces.length > 0).length;
    const others = inventory.records.length - sfntFiles;
    const shipped = input.readShippedFamilies?.(osId);
    const shippedSet = shipped === undefined ? undefined : new Set(shipped.families);
    const keep = (family: string) => shippedSet === undefined || shippedSet.has(family);
    const families = inventory.families.filter(keep);
    const shippedNote =
      shipped === undefined
        ? 'A development machine, not a clean reference image: fonts installed by applications are not separated from the OS set'
        : `limited to the ${families.length} families that ship with Windows per ${shipped.file} (${inventory.families.length - families.length} families installed by applications or the user are left out)`;
    const familySources =
      shipped === undefined
        ? probe
        : [
            ...probe,
            ...toRecordSources([{ kind: 'probe', run: shipped.file, host }], { os: osId, date: inventory.generated }),
          ];
    values.push(
      measuredValue({
        subject,
        path: 'os',
        value: osId,
        sources: osInfoSource.length > 0 ? osInfoSource : probe,
        sourceIds: ['S8'],
        origin: { file: manifest, key: host, field: 'os' },
        ...(inventory.review === undefined ? {} : { review: inventory.review }),
        reference,
        basis: `os-info probe on host ${host}`,
        validFor: { os: [osId] },
        note: `${hostWord} host ${host} (${osId}): the OS build the inventory was taken on`,
      }),
      measuredValue({
        subject,
        path: 'families',
        value: families,
        sources: familySources,
        sourceIds: ['S8'],
        origin: { file: manifest, key: host, field: 'families' },
        ...(inventory.review === undefined ? {} : { review: inventory.review }),
        reference,
        basis: `fonts-inventory walk of the system font folders on host ${host} (sfnt name table)`,
        validFor: { os: [osId] },
        note: `${hostWord} host ${host} (${osId}): ${families.length} families from the sfnt name table (typographic family where set) of ${sfntFiles} font files; ${others} bitmap .fon files have no sfnt family and are not listed; ${shippedNote}`,
      }),
    );
    const files = new Map<string, { family: string; file: string; sha256: string }>();
    for (const r of inventory.records) {
      for (const f of r.faces) {
        const family = f.typographicFamily ?? f.family;
        if (family === null || family === undefined || !keep(family)) continue;
        files.set(`${family}\u0000${r.file}`, { family, file: r.file, sha256: r.sha256 });
      }
    }
    const fileList = [...files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, v]) => v);
    values.push(
      measuredValue({
        subject,
        path: 'files',
        value: fileList,
        sources: probe,
        sourceIds: ['S8'],
        origin: { file: manifest, key: host, field: 'records' },
        ...(inventory.review === undefined ? {} : { review: inventory.review }),
        reference,
        basis: `fonts-inventory: SHA-256 of every file and its sfnt faces on host ${host}`,
        validFor: { os: [osId] },
        note: `${hostWord} host ${host} (${osId}): one entry per family and file (a collection file appears once per family it holds); files in ${[...new Set(inventory.records.map((r) => r.dir))].sort().join(', ')}`,
      }),
    );
  } else {
    values.push(
      subjectDefinition({
        subject,
        path: 'os',
        value: osId,
        origin: { file, key: set.os, field: 'os' },
        sourceIds: [],
        decision: `${file} os "${set.os}" (the OS build the font set describes)`,
        note: 'subject definition: the OS build this font set is for',
      }),
    );
    missing.push(
      missingValue(
        subject,
        'families',
        set.status === 'needs-probe' ? 'needs-probe' : 'not-in-research',
        `${file}: no font inventory for ${osId} (status ${set.status})`,
        { file, key: set.os, field: 'manifest' },
        set.probe,
      ),
      missingValue(
        subject,
        'files',
        set.status === 'needs-probe' ? 'needs-probe' : 'not-in-research',
        `${file}: no font inventory for ${osId}, so no file hashes`,
        { file, key: set.os, field: 'manifest' },
        set.probe,
      ),
    );
  }

  // Generic and per-script defaults from browser source.
  const fontSmoothing = host === undefined ? undefined : `research/os/probes/${host}/font-smoothing.txt`;
  const smoothingText = fontSmoothing === undefined ? undefined : input.readProbeText(fontSmoothing);
  const smoothingType = smoothingText === undefined ? undefined : parseFontSmoothingType(smoothingText);
  const harvests = (input.harvestStatus?.records ?? []).filter((h) => h.os === osId);
  const harvest: FoundHarvest | undefined = harvestsFor(input.harvests ?? [], osId, 'chromium')[0];
  const harvestEmoji = harvestFamilies(harvest?.record.fonts?.generics?.['emoji-text']);

  for (const [index, rec] of input.fontDefaults.records.entries()) {
    if (rec.os !== osFamily || rec.defaults === null) continue;
    const family = ENGINE_FAMILY[rec.engine];
    const key = `${rec.engine}/${rec.os}`;
    const origin = (field: string): Origin => ({ file: FONT_DEFAULTS_FILE, key, field });
    const { verified, unverified } = splitBrowsers(rec.browsers);
    const validFor = { os: [osId], ...(verified.length > 0 ? { browsers: verified } : {}) };
    const unverifiedNote =
      unverified.length > 0 ? `; ${unverified.join(', ')} listed unverified in research (may override)` : '';
    const sources = toRecordSources(rec.sources);
    const sourceIds = sourceIdsOf(rec.sources);
    const revision: unknown = input.fontDefaults.revision;
    const pinned =
      typeof revision === 'object' && revision !== null ? (revision as Record<string, string>)[rec.engine] : revision;
    const basis = `${rec.engine} source at ${String(pinned ?? '?')}`;
    for (const [generic, raw] of Object.entries(rec.defaults)) {
      if (generic === 'defaultGeneric') {
        if (typeof raw === 'string' && raw !== '') {
          values.push(
            publicValue({
              subject,
              path: `defaultGeneric.${family}`,
              value: raw,
              sources,
              sourceIds,
              origin: origin('defaults.defaultGeneric'),
              review: rec.review,
              basis,
              validFor,
              note: `generic used when a page sets no font-family${unverifiedNote}`,
            }),
          );
        }
        continue;
      }
      if (!GENERIC_KEYS.has(generic)) continue;
      const path = `generics.${family}.${generic}`;
      if (raw === null) {
        missing.push(
          missingValue(
            subject,
            path,
            'needs-probe',
            `${FONT_DEFAULTS_FILE} ${key}: no pref value; the platform font-list code decides (${rec.note ?? ''})`.trim(),
            origin(`defaults.${generic}`),
            harvests[0]?.probe,
          ),
        );
        continue;
      }
      if (raw === '') continue;
      const cleartypeAlt = rec.alternates?.['monospace (ClearType on)'];
      if (generic === 'monospace' && cleartypeAlt !== undefined && /^Courier/.test(raw)) {
        if (smoothingType === undefined) {
          missing.push(
            missingValue(
              subject,
              path,
              'needs-probe',
              `Chromium defaults to ${raw}, or ${cleartypeAlt} when ClearType is on (ShouldUseAlternateDefaultFixedFont); research has no ClearType setting for ${osId}`,
              origin('alternates'),
              'read SPI_GETFONTSMOOTHINGTYPE (HKCU\\Control Panel\\Desktop FontSmoothingType) on a reference image of this build',
            ),
          );
          continue;
        }
        const clearType = smoothingType === FE_FONTSMOOTHINGCLEARTYPE;
        values.push(
          inferredValue({
            subject,
            path,
            value: fontList(clearType ? cleartypeAlt : raw),
            sources,
            sourceIds,
            origin: origin('alternates'),
            review: rec.review,
            method: RULE_CLEARTYPE_FIXED,
            basis: [`${FONT_DEFAULTS_FILE}#${key}.alternates`, `${fontSmoothing}#FontSmoothingType`],
            score: 0.8,
            why: `Chromium ShouldUseAlternateDefaultFixedFont: a Courier default becomes ${cleartypeAlt} when SPI_GETFONTSMOOTHINGTYPE is FE_FONTSMOOTHINGCLEARTYPE; FontSmoothingType is ${smoothingType} on host ${host}`,
            validFor,
            note: `${hostWord} host ${host} (${osId}): FontSmoothingType ${smoothingType} (${clearType ? 'ClearType' : 'not ClearType'}) -> ${clearType ? cleartypeAlt : raw}${unverifiedNote}`,
          }),
        );
        continue;
      }
      values.push(
        publicValue({
          subject,
          path,
          value: fontList(raw),
          sources,
          sourceIds,
          origin: origin(`defaults.${generic}`),
          review: rec.review,
          basis,
          validFor,
          note: `ordered candidates, the first installed family wins${osFamily === 'linux' && /^(serif|sans-serif|monospace|cursive|Monospace)$/.test(raw) ? '; a fontconfig alias, the effective family needs a probe' : ''}${unverifiedNote}`,
        }),
      );
    }
    if (rec.engine === 'blink' && rec.defaults.emoji === undefined && harvestEmoji === undefined) {
      missing.push(
        missingValue(
          subject,
          `generics.${family}.emoji`,
          'needs-probe',
          'Chromium sets no default emoji family; the emoji font comes from OS fallback, which the harvest probe records',
          origin('defaults'),
          harvests[0]?.probe,
        ),
      );
    }
    if (rec.perScript !== undefined && !Array.isArray(rec.perScript)) {
      for (const [script, map] of Object.entries(rec.perScript)) {
        const value = Object.fromEntries(Object.entries(map).map(([g, v]) => [g, fontList(v)]));
        values.push(
          publicValue({
            subject,
            path: `perScript.${family}.${script}`,
            value,
            sources,
            sourceIds,
            origin: origin(`perScript.${script}`),
            review: rec.review,
            basis,
            validFor,
            note: `per-script default family per generic (browser font settings), ordered candidates${unverifiedNote}`,
          }),
        );
      }
    }
    // Second sources: the independent R9 cross-check of this record.
    for (const v of input.verdicts ?? []) {
      const m = /font-defaults\.json#\/records\/(\d+) \((blink|gecko|webkit) ([a-z]+)\)/.exec(v.recordRef);
      if (!m || Number(m[1]) !== index || m[2] !== rec.engine || m[3] !== rec.os || v.verdict !== 'agree') continue;
      const label = `${R9_VERDICTS_FILE} ${v.id}`;
      for (const [k, val] of Object.entries(v.crossCheck ?? {})) {
        if (typeof val !== 'string') continue;
        const path =
          k === 'default' ? `defaultGeneric.${family}` : GENERIC_KEYS.has(k) ? `generics.${family}.${k}` : '';
        if (path === '') continue;
        seconds.push({
          subject,
          path,
          value: k === 'default' ? val : fontList(val),
          sources: [{ kind: 'user', note: label }],
          label,
        });
      }
    }
  }

  // Harvested values: emoji and system-ui families, per-script fallback, and second sources for the defaults.
  if (harvest !== undefined) {
    const h = harvest;
    const r = h.record;
    const sources = harvestSources(h);
    const base = harvestNote(h);
    const shipped = `fonts that do not ship with Windows are left out (${r.osFonts?.file ?? 'os-fonts.mjs'}${r.fonts?.excludedFaces === undefined ? '' : `, ${r.fonts.excludedFaces} faces left out in this run`})`;
    const measured = (path: string, value: unknown, field: string, basis: string, note: string) =>
      measuredValue({
        subject,
        path,
        value,
        sources,
        sourceIds: ['S8'],
        origin: { file: h.file, key: r.run, field },
        reference: r.host.referenceHost,
        basis,
        validFor: harvestValidFor(h),
        note: `${base}: ${note}`,
      });
    if (harvestEmoji !== undefined) {
      values.push(
        measured(
          'generics.chromium.emoji',
          harvestEmoji,
          'fonts.generics.emoji-text',
          'CSS.getPlatformFontsForNode for an emoji sample with font-family: emoji',
          `the font used for 😀🎉 with font-family: emoji (Chromium has no emoji default; the OS fallback picks it); ${shipped}`,
        ),
      );
    }
    const systemUi = harvestFamilies(r.fonts?.generics?.['system-ui']);
    if (systemUi !== undefined) {
      values.push(
        measured(
          'generics.chromium.system-ui',
          systemUi,
          'fonts.generics.system-ui',
          'CSS.getPlatformFontsForNode for a Latin sample with font-family: system-ui',
          `the font system-ui resolves to for a Latin sample; ${shipped}`,
        ),
      );
    }
    const fallback: Record<string, string[]> = {};
    for (const [script, sample] of Object.entries(r.fonts?.scripts ?? {}).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      const fams = harvestFamilies(sample.fonts);
      if (fams !== undefined) fallback[script] = fams;
    }
    if (Object.keys(fallback).length > 0) {
      values.push(
        measured(
          'fallback.chromium',
          fallback,
          'fonts.scripts',
          'CSS.getPlatformFontsForNode for a sample string of each script, default font (no font-family), Han samples with a lang attribute',
          `per ISO 15924 script (Han per language): the fonts used for the sample, most glyphs first; the first is the font the fallback chose for the script itself, later ones covered characters it lacks; scripts whose fonts were all left out are absent; ${shipped}`,
        ),
      );
    }
    for (const g of HARVEST_CHECKED_GENERICS) {
      const fams = harvestFamilies(r.fonts?.generics?.[g]);
      if (fams === undefined) continue;
      seconds.push({
        subject,
        path: `generics.chromium.${g}`,
        value: fams,
        sources,
        label: `harvest ${h.file} (${h.browserId}, font resolved for font-family: ${g === 'standard' ? 'none' : g})`,
      });
    }
  }

  // Fallback per script: harvest only.
  if (harvest === undefined)
    missing.push(
      missingValue(
        subject,
        'fallback',
        'needs-probe',
        harvests.length > 0
          ? `the per-script fallback chain needs the harvest (${harvests.map((h) => h.browser).join(', ')}: ${harvests[0]?.status})`
          : `no harvest of ${osId} is planned in ${HARVEST_STATUS_FILE}; the per-script fallback chain needs the harvest probe`,
        { file: HARVEST_STATUS_FILE, key: osId, field: 'captures' },
        harvests[0]?.probe ??
          'harvest probe: the font chosen for a sample string of every Unicode script (DevTools CSS.getPlatformFontsForNode)',
      ),
    );

  const generated = [input.fontDefaults.generated, inventory?.generated ?? '', harvest?.record.date ?? '']
    .sort()
    .at(-1) as string;
  const meta: Record<string, unknown> = {
    label: `Fonts of ${osId} (${host === undefined ? '' : `dev host ${host}, `}generated from research)`,
    subject: { file, id: set.os },
    fontSet: set.fontSet,
    reference,
    ...(harvest === undefined ? {} : { harvest: { record: harvest.file, run: harvest.record.run } }),
    note:
      harvest === undefined
        ? 'Generated from research by @devicelab/data-pipeline. families and files are measured where an inventory exists (listed missing otherwise); generic, default-generic and per-script defaults are public (browser source), the Chromium Windows monospace default is inferred from a ClearType reading where one exists, and the per-script fallback chains need the harvest probe.'
        : `Generated from research by @devicelab/data-pipeline. families and files are measured where an inventory exists; generic, default-generic and per-script defaults are public (browser source), the Chromium Windows monospace default is inferred from a ClearType reading, and the harvest (${harvest.file}) measured the Chromium emoji and system-ui families and the per-script fallback fonts, and cross-checks the Chromium generic defaults.`,
  };
  const collected: CollectedSubject = {
    kind: 'fonts',
    subjectId: osId,
    partId: partIdFor('fonts', osId),
    normalised: sortNormalised({ values, missing }),
    seconds,
    meta,
    generated,
  };
  const labelled = values.filter((v) => 'provenance' in v.record && v.record.provenance !== undefined);
  if (labelled.length === 0) {
    return {
      skipped: {
        kind: 'fonts',
        subjectId: osId,
        status: set.status === 'needs-probe' ? 'needs-probe' : 'not-in-research',
        note: `no font inventory and no browser defaults for ${osId}; no part is written`,
        collected,
      },
    };
  }
  return { subject: collected };
}
