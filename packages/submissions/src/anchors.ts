/**
 * Owner, rental and partner anchors (phase0-plan.md section 5.4 item 5): measured fields of the GPU dataset records
 * in research/gpu-dataset/records/*.json (recordClass measured-pilot or measured-reference). Inferred and community
 * records are not anchors.
 *
 * Several records may anchor the same card (an owner pilot run and a later reference run). They are ranked by
 * recordClass (measured-reference before measured-pilot before any other measured class), then by id, and
 * {@link anchorFor} takes the best-ranked record within each match strength: a same-browser match still beats a
 * same-card one, and between records of equal strength the reference record wins.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { anchorComparable } from './fields.js';
import type { GroupKey } from './group.js';
import { isRecord } from './util.js';

export interface AnchorField {
  value: unknown;
  backends: string[];
  browsers: string[];
}

export interface Anchor {
  recordId: string;
  recordClass: string;
  pciVendor: string;
  pciDevice: string;
  fields: Map<string, AnchorField>;
}

/** Field keys whose record value has the same shape as the capture value (compared for agreement). */
export const ANCHOR_COMPARABLE =
  /^(identity\.webgl\.unmasked(Renderer|Vendor)|webgl[12]\.(version|extensions|params\.[A-Z0-9_]+)|webgpu\.(features|limits\.\w+|adapterInfo\.(vendor|architecture|device|description|subgroupMinSize|subgroupMaxSize|isFallbackAdapter)|wgslLanguageFeatures|preferredCanvasFormat)|numerics\.(webgpu|webgl)\.(sin|cos|tan|exp|exp2|log|log2|sqrt|inverseSqrt|atan)|render\.[a-z0-9-]+|decisions\.driverBugWorkarounds|perf\.[a-z0-9]+\.[A-Za-z0-9]+)$/;

/** Rank of a measured record class; lower ranks are preferred as anchors. */
export function anchorRank(recordClass: string): number {
  if (recordClass === 'measured-reference') return 0;
  if (recordClass === 'measured-pilot') return 1;
  return 2;
}

/** Anchors in preference order: reference records first, then pilot records, then other measured classes; by id. */
export function rankAnchors(anchors: readonly Anchor[]): Anchor[] {
  return [...anchors].sort(
    (a, b) =>
      anchorRank(a.recordClass) - anchorRank(b.recordClass) ||
      (a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0),
  );
}

/** Measured records of every records file, in preference order ({@link rankAnchors}). */
export function loadAnchors(recordsDir: string): Anchor[] {
  if (!existsSync(recordsDir)) return [];
  const out: Anchor[] = [];
  for (const f of readdirSync(recordsDir)
    .filter((x) => x.endsWith('.json'))
    .sort()) {
    let doc: unknown;
    try {
      doc = JSON.parse(readFileSync(join(recordsDir, f), 'utf8'));
    } catch {
      continue;
    }
    const records = isRecord(doc) && Array.isArray(doc.records) ? doc.records : [];
    for (const r of records) {
      if (!isRecord(r) || typeof r.recordClass !== 'string' || !r.recordClass.startsWith('measured')) continue;
      const subj = isRecord(r.subject) ? r.subject : {};
      const fields = new Map<string, AnchorField>();
      for (const [k, v] of Object.entries(isRecord(r.fields) ? r.fields : {})) {
        if (!isRecord(v) || v.provenance !== 'measured' || !ANCHOR_COMPARABLE.test(k)) continue;
        const vf = isRecord(v.validFor) ? v.validFor : {};
        fields.set(k, {
          value: anchorComparable(k, v.value),
          backends: Array.isArray(vf.backend) ? vf.backend.map(String) : [],
          browsers: Array.isArray(vf.browsers) ? vf.browsers.map(String) : [],
        });
      }
      out.push({
        recordId: String(r.id),
        recordClass: r.recordClass,
        pciVendor: String(subj.pciVendor),
        pciDevice: String(subj.pciDevice),
        fields,
      });
    }
  }
  return rankAnchors(out);
}

export interface AnchorMatch {
  recordId: string;
  value: unknown;
  recordClass: string;
  /** same-browser: the anchor lists this browser family and major; same-card: card and backend only. */
  strength: 'same-browser' | 'same-card';
}

/**
 * The anchor value for a field of a group, preferring an anchor measured on the same browser family and major, and
 * within each strength the best-ranked record (measured-reference over measured-pilot), whatever order the
 * anchors are passed in.
 */
export function anchorFor(anchors: readonly Anchor[], g: GroupKey, key: string): AnchorMatch | undefined {
  const [angle, webgpu] = g.backend.split('+');
  const [family, major] = g.browser.split('-');
  let loose: AnchorMatch | undefined;
  for (const a of rankAnchors(anchors)) {
    if (a.pciVendor !== g.pciVendor || a.pciDevice !== g.pciDevice) continue;
    const f = a.fields.get(key);
    if (!f) continue;
    if (f.backends.length && !f.backends.some((b) => b === angle || b === webgpu)) continue;
    const sameBrowser = f.browsers.some((b) => b === `${family}-${major}` || b.startsWith(`${family}-${major}.`));
    if (sameBrowser)
      return { recordId: a.recordId, recordClass: a.recordClass, value: f.value, strength: 'same-browser' };
    loose ??= { recordId: a.recordId, recordClass: a.recordClass, value: f.value, strength: 'same-card' };
  }
  return loose;
}
