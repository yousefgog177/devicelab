/**
 * The capability matrix as a readable page (reports/capability-matrix/README.md). Everything here is derived from
 * the matrix; nothing machine-specific is added.
 *
 * With few profiles every profile x engine is a column. With more (the default limit is 12 columns) the profiles are
 * grouped by browser, one column per browser x engine, and a cell gives the status when every profile in the group
 * has the same one, else the count at each status.
 */
import { REPORT_STATUSES, type ReportStatus } from '@devicelab/schema';
import { byString } from '../util.js';
import {
  type CapabilityMatrix,
  MATRIX_COLLAPSED_PREFIXES,
  type MatrixCell,
  type MatrixEngine,
  type MatrixStatusCounts,
  type ReasonCount,
} from './matrix.js';

export interface MatrixMarkdownOptions {
  /** Above this many profile x engine columns, profiles are grouped by browser. Default 12. */
  maxColumns?: number;
}

interface Column {
  engine: MatrixEngine;
  label: string;
  profiles: string[];
}

interface Row {
  label: string;
  fields: string[];
}

const STATUS_HEADERS = REPORT_STATUSES.join(' | ');
const STATUS_RULE = REPORT_STATUSES.map(() => '---:').join('|');
const reasonsText = (r: readonly ReasonCount[]) =>
  r.length ? r.map((x) => `\`${x.code}\` (${x.count})`).join(', ') : '-';
const countsCells = (c: MatrixStatusCounts) => REPORT_STATUSES.map((s) => String(c[s])).join(' | ');

function columns(matrix: CapabilityMatrix, maxColumns: number): { columns: Column[]; grouped: boolean } {
  const perProfile = matrix.engines.reduce((n, e) => n + e.profiles, 0);
  const grouped = perProfile > maxColumns;
  const out: Column[] = [];
  const browsers = [...new Set(matrix.profiles.map((p) => p.browser))].sort(byString);
  for (const engine of matrix.engines) {
    const withEngine = matrix.profiles.filter((p) => p.engines.includes(engine.id));
    if (!grouped) {
      for (const p of withEngine) out.push({ engine, label: `${p.id}<br>${engine.label}`, profiles: [p.id] });
      continue;
    }
    for (const b of browsers) {
      const ids = withEngine.filter((p) => p.browser === b).map((p) => p.id);
      if (ids.length) out.push({ engine, label: `${b} (${ids.length})<br>${engine.label}`, profiles: ids });
    }
  }
  return { columns: out, grouped };
}

/** Rows of an area: one per field, with the collapsed families (`gpu.webgl.params.*`) as one row each. */
function rows(fields: readonly string[]): Row[] {
  const out: Row[] = [];
  const families = new Map<string, Row>();
  for (const f of fields) {
    const prefix = MATRIX_COLLAPSED_PREFIXES.find((p) => f.startsWith(`${p}.`));
    if (prefix === undefined) {
      out.push({ label: `\`${f}\``, fields: [f] });
      continue;
    }
    let row = families.get(prefix);
    if (!row) {
      row = { label: '', fields: [] };
      families.set(prefix, row);
      out.push(row);
    }
    row.fields.push(f);
  }
  for (const [prefix, row] of families) {
    row.label = row.fields.length === 1 ? `\`${row.fields[0]}\`` : `\`${prefix}.*\` (${row.fields.length} fields)`;
  }
  return out;
}

function cellsOf(matrix: CapabilityMatrix, row: Row, col: Column): { cells: MatrixCell[]; missing: number } {
  const cells: MatrixCell[] = [];
  let missing = 0;
  for (const f of row.fields) {
    const byProfile = matrix.fields[f]?.cells[col.engine.id];
    for (const p of col.profiles) {
      const c = byProfile?.[p];
      if (c) cells.push(c);
      else missing++;
    }
  }
  return { cells, missing };
}

function cellText(cells: readonly MatrixCell[], missing: number): string {
  if (cells.length === 0) return '-';
  const counts = new Map<ReportStatus, number>();
  for (const c of cells) counts.set(c.status, (counts.get(c.status) ?? 0) + 1);
  if (counts.size === 1 && missing === 0) return cells[0]?.status ?? '-';
  const parts = REPORT_STATUSES.filter((s) => counts.has(s)).map((s) => `${s} ${counts.get(s)}`);
  if (missing) parts.push(`not reported ${missing}`);
  return parts.join(', ');
}

/** Reason codes of a row's `approximate` and `unsupported` cells, per engine. */
function rowReasons(matrix: CapabilityMatrix, row: Row): string {
  const parts: string[] = [];
  for (const e of matrix.engines) {
    const codes = new Set<string>();
    for (const f of row.fields) {
      for (const c of Object.values(matrix.fields[f]?.cells[e.id] ?? {})) {
        if (c.status === 'approximate' || c.status === 'unsupported') codes.add(c.reason ?? 'no reason code');
      }
    }
    if (codes.size) parts.push(`${e.label}: ${[...codes].sort(byString).join(', ')}`);
  }
  return parts.length ? parts.join('; ') : '-';
}

const escapeCell = (s: string) => s.replaceAll('|', '\\|');

/**
 * The warning on planned (dry-run) columns, in Markdown: reports/capability-matrix/README.md and the dashboard show
 * the same words.
 */
export function matrixPlannedNote(labels: readonly string[]): string {
  return `**${labels.join(' and ')}: planned, not verified.** These columns come from dry runs: no browser was started and nothing was read back. They show what the launch plan expects (the entry's \`expected\` status). In the applied report itself every planned \`exact\` entry is \`approximate\` with reason \`no-evidence\` until a session reads it back (ADR 0010 §2). A planned \`exact\` is a claim about the mechanism, not a measurement.`;
}

export function matrixMarkdown(matrix: CapabilityMatrix, options: MatrixMarkdownOptions = {}): string {
  const out: string[] = [];
  const { columns: cols, grouped } = columns(matrix, options.maxColumns ?? 12);
  const planned = matrix.engines.filter((e) => !e.verified);
  const sessions = matrix.engines.filter((e) => e.verified);

  out.push('# Capability matrix');
  out.push('');
  out.push(
    `Generated ${matrix.generated} by \`devicelab report matrix\` (\`capabilityMatrix\` in \`packages/validate\`). For each profile and engine: which report fields devicelab delivers and at what status, with the reason codes behind every \`approximate\` and \`unsupported\` cell. ${matrix.profiles.length} profiles (every composed profile except the base profiles), ${Object.keys(matrix.fields).length} report fields in ${matrix.areas.length} areas.`,
  );
  out.push('');
  if (planned.length) {
    out.push(`> ${matrixPlannedNote(planned.map((e) => e.label))}`);
    out.push('');
  }
  out.push('## How to read this');
  out.push('');
  out.push(
    'Statuses (docs/adr/0010-applied-report-statuses-mechanisms-evidence.md, highest first): **exact** (the page observes the profile value, delivered by a mechanism that backs it), **close** (within a measured bound), **reported** (the page reads the profile value, but what executes does not deliver or enforce it), **approximate** (present but different, or not verified), **simulated** (an opt-in test double), **unsupported** (nothing applies).',
  );
  out.push('');
  out.push('Engines:');
  out.push('');
  for (const e of matrix.engines) {
    out.push(
      `- **${e.label}** (${e.profiles} profiles; ${e.browsers.length > 4 ? `${e.browsers.length} browser versions` : e.browsers.join(', ')}): ${e.note}`,
    );
  }
  if (sessions.every((e) => e.kind !== 'full')) {
    out.push(
      '- **full (session)**: not included. No real-browser reports were given, so no full-mode status in this matrix has been verified. `devicelab report matrix --executable-path <browser>` or `--reports <dir>` adds them.',
    );
  }
  out.push('');
  out.push(
    'Fields that an engine does not report for a profile have no cell (`-`, or "not reported" in a group). Lite reports its own engine areas (`area.*`, `surface.*`) and full mode reports browser identity, GPU sub-fields and performance shaping that lite does not, so the engines cover different field sets. The evidence store is not consulted yet: each cell has the status its applied report gives.',
  );
  const hashNotes = matrix.notes.filter((n) => n.includes('profile hash'));
  if (hashNotes.length) {
    out.push('');
    out.push('Profile versions:');
    out.push('');
    for (const n of hashNotes) out.push(`- ${n}`);
  }
  out.push('');

  // Summaries per engine.
  out.push('## Summary per engine');
  for (const e of matrix.engines) {
    const s = matrix.summary[e.id];
    if (!s) continue;
    out.push('');
    out.push(`### ${e.label}`);
    out.push('');
    out.push(
      `${s.profiles} profiles, ${s.cells} cells (field x profile). Top reason codes: ${reasonsText(s.reasons)}.${
        e.verified
          ? ''
          : ` Planned, not verified: the table counts the expected statuses; the planned reports themselves give ${REPORT_STATUSES.filter(
              (st) => s.reportCounts[st] > 0,
            )
              .map((st) => `${st} ${s.reportCounts[st]}`)
              .join(', ')}.`
      }`,
    );
    out.push('');
    out.push(`| Area | Fields reported | ${STATUS_HEADERS} | Top reason codes |`);
    out.push(`|---|---:|${STATUS_RULE}|---|`);
    for (const a of matrix.areas) {
      const x = a.summary[e.id];
      if (!x) continue;
      out.push(
        `| ${a.label} | ${x.fieldsReported}/${a.fields.length} | ${countsCells(x.counts)} | ${reasonsText(x.reasons)} |`,
      );
    }
    out.push(`| **All areas** | | ${countsCells(s.counts)} | ${reasonsText(s.reasons)} |`);
    out.push('');
    out.push('<details><summary>Per profile</summary>');
    out.push('');
    out.push(`| Profile | Cells | ${STATUS_HEADERS} |`);
    out.push(`|---|---:|${STATUS_RULE}|`);
    for (const [id, p] of Object.entries(s.byProfile)) out.push(`| ${id} | ${p.cells} | ${countsCells(p.counts)} |`);
    out.push('');
    out.push('</details>');
  }
  out.push('');

  // Areas.
  out.push('## Areas');
  out.push('');
  out.push(
    grouped
      ? 'Profiles are grouped by browser: one column per browser x engine, with the number of profiles in the group. A cell gives the status when every profile in the group has the same one, else the number of cells at each status. Families of near-identical fields (WebGL parameters, GPU feature status, predicted GPU metrics) are one row; their counts are field x profile cells. The profiles in each group are listed at the end.'
      : 'One column per profile x engine. Families of near-identical fields (WebGL parameters, GPU feature status, predicted GPU metrics) are one row, with the count of fields at each status when they differ.',
  );
  for (const a of matrix.areas) {
    out.push('');
    out.push(`### ${a.label}`);
    out.push('');
    for (const e of matrix.engines) {
      const x = a.summary[e.id];
      if (!x) continue;
      const counts = REPORT_STATUSES.filter((st) => x.counts[st] > 0).map((st) => `${st} ${x.counts[st]}`);
      out.push(
        `- ${e.label}: ${x.cells ? counts.join(', ') : 'no cells'}${x.reasons.length ? `; reasons ${reasonsText(x.reasons)}` : ''}${x.fieldsNotReported.length ? `; ${x.fieldsNotReported.length} of ${a.fields.length} fields not reported` : ''}`,
      );
    }
    out.push('');
    out.push(`| Field | ${cols.map((c) => c.label).join(' | ')} | Reason codes |`);
    out.push(`|---|${cols.map(() => '---').join('|')}|---|`);
    for (const row of rows(a.fields)) {
      const cells = cols.map((c) => {
        const { cells: cs, missing } = cellsOf(matrix, row, c);
        return cellText(cs, missing);
      });
      out.push(`| ${escapeCell(row.label)} | ${cells.join(' | ')} | ${escapeCell(rowReasons(matrix, row))} |`);
    }
  }

  if (grouped) {
    out.push('');
    out.push('## Profiles by browser');
    out.push('');
    const browsers = [...new Set(matrix.profiles.map((p) => p.browser))].sort(byString);
    for (const b of browsers) {
      const ids = matrix.profiles.filter((p) => p.browser === b);
      out.push(`- **${b}** (${ids.length}): ${ids.map((p) => p.id).join(', ')}`);
    }
  }
  out.push('');
  out.push('## Files');
  out.push('');
  out.push(
    '- `capability-matrix.json`: engines, profiles, areas with their per-engine status counts and top reason codes, the per-engine and per-profile summaries, and every field with its area and the engines that report it.',
  );
  out.push(
    '- `profiles/<profile>.json`: the cells of one profile, per engine and field: the status shown, the report status where it differs (planned reports), the reason code, the mechanism and the basis.',
  );
  out.push('');
  return out.join('\n');
}
