/**
 * Theme collector: theme parts (plans/03 section 1.10, plans/12 section 3), one per OS and engine family of the
 * harvests research plans (research/os/harvest-status.json).
 *
 * The OS and family define the subject (the harvest plan chose them) and are unlabelled. Every appearance value
 * (system colours, accent colour, scrollbar and form-control metrics, colour schemes, contrast themes) is read by the
 * harvest probe on a reference host. Research has run none of those harvests (status needs-probe,
 * research/os-appearance.md), so all of them stay missing (`meta.missing`) with that status and the probe research
 * names. Every one of them has a ThemePart data field, so harvested values go into `data` with their provenance.
 */
import {
  type MissingValue,
  missingValue,
  type NormalisedValue,
  type Origin,
  type Subject,
  sortNormalised,
  subjectDefinition,
} from '../records.js';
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
}

/** `chrome-159` -> chromium, `firefox-162` -> gecko, `safari-26` -> webkit. */
export function engineFamilyOf(browser: string): 'chromium' | 'gecko' | 'webkit' | undefined {
  const name = browser.split('-')[0] ?? '';
  if (['chrome', 'chromium', 'edge', 'brave', 'devicelab'].includes(name)) return 'chromium';
  if (name === 'firefox') return 'gecko';
  if (name === 'safari') return 'webkit';
  return undefined;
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
  const groups = new Map<string, { os: string; family: string; records: HarvestStatusRecord[] }>();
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
    out.subjects.push(
      collectOne(id, groups.get(id) as { os: string; family: string; records: HarvestStatusRecord[] }, generated),
    );
  }
  return out;
}

function collectOne(
  id: string,
  g: { os: string; family: string; records: HarvestStatusRecord[] },
  generated: string,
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
  const pending = g.records.filter((r) => r.status === 'needs-probe');
  const status = pending.length === g.records.length ? 'needs-probe' : 'not-in-research';
  const why =
    status === 'needs-probe'
      ? `every harvest of ${g.os} with ${browsers.join(', ')} is needs-probe in ${HARVEST_STATUS_FILE}; no harvest has run`
      : `${HARVEST_STATUS_FILE} has no harvest data for ${g.os} with ${browsers.join(', ')} that the pipeline reads yet`;
  const probe = g.records[0]?.probe;
  const missing: MissingValue[] = [];
  for (const f of DATA_FIELDS) {
    missing.push(missingValue(subject, f.path, status, `${f.what}: ${why}`, origin('captures'), probe));
  }
  const meta: Record<string, unknown> = {
    label: `Theme for ${g.os} with the ${g.family} engine family (generated from research)`,
    subject: { file: HARVEST_STATUS_FILE, id: key },
    reference: false,
    harvest: {
      file: HARVEST_STATUS_FILE,
      status: [...new Set(g.records.map((r) => r.status ?? 'unknown'))].sort().join(', '),
      browsers,
      captures: [...new Set(g.records.flatMap((r) => r.captures ?? []))].sort(),
    },
    note: 'Generated from research by @devicelab/data-pipeline. Only the subject (OS and engine family) is defined: research has no harvested appearance values yet, so every appearance value is listed missing with its probe.',
  };
  return {
    kind: 'theme',
    subjectId: id,
    partId: partIdFor('theme', id),
    normalised: sortNormalised({ values, missing }),
    seconds: [],
    meta,
    generated,
  };
}
