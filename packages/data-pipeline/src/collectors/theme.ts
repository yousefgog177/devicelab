/**
 * Theme collector: theme parts (plans/03 section 1.10, plans/12 section 3), one per OS and engine family of the
 * harvests research lists (research/os/harvest-status.json).
 *
 * The OS and family define the subject (the harvest list chose them) and are unlabelled. Every appearance value
 * (system colours, accent colour, scrollbar and form-control metrics, colour schemes, contrast themes, focus ring and
 * selection) is read by the harvest probe. Where a harvest has run (status `observed`, its record under
 * research/os/harvest/, see harvest.ts), its values go into `data` as measured values with their provenance; a value
 * the harvest could not read, and every value of a subject whose harvests are all `needs-probe`, stays missing
 * (`meta.missing`) with that status and the probe research names.
 */
import {
  type MissingValue,
  measuredValue,
  missingValue,
  type NormalisedValue,
  type Origin,
  type Subject,
  sortNormalised,
  subjectDefinition,
} from '../records.js';
import {
  engineFamilyOf,
  type FoundHarvest,
  harvestNote,
  harvestSources,
  harvestsFor,
  harvestValidFor,
  type LoadedHarvest,
} from './harvest.js';
import { HARVEST_STATUS_FILE } from './os.js';
import { type CollectedSubject, type CollectorOutput, partIdFor } from './types.js';

export interface HarvestStatusRecord {
  os: string;
  browser?: string;
  captures?: string[];
  status?: string;
  probe?: string;
}

export interface ThemeCollectorInput {
  harvestStatus: { generated?: string; records?: HarvestStatusRecord[] };
  /** Harvest files cited by observed harvest-status records (harvest.ts `harvestFilesOf`). */
  harvests?: readonly LoadedHarvest[];
}

/** Appearance values a theme part holds (ThemePart data fields) and what the harvest reads for each. */
const DATA_FIELDS: readonly { path: string; what: string }[] = [
  { path: 'systemColors', what: 'computed value of every CSS system colour' },
  { path: 'accentColor', what: 'OS default accent colour (AccentColor)' },
  { path: 'scrollbarWidth', what: 'classic scrollbar thickness in CSS px' },
  { path: 'colorSchemes', what: 'system colours per colour scheme (light, dark)' },
  { path: 'contrastThemes', what: 'forced-colours contrast theme colour sets' },
  { path: 'focusAndSelection', what: 'focus ring and selection colours' },
  { path: 'controls', what: 'form-control intrinsic sizes, padding, borders and baselines per state' },
  { path: 'scrollbar', what: 'scrollbar style (classic or overlay), arrows, auto-hide and the width it takes' },
];

export function collectTheme(input: ThemeCollectorInput): CollectorOutput {
  const out: CollectorOutput = { subjects: [], skipped: [] };
  const groups = new Map<
    string,
    { os: string; family: 'chromium' | 'gecko' | 'webkit'; records: HarvestStatusRecord[] }
  >();
  for (const r of input.harvestStatus.records ?? []) {
    const family = r.browser === undefined ? undefined : engineFamilyOf(r.browser);
    if (family === undefined) {
      out.skipped.push({
        kind: 'theme',
        subjectId: `${r.os}-${r.browser ?? 'unknown'}`,
        status: 'unparsed',
        note: `${HARVEST_STATUS_FILE}: browser ${r.browser ?? '(none)'} has no known engine family`,
      });
      continue;
    }
    const id = `${r.os}-${family}`;
    const g = groups.get(id) ?? { os: r.os, family, records: [] };
    g.records.push(r);
    groups.set(id, g);
  }
  const generated = input.harvestStatus.generated ?? '';
  for (const id of [...groups.keys()].sort()) {
    const g = groups.get(id) as { os: string; family: 'chromium' | 'gecko' | 'webkit'; records: HarvestStatusRecord[] };
    out.subjects.push(collectOne(id, g, generated, harvestsFor(input.harvests ?? [], g.os, g.family)));
  }
  return out;
}

/** `rgb(0, 117, 255)` -> `#0075ff`; undefined for anything else. */
export function rgbToHex(value: string): string | undefined {
  const m = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(value);
  if (!m) return undefined;
  return `#${[m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, '0')).join('')}`;
}

/** System colours of one scheme: the CSS Color 4 keywords and the deprecated ones, by name. */
function colorsOf(h: FoundHarvest, scheme: string): Record<string, string> | undefined {
  const s = h.record.schemes?.[scheme];
  if (s?.systemColors === undefined) return undefined;
  const all = { ...s.systemColors, ...(s.deprecatedSystemColors ?? {}) };
  const out: Record<string, string> = {};
  for (const k of Object.keys(all).sort()) {
    const v = all[k];
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

/** Measured theme values of one harvest record, and the fields it could not give. */
function fromHarvest(
  subject: Subject,
  h: FoundHarvest,
): { values: NormalisedValue[]; missing: { path: string; reason: string }[] } {
  const r = h.record;
  const values: NormalisedValue[] = [];
  const missing: { path: string; reason: string }[] = [];
  const sources = harvestSources(h);
  const base = harvestNote(h);
  const push = (path: string, value: unknown, field: string, basis: string, note: string) => {
    values.push(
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
      }),
    );
  };

  const light = colorsOf(h, 'light');
  const dark = colorsOf(h, 'dark');
  if (light !== undefined) {
    push(
      'systemColors',
      light,
      'schemes.light.systemColors',
      'getComputedStyle color of each CSS system colour keyword in the harvest page',
      'light scheme (prefers-color-scheme light emulated, root color-scheme light), forced colours off; CSS Color 4 keywords and the deprecated ones',
    );
  } else missing.push({ path: 'systemColors', reason: 'the harvest record has no light-scheme system colours' });
  if (light !== undefined && dark !== undefined) {
    push(
      'colorSchemes',
      { light, dark },
      'schemes',
      'getComputedStyle color of each CSS system colour keyword, per emulated colour scheme',
      'prefers-color-scheme emulated light and dark with the root color-scheme set to match, forced colours off',
    );
  } else missing.push({ path: 'colorSchemes', reason: 'the harvest record lacks the light or the dark scheme' });

  // AccentColor: a value only when it cannot be the host's own accent setting.
  const accent = r.schemes?.light?.systemColors?.AccentColor;
  const hostAccent = r.hostAppearance?.accentColor ?? undefined;
  const isDefault = r.hostAppearance?.accentIsWindowsDefault === true;
  if (typeof accent !== 'string') {
    missing.push({ path: 'accentColor', reason: 'the browser gives no AccentColor value' });
  } else if (isDefault || (hostAccent !== undefined && rgbToHex(accent) !== hostAccent)) {
    push(
      'accentColor',
      accent,
      'schemes.light.systemColors.AccentColor',
      'getComputedStyle color: AccentColor (light scheme)',
      isDefault
        ? 'the host uses the OS default accent colour'
        : `the host's OS accent colour is ${hostAccent}, not the OS default, and AccentColor does not follow it, so the value does not come from the OS accent setting`,
    );
  } else {
    missing.push({
      path: 'accentColor',
      reason: `AccentColor (${accent}) may be the host's own accent setting (${hostAccent ?? 'not read'}); needs a host with the OS default accent`,
    });
  }

  const sb = r.scrollbars;
  const px = r.pixels?.light?.scrollbar;
  if (sb?.auto !== undefined) {
    const t = sb.auto.vertical;
    push(
      'scrollbarWidth',
      t,
      'scrollbars.auto.vertical',
      'offsetWidth - clientWidth of an overflow: scroll box',
      'scrollbar-width: auto, device pixel ratio 1',
    );
    const scrollbar: Record<string, unknown> = {
      style: t > 0 ? 'classic' : 'overlay',
      thickness: t,
      takesContentWidth: t > 0,
      contentWidth: {
        auto: t,
        ...(sb.thin === undefined ? {} : { thin: sb.thin.vertical }),
        ...(sb.none === undefined ? {} : { none: sb.none.vertical }),
        ...(sb.gutterStable === undefined ? {} : { gutterStable: sb.gutterStable.vertical }),
      },
    };
    if (px?.arrows !== undefined) scrollbar.arrows = px.arrows;
    if (px?.thumbVisibleWithoutHover !== undefined) scrollbar.autoHide = !px.thumbVisibleWithoutHover;
    push(
      'scrollbar',
      scrollbar,
      'scrollbars',
      'offsetWidth - clientWidth per scrollbar-width value and for scrollbar-gutter: stable; arrows and thumb visibility from a screenshot of the vertical bar without hover',
      'style classic means the bar takes layout width (not overlay); arrows and autoHide read from the painted bar in the light scheme',
    );
  } else {
    missing.push({ path: 'scrollbarWidth', reason: 'the harvest record has no scrollbar widths' });
    missing.push({ path: 'scrollbar', reason: 'the harvest record has no scrollbar widths' });
  }

  const ring = r.schemes?.light?.focusRing;
  const selection = r.pixels?.light?.activeSelectionBackground;
  if (ring !== undefined || selection !== undefined) {
    const fs: Record<string, unknown> = {};
    if (ring !== undefined) {
      fs.focusRing = {
        ...(ring.color === undefined ? {} : { color: ring.color }),
        ...(ring.style === undefined ? {} : { style: ring.style }),
        ...(ring.width === undefined ? {} : { width: ring.width }),
        ...(ring.offset === undefined ? {} : { offset: ring.offset }),
      };
    }
    if (selection !== undefined) fs.selection = { background: selection };
    push(
      'focusAndSelection',
      fs,
      'schemes.light.focusRing+pixels.light.activeSelectionBackground',
      'computed outline of a focused text input; the painted colour of a text selection over Canvas in a screenshot',
      'light scheme; the selection background is the painted colour with the page focused (inactive selection not harvested)',
    );
  } else
    missing.push({ path: 'focusAndSelection', reason: 'the harvest record has no focus ring or selection values' });

  if (r.controls !== undefined && Object.keys(r.controls).length > 0) {
    const darkSame = r.controlsDarkDiff !== undefined && Object.keys(r.controlsDarkDiff).length === 0;
    const dprs = Object.keys(r.controlsDprDiff ?? {}).sort();
    push(
      'controls',
      r.controls,
      'controls',
      'getBoundingClientRect border box, computed margin, padding and border widths, and the baseline offset from an inline-block probe on the same line',
      `light scheme, device pixel ratio 1, default page font (16px, standard font); ${darkSame ? 'identical in the dark scheme' : 'the dark scheme differs (see the harvest record)'}${dprs.length > 0 ? `; values that differ at device pixel ratio ${dprs.join(', ')} are in the harvest record (controlsDprDiff)` : ''}; hover and active states not harvested`,
    );
  } else missing.push({ path: 'controls', reason: 'the harvest record has no control metrics' });

  missing.push({
    path: 'contrastThemes',
    reason:
      r.notHarvested?.contrastThemes ??
      'the harvest record has no contrast-theme colours; each needs the OS user switched to that contrast theme',
  });
  return { values, missing };
}

function collectOne(
  id: string,
  g: { os: string; family: string; records: HarvestStatusRecord[] },
  generated: string,
  harvests: FoundHarvest[],
): CollectedSubject {
  const subject: Subject = { kind: 'theme', id };
  const browsers = g.records.map((r) => r.browser as string).sort();
  const key = `${g.os}/${browsers.join('+')}`;
  const origin = (field: string): Origin => ({ file: HARVEST_STATUS_FILE, key, field });
  const decision = `${HARVEST_STATUS_FILE}: harvests planned for ${g.os} with ${browsers.join(', ')}`;
  const values: NormalisedValue[] = [
    subjectDefinition({
      subject,
      path: 'os',
      value: g.os,
      origin: origin('os'),
      sourceIds: ['devicelab-harvest-plan'],
      decision,
      note: 'subject definition: the OS of the planned harvest',
    }),
    subjectDefinition({
      subject,
      path: 'family',
      value: g.family,
      origin: origin('browser'),
      sourceIds: ['devicelab-harvest-plan'],
      decision,
      note: `subject definition: engine family of ${browsers.join(', ')}`,
    }),
  ];
  const probe = g.records[0]?.probe;
  const missing: MissingValue[] = [];
  const harvest = harvests[0];
  if (harvest !== undefined) {
    const got = fromHarvest(subject, harvest);
    values.push(...got.values);
    for (const m of got.missing) {
      const what = DATA_FIELDS.find((f) => f.path === m.path)?.what ?? m.path;
      missing.push(
        missingValue(
          subject,
          m.path,
          'needs-probe',
          `${what}: ${m.reason}`,
          { file: harvest.file, key: harvest.record.run, field: m.path },
          probe,
        ),
      );
    }
  } else {
    const pending = g.records.filter((r) => r.status === 'needs-probe');
    const status = pending.length === g.records.length ? 'needs-probe' : 'not-in-research';
    const why =
      status === 'needs-probe'
        ? `every harvest of ${g.os} with ${browsers.join(', ')} is needs-probe in ${HARVEST_STATUS_FILE}; no harvest has run`
        : `${HARVEST_STATUS_FILE} has no harvest data for ${g.os} with ${browsers.join(', ')} that the pipeline reads yet`;
    for (const f of DATA_FIELDS) {
      missing.push(missingValue(subject, f.path, status, `${f.what}: ${why}`, origin('captures'), probe));
    }
  }
  const meta: Record<string, unknown> = {
    label: `Theme for ${g.os} with the ${g.family} engine family (${harvest === undefined ? 'generated from research' : `harvested on non-reference host ${harvest.record.host.id}`})`,
    subject: { file: HARVEST_STATUS_FILE, id: key },
    reference: harvest?.record.host.referenceHost === true,
    harvest: {
      file: HARVEST_STATUS_FILE,
      status: [...new Set(g.records.map((r) => r.status ?? 'unknown'))].sort().join(', '),
      browsers,
      captures: [...new Set(g.records.flatMap((r) => r.captures ?? []))].sort(),
      ...(harvest === undefined ? {} : { record: harvest.file, run: harvest.record.run }),
    },
    note:
      harvest === undefined
        ? 'Generated from research by @devicelab/data-pipeline. Only the subject (OS and engine family) is defined: research has no harvested appearance values yet, so every appearance value is listed missing with its probe.'
        : `Generated from research by @devicelab/data-pipeline. Appearance values are measured by the harvest probe (${harvest.file}) on a development host that is not a reference host, so they are unverified; values the harvest could not read are listed missing.`,
  };
  const dates = [generated, ...(harvest === undefined ? [] : [harvest.record.date])].sort();
  return {
    kind: 'theme',
    subjectId: id,
    partId: partIdFor('theme', id),
    normalised: sortNormalised({ values, missing }),
    seconds: [],
    meta,
    generated: dates.at(-1) as string,
  };
}
