/**
 * Step 2 (collect): reading research record files and converting their citations
 * (research/schemas/common.schema.json `source`) into plans/03 section 5 record sources.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RecordSource } from '@devicelab/schema';

/** A research citation (research/schemas/common.schema.json `$defs/source`). */
export type ResearchCitation =
  | { kind: 'spec'; url: string; section?: string; checked: string }
  | { kind: 'source'; repo: string; path: string; revision: string; lines?: string; checked: string }
  | { kind: 'probe'; run: string; host?: string }
  | { kind: 'dataset'; name: string; url?: string; version?: string; retrieved: string }
  | { kind: 'vendor-doc'; url: string; retrieved: string }
  | { kind: 'article'; url: string; retrieved: string };

/** Collector-generated research file header (research/conventions.md "Records"). */
export interface ResearchFile<R> {
  collector: string;
  revision: string;
  generated: string;
  records: R[];
}

/** Research review vocabulary (common.schema.json `review`). */
export type ResearchReview = 'draft' | 'cross-checked' | 'conflict' | 'approved' | 'rejected';

/** Reads a JSON file under the repository root. */
export function readResearchJson<T>(repoRoot: string, file: string): T {
  return JSON.parse(readFileSync(join(repoRoot, file), 'utf8')) as T;
}

/** Context a probe citation does not carry itself, taken from the probe file or the research record. */
export interface ProbeContext {
  os?: string;
  browser?: string;
  date?: string;
}

/** Converts one research citation into a record source. Probe runs keep their host; `context` fills os/browser/date. */
export function toRecordSource(c: ResearchCitation, context: ProbeContext = {}): RecordSource {
  let out: Record<string, unknown>;
  switch (c.kind) {
    case 'spec':
      out = { kind: 'spec', url: c.url, retrieved: c.checked };
      if (c.section !== undefined) out.ref = `section ${c.section}`;
      break;
    case 'source':
      out = {
        kind: 'source',
        ref: `${c.repo}@${c.revision}:${c.path}${c.lines === undefined ? '' : `#L${c.lines}`}`,
        retrieved: c.checked,
      };
      break;
    case 'probe':
      out = { kind: 'probe', run: c.run };
      if (c.host !== undefined) out.host = c.host;
      if (context.os !== undefined) out.os = context.os;
      if (context.browser !== undefined) out.browser = context.browser;
      if (context.date !== undefined) out.date = context.date;
      break;
    case 'dataset':
      out = {
        kind: 'dataset',
        name: c.version === undefined ? c.name : `${c.name} ${c.version}`,
        retrieved: c.retrieved,
      };
      if (c.url !== undefined) out.url = c.url;
      break;
    case 'vendor-doc':
    case 'article':
      out = { kind: c.kind, url: c.url, retrieved: c.retrieved };
      break;
  }
  return RecordSource.parse(out);
}

/** Converts a citation list, dropping exact duplicates while keeping order. */
export function toRecordSources(cs: readonly ResearchCitation[], context: ProbeContext = {}): RecordSource[] {
  const seen = new Set<string>();
  const out: RecordSource[] = [];
  for (const c of cs) {
    const s = toRecordSource(c, context);
    const key = JSON.stringify(s);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(s);
    }
  }
  return out;
}
