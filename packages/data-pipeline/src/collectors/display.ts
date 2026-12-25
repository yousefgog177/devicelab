/**
 * Display collector: research/hardware/display.json (hardware-display.schema.json) -> display part values
 * (plans/03 section 1.6) for the M1 displays.
 *
 * - Resolution, scale, orientation and colour depth are public (Microsoft Learn S14, Chromium S15, mutter S16).
 * - Available area per OS layout: a value research observed on the dev host is re-derived from the raw probe (S8)
 *   and labelled measured, non-reference; research's `needs-probe` areas stay missing with that status.
 * - Gamut, HDR and refresh rate are `assumed` in research (planning guesses), so they stay missing (needs-probe).
 */
import type { SecondSource } from '../crosscheck.js';
import { cssRectFromPhysical, partKey, type Rect, rectFromTuple } from '../normalise.js';
import {
  CONFIDENCE,
  type MissingValue,
  measuredValue,
  missingStatusFor,
  missingValue,
  type NormalisedValue,
  type Origin,
  publicValue,
  type Subject,
  sortNormalised,
} from '../records.js';
import { sourceIdForCitation } from '../registry.js';
import { type ResearchCitation, type ResearchFile, type ResearchReview, toRecordSources } from '../research.js';
import { type CollectedSubject, type CollectorOutput, partIdFor } from './types.js';

export const DISPLAY_RESEARCH_FILE = 'research/hardware/display.json';
export const PINS_FILE = 'research/pins.json';

interface Valued {
  value?: unknown;
  status?: string;
  note?: string;
  sources?: ResearchCitation[];
}

export interface DisplayResearchRecord {
  kind: 'display';
  display: string;
  physical: { width: number; height: number };
  scaleFactor: number;
  devicePixelRatio: number;
  css: { width: number; height: number; derivation?: string; sources: ResearchCitation[] };
  colorDepth: { value: number; rule?: string; sources: ResearchCitation[] };
  gamut: Valued;
  hdr: Valued;
  refreshRate: Valued;
  orientation: string;
  perOs: Record<
    string,
    {
      avail: { width?: number; height?: number; status?: string; note?: string; derivation?: string };
      sources: ResearchCitation[];
      note?: string;
    }
  >;
  sources: ResearchCitation[];
  review: ResearchReview;
}

export interface DisplayRulesRecord {
  kind: 'rules';
  os: string;
}

/** The dev-host display probe (research/notes/R4-probes/dev-host-text-display.json). */
export interface DisplayProbe {
  host: string;
  hostIsReference: boolean;
  captured: string;
  os?: { CurrentBuild?: string; DisplayVersion?: string };
  dpiForSystem?: number;
  screens: { primary?: boolean; boundsPx: number[]; workingAreaPx: number[] }[];
}

export interface DisplayCollectorInput {
  display: ResearchFile<DisplayResearchRecord | DisplayRulesRecord>;
  /** research/pins.json, for the cross-check of resolution and scale against the M1 display list. */
  pins?: { assumedM1ProfileSet?: { displays?: string[] } };
  /** Reads a probe run cited by research (path relative to the repository root); undefined when absent. */
  readProbe?: (run: string) => DisplayProbe | undefined;
}

function sourceIdsOf(cs: readonly ResearchCitation[]): string[] {
  return [...new Set(cs.map((c) => sourceIdForCitation(c as Record<string, unknown>)).filter((s) => s !== undefined))];
}

/** OS key of a Windows probe: `windows-11-<build>` (builds 22000 and later are Windows 11). */
function probeOs(probe: DisplayProbe): string | undefined {
  const build = probe.os?.CurrentBuild;
  if (build === undefined || !/^\d+$/.test(build)) return undefined;
  return Number(build) >= 22000 ? `windows-11-${build}` : `windows-10-${build}`;
}

export function collectDisplays(input: DisplayCollectorInput): CollectorOutput {
  const out: CollectorOutput = { subjects: [], skipped: [] };
  for (const rec of input.display.records) {
    if (rec.kind !== 'display') continue;
    out.subjects.push(collectOne(rec, input));
  }
  return out;
}

function collectOne(rec: DisplayResearchRecord, input: DisplayCollectorInput): CollectedSubject {
  const subject: Subject = { kind: 'display', id: rec.display };
  const values: NormalisedValue[] = [];
  const missing: MissingValue[] = [];
  const seconds: SecondSource[] = [];
  const origin = (field: string): Origin => ({ file: DISPLAY_RESEARCH_FILE, key: rec.display, field });
  const recordSources = toRecordSources(rec.sources);
  const recordSourceIds = sourceIdsOf(rec.sources);
  const common = { subject, review: rec.review };

  const pub = (
    path: string,
    value: unknown,
    field: string,
    cs: readonly ResearchCitation[],
    basis: string,
    extra: { score?: number; note?: string } = {},
  ) =>
    values.push(
      publicValue({
        ...common,
        path,
        value,
        sources: cs === rec.sources ? recordSources : toRecordSources(cs),
        sourceIds: sourceIdsOf(cs),
        origin: origin(field),
        basis,
        ...extra,
      }),
    );

  const modeBasis = `${recordSourceIds.join(', ')}: display mode with the Windows scaling table and the Chromium/mutter scale code`;
  pub('width', rec.physical.width, 'physical.width', rec.sources, modeBasis, { note: 'device pixels' });
  pub('height', rec.physical.height, 'physical.height', rec.sources, modeBasis, { note: 'device pixels' });
  pub('scaleFactor', rec.scaleFactor, 'scaleFactor', rec.sources, modeBasis);
  pub('orientation', rec.orientation, 'orientation', rec.sources, `${recordSourceIds.join(', ')}: landscape mode`);
  pub(
    'colorDepth',
    rec.colorDepth.value,
    'colorDepth',
    rec.colorDepth.sources,
    `${sourceIdsOf(rec.colorDepth.sources).join(', ')}: Chromium reports 24 unless the display is HDR`,
    {
      // Lowered from the vendor/source default: the value holds for SDR only and HDR state needs a probe.
      score: 0.7,
      note: 'Chromium source rule: 24 bits for SDR displays, 30 with HDR; the HDR state of the device-farm monitor needs a probe',
    },
  );

  // Cross-check the display mode against the M1 display list in research/pins.json ("2560x1440@1.25").
  const pinned = (input.pins?.assumedM1ProfileSet?.displays ?? [])
    .map((s) => /^(\d+)x(\d+)@([\d.]+)$/.exec(s))
    .filter((m) => m !== null)
    .map((m) => ({ width: Number(m[1]), height: Number(m[2]), scale: Number(m[3]), text: m[0] }));
  const pct = /-(\d+)pct$/.exec(rec.display);
  const pin = pct ? pinned.find((p) => Math.round(p.scale * 100) === Number(pct[1])) : undefined;
  if (pin) {
    const pinSources = [{ kind: 'user' as const, note: `${PINS_FILE} assumedM1ProfileSet.displays "${pin.text}"` }];
    const label = `${PINS_FILE} assumedM1ProfileSet.displays "${pin.text}"`;
    seconds.push(
      { subject, path: 'width', value: pin.width, sources: pinSources, label },
      { subject, path: 'height', value: pin.height, sources: pinSources, label },
      { subject, path: 'scaleFactor', value: pin.scale, sources: pinSources, label },
    );
  }

  // Available area per OS layout.
  for (const osKey of Object.keys(rec.perOs).sort()) {
    const perOs = rec.perOs[osKey];
    if (perOs === undefined) continue;
    const path = `availByLayout.${partKey(osKey)}-default`;
    const field = `perOs.${osKey}.avail`;
    const status = perOs.avail.status;
    if (status === 'observed-on-dev-host') {
      const measured = measuredAvail(rec, perOs.sources, input, path, field, subject);
      if (measured) {
        values.push(measured.value);
        if (perOs.avail.width !== undefined && perOs.avail.height !== undefined) {
          seconds.push({
            subject,
            path,
            value: { width: perOs.avail.width, height: perOs.avail.height },
            sources: toRecordSources(perOs.sources.filter((c) => c.kind !== 'probe')),
            label: `${DISPLAY_RESEARCH_FILE} ${field} (derived with a 48 DIP taskbar)`,
            subset: true,
          });
        }
        continue;
      }
      missing.push(
        missingValue(
          subject,
          path,
          'needs-probe',
          'research marks it observed on the dev host, but the probe file is not available or does not match this display mode',
          origin(field),
        ),
      );
      continue;
    }
    const st = missingStatusFor(status) ?? 'needs-probe';
    const derived =
      perOs.avail.width !== undefined && perOs.avail.height !== undefined
        ? ` Research derives ${perOs.avail.width}x${perOs.avail.height} (${perOs.avail.derivation ?? 'derivation not stated'}) but marks it ${status}; not carried as a value.`
        : '';
    missing.push(
      missingValue(
        subject,
        path,
        st,
        `${perOs.avail.note ?? `available area for the default ${osKey} layout is not confirmed`}.${derived}`,
        origin(field),
        `read screen.availLeft/availTop/availWidth/availHeight on a ${osKey} reference host with the default layout`,
      ),
    );
  }
  missing.push(
    missingValue(
      subject,
      'avail',
      'needs-probe',
      'the part has no OS-independent default layout; per-OS layouts are under availByLayout',
      origin('perOs'),
    ),
  );

  // Gamut, HDR, refresh rate: research values carry a status.
  for (const [path, v] of [
    ['gamut', rec.gamut],
    ['hdr', rec.hdr],
    ['refreshRate', rec.refreshRate],
  ] as const) {
    if (v.status === 'derived-from-source' && v.sources !== undefined && v.value !== undefined) {
      pub(path, v.value, path, v.sources, `${sourceIdsOf(v.sources).join(', ')}: derived from source`);
      continue;
    }
    const st = missingStatusFor(v.status) ?? 'needs-probe';
    const assumed = v.status === 'assumed' ? ` Research assumes ${JSON.stringify(v.value)} for planning only.` : '';
    missing.push(
      missingValue(
        subject,
        path,
        st,
        `research status ${v.status ?? 'none'}: ${v.note ?? 'no sourced value'}.${assumed}`,
        origin(path),
      ),
    );
  }

  const meta: Record<string, unknown> = {
    label: `${rec.physical.width}x${rec.physical.height} at ${Math.round(rec.scaleFactor * 100)}% (generated from research)`,
    subject: { file: DISPLAY_RESEARCH_FILE, id: rec.display },
    reference: false,
    cssSize: {
      width: rec.css.width,
      height: rec.css.height,
      note: 'research css size (ScaleToEnclosingRect); not a part field',
    },
    note: 'Generated from research by @devicelab/data-pipeline. Not a reference part: no value comes from a reference host.',
  };

  return {
    kind: 'display',
    subjectId: rec.display,
    partId: partIdFor('display', rec.display),
    normalised: sortNormalised({ values, missing }),
    seconds,
    meta,
    generated: input.display.generated,
  };
}

/**
 * Re-derives an available area from the raw probe: the work area of the screen whose bounds equal the display's
 * physical size, converted with Chromium's ScaleToEnclosingRect at the display's scale. Returns undefined when the probe
 * is missing, describes another display mode, or its DPI disagrees with the scale.
 */
function measuredAvail(
  rec: DisplayResearchRecord,
  cs: readonly ResearchCitation[],
  input: DisplayCollectorInput,
  path: string,
  field: string,
  subject: Subject,
): { value: NormalisedValue; rect: Rect } | undefined {
  const probeCitation = cs.find((c) => c.kind === 'probe');
  if (probeCitation === undefined || probeCitation.kind !== 'probe' || input.readProbe === undefined) return undefined;
  const probe = input.readProbe(probeCitation.run);
  if (probe === undefined) return undefined;
  const screen = probe.screens.find((s) => {
    const b = rectFromTuple(s.boundsPx);
    return b.width === rec.physical.width && b.height === rec.physical.height;
  });
  if (screen === undefined) return undefined;
  if (probe.dpiForSystem !== undefined && Math.abs(probe.dpiForSystem / 96 - rec.scaleFactor) > 1e-9) return undefined;
  const work = rectFromTuple(screen.workingAreaPx);
  const rect = cssRectFromPhysical(work, rec.scaleFactor);
  const os = probeOs(probe);
  const sources = toRecordSources(cs, {
    ...(os === undefined ? {} : { os }),
    date: probe.captured,
  });
  const value = measuredValue({
    subject,
    path,
    value: rect,
    sources,
    sourceIds: sourceIdsOf(cs),
    origin: { file: DISPLAY_RESEARCH_FILE, key: rec.display, field },
    review: rec.review,
    reference: probe.hostIsReference,
    score: CONFIDENCE.measuredNonReference,
    basis: `S8 dev-host probe${probe.hostIsReference ? '' : ' (not a reference host)'}, converted with S15 ScaleToEnclosingRect`,
    ...(os === undefined ? {} : { validFor: { os: [os] } }),
    note: `${probe.hostIsReference ? 'reference' : 'NON-REFERENCE'} host ${probe.host}${os === undefined ? '' : ` (${os})`}: work area ${work.width}x${work.height} px at ${rec.scaleFactor * 100}% -> ${rect.width}x${rect.height} CSS px; taskbar at the bottom, default size`,
  });
  return { value, rect };
}
