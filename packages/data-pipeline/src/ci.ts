/**
 * Step 7 (CI rules) for parts: the checks the pipeline owns. The rules engine (@devicelab/rules) checks composed
 * profiles; these check the part files themselves:
 *
 * - the file parses with @devicelab/schema's part schema, and its directory and name match kind and id;
 * - every value under `data` has a provenance entry (exact or nearest ancestor) and every entry points at data;
 * - a measured entry says where it holds (`validFor.os`) and the part is not a reference part when the entry is
 *   unverified (non-reference host);
 * - an inferred entry names its rule (also enforced by the schema);
 * - a path listed under `meta.missing` has no value, and its status is a known missing status;
 * - `meta.schemaPending` (values the part-data schema has no field for yet) passes the same checks, and each of its
 *   provenance entries is a valid entry.
 *
 * Hand-written example parts (`meta.status: "example"`) are only schema-checked.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CORE_PART_KINDS, PART_PROVENANCE_PATH, PartFile, ProvenanceEntry } from '@devicelab/schema';
import { compareStrings, getPath, leafPaths } from './json.js';
import { MISSING_STATUSES } from './records.js';

export interface PartIssue {
  file: string;
  path?: string;
  message: string;
}

function hasEntry(provenance: Record<string, unknown>, segs: readonly string[]): boolean {
  for (let n = segs.length; n >= 0; n--) {
    if (provenance[['data', ...segs.slice(0, n)].join('.')] !== undefined) return true;
  }
  return false;
}

/** Provenance and missing checks over one data/provenance/missing triple (the part's own, or meta.schemaPending). */
function checkValueMaps(
  file: string,
  prefix: string,
  data: unknown,
  provenanceIn: Record<string, unknown>,
  missing: unknown,
  reference: boolean,
): PartIssue[] {
  const issues: PartIssue[] = [];
  const provenance = provenanceIn as Record<string, Record<string, unknown>>;
  for (const segs of leafPaths(data)) {
    if (!hasEntry(provenance, segs)) {
      issues.push({ file, path: `${prefix}data.${segs.join('.')}`, message: 'value without provenance' });
    }
  }
  for (const [key, entry] of Object.entries(provenance)) {
    const segs = key.split('.').slice(1);
    const at = `${prefix}${key}`;
    if (segs.length > 0 && getPath(data, segs) === undefined) {
      issues.push({ file, path: at, message: 'provenance entry for a path with no value' });
    }
    if (entry.provenance === 'measured') {
      const validFor = entry.validFor as { os?: unknown[] } | undefined;
      if (!validFor?.os || validFor.os.length === 0) {
        issues.push({ file, path: at, message: 'measured value without validFor.os (where it was measured)' });
      }
      if (entry.status === 'unverified' && reference) {
        issues.push({ file, path: at, message: 'a reference part carries an unverified (non-reference) measurement' });
      }
    }
    if (entry.provenance === 'inferred' && entry.method === undefined) {
      issues.push({ file, path: at, message: 'inferred value without its rule (method)' });
    }
  }
  if (missing !== undefined) {
    if (missing === null || typeof missing !== 'object') {
      issues.push({ file, path: `${prefix}meta.missing`, message: 'missing must be an object' });
    } else {
      for (const [key, m] of Object.entries(missing as Record<string, { status?: unknown }>)) {
        const segs = key.split('.').slice(1);
        if (getPath(data, segs) !== undefined) {
          issues.push({ file, path: `${prefix}${key}`, message: 'listed as missing but has a value' });
        }
        if (!(MISSING_STATUSES as readonly unknown[]).includes(m?.status)) {
          issues.push({ file, path: `${prefix}${key}`, message: `unknown missing status ${String(m?.status)}` });
        }
      }
    }
  }
  return issues;
}

/** Checks one parsed part file. `file` is only used in messages and for the kind/id file-name check. */
export function checkPart(raw: unknown, file: string, expected?: { kind: string; id: string }): PartIssue[] {
  const issues: PartIssue[] = [];
  const parsed = PartFile.safeParse(raw);
  if (!parsed.success) {
    for (const i of parsed.error.issues) issues.push({ file, path: i.path.join('.'), message: i.message });
    return issues;
  }
  const part = parsed.data as PartFile & { meta?: Record<string, unknown> };
  if (expected && (part.kind !== expected.kind || part.id !== expected.id)) {
    issues.push({ file, message: `file is ${expected.kind}/${expected.id} but declares ${part.kind}/${part.id}` });
  }
  const meta = (part.meta ?? {}) as Record<string, unknown>;
  if (meta.status === 'example') return issues;

  issues.push(...checkValueMaps(file, '', part.data, part.provenance ?? {}, meta.missing, meta.reference === true));

  const pending = meta.schemaPending;
  if (pending !== undefined) {
    const sp = pending as { data?: unknown; provenance?: unknown; missing?: unknown } | null;
    if (sp === null || typeof sp !== 'object' || typeof sp.data !== 'object' || sp.data === null) {
      issues.push({
        file,
        path: 'meta.schemaPending',
        message: 'meta.schemaPending needs data and provenance objects',
      });
    } else {
      const prov = (sp.provenance ?? {}) as Record<string, unknown>;
      for (const [key, entry] of Object.entries(prov)) {
        if (!PART_PROVENANCE_PATH.test(key)) {
          issues.push({ file, path: `meta.schemaPending.provenance.${key}`, message: 'not a JSON path under data' });
        }
        if (!ProvenanceEntry.safeParse(entry).success) {
          issues.push({ file, path: `meta.schemaPending.provenance.${key}`, message: 'not a valid provenance entry' });
        }
      }
      issues.push(
        ...checkValueMaps(
          file,
          'meta.schemaPending.',
          sp.data,
          prov as Record<string, Record<string, unknown>>,
          sp.missing,
          meta.reference === true,
        ),
      );
    }
  }
  return issues;
}

/** Checks every core part file under `partsRoot` (`profiles/parts`). */
export function checkPartsDirectory(partsRoot: string, kinds: readonly string[] = CORE_PART_KINDS): PartIssue[] {
  const issues: PartIssue[] = [];
  for (const kind of kinds) {
    const dir = join(partsRoot, kind);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)
      .filter((n) => n.endsWith('.json'))
      .sort(compareStrings)) {
      const file = join(dir, name);
      let raw: unknown;
      try {
        raw = JSON.parse(readFileSync(file, 'utf8'));
      } catch (e) {
        issues.push({ file, message: `not valid JSON: ${(e as Error).message}` });
        continue;
      }
      issues.push(...checkPart(raw, file, { kind, id: name.slice(0, -'.json'.length) }));
    }
  }
  return issues;
}
