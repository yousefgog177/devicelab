// provenance: labelling rules for profile values (research/gpu-dataset/phase0-plan.md §3.1 and §3.3).
// Inferred values may never be presented as measured, measured values carry their capture, a reference profile
// holds no inferred GPU value, and inferred values below confidence 0.5 are warned about (owner decision 5).

import { defineRule } from '../engine.js';
import type { BrowserName, CaptureMeta, ProvenanceEntry, RulesProfile } from '../types.js';
import { sortedKeys } from '../util.js';

const CITES = [
  'research/gpu-dataset/phase0-plan.md',
  'research/schemas/gpu-dataset-record.schema.json',
  'research/schemas/gpu-dataset-part.schema.json',
];

/** Phase 0 caps the confidence of inferred values at 0.9 (phase0-plan.md §3.1, §3.3). */
const INFERRED_MAX_CONFIDENCE = 0.9;

function entries(p: RulesProfile): [string, ProvenanceEntry][] {
  const map = p.provenance ?? {};
  return sortedKeys(map).map((k) => [k, map[k] as ProvenanceEntry]);
}

function nonEmpty(s: unknown): boolean {
  return typeof s === 'string' && s.length > 0;
}

/** research/schemas/gpu-dataset-record.schema.json `captureMeta`: every required field present. */
function captureComplete(c: CaptureMeta | undefined): boolean {
  if (!c) return false;
  const ids = c.captureIds ?? [];
  return (
    ids.length > 0 &&
    ids.every((id) => id.startsWith('cap-')) &&
    [c.browser, c.browserVersion, c.os, c.osVersion, c.driverVersion, c.backend, c.date].every(nonEmpty) &&
    typeof c.reference === 'boolean'
  );
}

/** The GPU dataset part's form: the record that holds the capture, plus the capture context it is valid for. */
function partFormComplete(e: ProvenanceEntry): boolean {
  const v = e.validFor;
  return (
    nonEmpty(e.record) && (v?.browsers?.length ?? 0) > 0 && (v?.os?.length ?? 0) > 0 && (v?.backend?.length ?? 0) > 0
  );
}

/**
 * Profile sections whose values the OS reports without a browser (screen mode, work area, OS build): a measurement
 * of them needs the OS context only, not a browser or graphics backend.
 */
const OS_LEVEL_SECTIONS: ReadonlySet<string> = new Set(['display', 'os']);
/**
 * Single paths in other sections that are also OS-level: the installed-font inventory comes from scanning the OS font
 * folders, not from a browser. Browser-resolved font values (generics, fallback, per-script defaults) stay
 * browser-level and still need a browser context when measured.
 */
const OS_LEVEL_PATHS: ReadonlySet<string> = new Set(['fonts.families', 'fonts.files', 'fonts.os']);

function isOsLevel(path: string): boolean {
  if (OS_LEVEL_SECTIONS.has(path.split('.')[0] ?? '')) return true;
  for (const p of OS_LEVEL_PATHS) if (path === p || path.startsWith(`${p}.`) || path.startsWith(`${p}[`)) return true;
  return false;
}

/** An OS-level measurement: a capture with its OS and date, or the record plus the OS it is valid for. */
function osFormComplete(e: ProvenanceEntry): boolean {
  const c = e.capture;
  if (c && [c.os, c.osVersion, c.date].every(nonEmpty)) return true;
  return nonEmpty(e.record) && (e.validFor?.os?.length ?? 0) > 0;
}

/** Groups paths by message so one problem across many values is one violation. */
function grouped(found: readonly (readonly [message: string, path: string])[]) {
  const byMessage = new Map<string, string[]>();
  for (const [message, path] of found) byMessage.set(message, [...(byMessage.get(message) ?? []), path]);
  return [...byMessage].map(([message, paths]) => ({
    paths,
    message: paths.length === 1 ? `${paths[0]}: ${message}` : `${paths.length} values (${paths[0]}, …): ${message}`,
  }));
}

export const measuredHasCapture = defineRule({
  id: 'provenance.measured-has-capture',
  category: 'provenance',
  severity: 'error',
  title:
    'A value labelled measured carries its capture metadata (OS-level display and os values need only the OS context)',
  cites: CITES,
  appliesTo: (p) => entries(p).some(([, e]) => e.provenance === 'measured'),
  check(p) {
    const found: (readonly [string, string])[] = [];
    for (const [path, e] of entries(p)) {
      if (e.provenance !== 'measured' || captureComplete(e.capture) || partFormComplete(e)) continue;
      if (isOsLevel(path)) {
        if (!osFormComplete(e)) {
          found.push([
            'labelled measured without capture metadata (an OS-level value needs a capture with os, osVersion and date, or record plus validFor os)',
            path,
          ]);
        }
        continue;
      }
      found.push([
        'labelled measured without capture metadata (a complete capture, or record plus validFor browsers, os and backend)',
        path,
      ]);
    }
    return grouped(found);
  },
});

export const inferredNotMeasured = defineRule({
  id: 'provenance.inferred-not-measured',
  category: 'provenance',
  severity: 'error',
  title: 'An inferred value is labelled inferred, names its inference rule and stays at or below 0.9 confidence',
  cites: CITES,
  appliesTo: (p) => entries(p).length > 0,
  check(p) {
    const found: (readonly [string, string])[] = [];
    for (const [path, e] of entries(p)) {
      if (e.method !== undefined && e.provenance !== 'inferred') {
        found.push([`derived by inference rule ${e.method} but labelled ${e.provenance ?? 'without a label'}`, path]);
      }
      if (e.provenance !== 'inferred') continue;
      if (e.method === undefined) found.push(['labelled inferred without an inference rule (method)', path]);
      if (e.capture !== undefined) found.push(['labelled inferred but carries a capture', path]);
      if (e.confidence !== undefined && e.confidence.score > INFERRED_MAX_CONFIDENCE) {
        found.push([`inferred with confidence ${e.confidence.score} above ${INFERRED_MAX_CONFIDENCE}`, path]);
      }
    }
    return grouped(found);
  },
});

export const referenceNoInferredGpu = defineRule({
  id: 'provenance.reference-no-inferred-gpu',
  category: 'provenance',
  severity: 'error',
  title: 'A profile used as a reference contains no inferred GPU value',
  cites: CITES,
  appliesTo: (p) => p.reference === true,
  check(p, report, ctx) {
    const inferred = entries(p)
      .filter(([path, e]) => (path === 'gpu' || path.startsWith('gpu.')) && e.provenance === 'inferred')
      .map(([path]) => path);
    if (inferred.length > 0) {
      report.fail(
        inferred,
        `a reference profile may not contain inferred GPU values, but ${inferred.length} are inferred (${inferred[0]}, …)`,
      );
    }
    for (const [path, ref] of [
      ['gpu.ref', p.gpu?.ref],
      ['gpu.secondary', p.gpu?.secondary],
    ] as const) {
      const meta = ref === undefined ? undefined : ctx.part(ref)?.meta;
      if (meta?.recordClass === 'inferred') {
        report.fail(path, `${ref} is an inferred GPU part (recordClass inferred) and cannot back a reference profile`);
      }
    }
  },
});

const BROWSER_SEGMENTS: ReadonlySet<string> = new Set<BrowserName>([
  'chrome',
  'chromium',
  'edge',
  'brave',
  'firefox',
  'safari',
  'samsung-internet',
  'devicelab-chromium',
]);

/** Equal, or one is the other refined by more version or build components. */
function contextMatches(profileToken: string, entry: string): boolean {
  const refines = (longer: string, shorter: string) =>
    longer.startsWith(shorter) && (longer[shorter.length] === '.' || longer[shorter.length] === '-');
  return profileToken === entry || refines(profileToken, entry) || refines(entry, profileToken);
}

/** Paths whose values depend on the ANGLE backend (`gpu.backend`); WebGPU runs on Dawn's own backend. */
const ANGLE_PATHS = ['gpu.webgl.', 'gpu.webgl2.', 'gpu.identity.webgl.', 'gpu.decisions.'];

export const measuredContextMatches = defineRule({
  id: 'provenance.measured-context-matches',
  category: 'provenance',
  severity: 'warning',
  title: 'A measured value was captured in the browser, OS and backend the profile describes',
  cites: [...CITES, 'research/gpu-identity-options.md'],
  appliesTo: (p) => entries(p).some(([, e]) => e.provenance === 'measured' && e.validFor !== undefined),
  check(p) {
    const browser = `${p.browser.name}-${p.browser.version}`;
    const os = [p.os.name, p.os.version, p.os.build].filter((x) => x !== undefined).join('-');
    const found: (readonly [string, string])[] = [];
    for (const [path, e] of entries(p)) {
      if (e.provenance !== 'measured' || !e.validFor) continue;
      // Per-browser alternatives in a part (`gpu.video.encodingInfo.chrome`) do not apply to other browsers.
      const segments = path.split('.');
      if (segments.some((s) => BROWSER_SEGMENTS.has(s) && s !== p.browser.name)) continue;
      const { browsers, os: oses, backend } = e.validFor;
      if (browsers && browsers.length > 0 && !browsers.some((b) => contextMatches(browser, b))) {
        found.push([`measured in ${browsers.join(', ')}, not ${browser}; report it as predicted`, path]);
      }
      if (oses && oses.length > 0 && !oses.some((o) => contextMatches(os, o))) {
        found.push([`measured on ${oses.join(', ')}, not ${os}; report it as predicted`, path]);
      }
      const angle = ANGLE_PATHS.some((prefix) => path.startsWith(prefix));
      const pb = p.gpu?.backend;
      if (angle && pb !== undefined && backend && backend.length > 0 && !backend.includes(pb)) {
        found.push([`measured on the ${backend.join(', ')} backend, not ${pb}; report it as predicted`, path]);
      }
    }
    return grouped(found);
  },
});

/** Below this score an inferred value is warned about (owner decision 5, 2026-12-25; phase0-plan.md §3.3 low band). */
const INFERRED_WARN_BELOW = 0.5;

export const inferredLowConfidence = defineRule({
  id: 'provenance.inferred-low-confidence',
  category: 'provenance',
  severity: 'warning',
  title: 'An inferred value has a confidence of at least 0.5 (low-band predictions are allowed but warned about)',
  // phase0-plan.md §3.3 (confidence bands) and §8.1 (the decision); docs/OWNER-QUESTIONS.md item 5 records the same
  // answer, but defineRule accepts only research/, profiles/, parts/, reference/ paths and https URLs as citations.
  cites: CITES,
  appliesTo: (p) => entries(p).some(([, e]) => e.provenance === 'inferred'),
  check(p) {
    // Inferred values may ship and show as `predicted` in the applied report (ADR 0010 §5; owner decision 5 in
    // docs/OWNER-QUESTIONS.md). Values in the low band of phase0-plan.md §3.3 are flagged so a reader knows how weak
    // the prediction is.
    const found: (readonly [string, string])[] = [];
    for (const [path, e] of entries(p)) {
      if (e.provenance !== 'inferred' || e.confidence === undefined) continue;
      if (e.confidence.score < INFERRED_WARN_BELOW) {
        found.push([
          `inferred with confidence ${e.confidence.score}, below ${INFERRED_WARN_BELOW}: reported as predicted, treat it as a weak guess (phase0-plan.md §3.3, §8.1; docs/OWNER-QUESTIONS.md item 5)`,
          path,
        ]);
      }
    }
    return grouped(found);
  },
});

export const provenanceRules = [
  measuredHasCapture,
  inferredNotMeasured,
  inferredLowConfidence,
  referenceNoInferredGpu,
  measuredContextMatches,
];
