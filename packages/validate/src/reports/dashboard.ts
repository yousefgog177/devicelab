/**
 * The validation dashboard (PLAN.md M4 "dashboard and capability matrix"; plans/08 "Dashboard"; plans/05 "the parity
 * dashboard shows the progress week by week"): a static site generated from the JSON reports under `reports/` (the
 * parity runs, the accuracy reports, the capability matrix and the web-platform-tests report), and a history of their
 * headline numbers.
 *
 * - `readDashboardInput(dir)` reads whatever reports are present; a missing report is shown as missing, never as 0.
 * - `historyEntry` / `appendHistory` / `historyJson`: one compact line per regeneration in `reports/history.json`
 *   (date, git commit when known, headline numbers per report). An entry with the same date and commit as the last
 *   one replaces it, so regenerating twice on one commit does not add a point.
 * - `dashboardPages` renders `index.html` (overview and trend) and one `profile-<id>.html` per profile: plain HTML and
 *   CSS, no external assets, and a few lines of inline script that sort tables. Every number links to the JSON file
 *   it comes from (the link's title names the field), and what is partial or not measured is stated in the words of
 *   the report READMEs.
 * - `generateDashboard(dir, options)` does all of it and writes `<dir>/dashboard/` and `<dir>/history.json`.
 *
 * Nothing is added that the reports do not carry: no machine names, user names or paths (the reports are checked
 * before they are written, and `options.transform` lets the caller check the input again).
 */
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AccuracyProfileReport } from './accuracy.js';
import { ACCURACY_NOT_MEASURED, PARITY_BAR_STATUSES_TEXT, PARITY_NOT_MEASURED } from './markdown.js';
import type {
  CapabilityMatrix,
  MatrixEngineId,
  MatrixStatusCounts,
  ProfileMatrixDocument,
  ReasonCount,
} from './matrix.js';
import { matrixPlannedNote } from './matrix-markdown.js';
import type { EngineParityReport, ParityWptInput } from './parity.js';

// ---------------------------------------------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------------------------------------------

/** A report document and the file it was read from, relative to the reports directory (`/` separators). */
export interface DashboardSource<T> {
  file: string;
  doc: T;
}

/** One parity run directory (`reports/parity/<label>/`): its `run.json` and its per-profile reports. */
export interface DashboardParityRun {
  label: string;
  description: string;
  generated: string;
  /** The run's `run.json`. */
  file: string;
  failed: { id: string; error: string }[];
  reports: DashboardSource<EngineParityReport>[];
}

/** The capability-matrix index file (`capability-matrix.json`: the matrix without its cells). */
export type DashboardMatrixIndex = Omit<CapabilityMatrix, 'fields'> & {
  fields: Record<string, { area: string; engines: MatrixEngineId[] }>;
};

/** The web-platform-tests report as the dashboard reads it (`reports/wpt/wpt-report.json`). */
export type DashboardWptInput = ParityWptInput & {
  summary: ParityWptInput['summary'] & {
    directories: readonly { directory: string; compared: number; agree: number; agreement?: number | null }[];
  };
};

export interface DashboardInput {
  parity: DashboardParityRun[];
  accuracy: DashboardSource<AccuracyProfileReport>[];
  matrix: DashboardSource<DashboardMatrixIndex> | null;
  matrixProfiles: DashboardSource<ProfileMatrixDocument>[];
  wpt: DashboardSource<DashboardWptInput> | null;
}

const isMissing = (e: unknown) => (e as { code?: string } | null)?.code === 'ENOENT';

async function readJsonFile(root: string, rel: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path.join(root, ...rel.split('/')), 'utf8');
  } catch (e) {
    if (isMissing(e)) return undefined;
    throw e;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${rel} is not valid JSON`);
  }
}

async function list(root: string, rel: string, dirs: boolean): Promise<string[]> {
  try {
    const entries = await readdir(path.join(root, ...rel.split('/')), { withFileTypes: true });
    return entries
      .filter((d) => (dirs ? d.isDirectory() : d.isFile() && d.name.endsWith('.json')))
      .map((d) => d.name)
      .sort();
  } catch (e) {
    if (isMissing(e)) return [];
    throw e;
  }
}

const kindOf = (v: unknown) => (typeof v === 'object' && v !== null ? (v as { kind?: unknown }).kind : undefined);

/** Reads the reports under `root` (a `reports/` directory). Reports that are not there are left out. */
export async function readDashboardInput(root: string): Promise<DashboardInput> {
  const parity: DashboardParityRun[] = [];
  for (const dir of await list(root, 'parity', true)) {
    const runFile = `parity/${dir}/run.json`;
    const run = (await readJsonFile(root, runFile)) as
      | { label?: string; description?: string; generated?: string; failed?: { id: string; error: string }[] }
      | undefined;
    if (!run) continue;
    const reports: DashboardSource<EngineParityReport>[] = [];
    for (const f of await list(root, `parity/${dir}`, false)) {
      if (f === 'run.json') continue;
      const file = `parity/${dir}/${f}`;
      const doc = await readJsonFile(root, file);
      if (kindOf(doc) === 'devicelab-parity-report') reports.push({ file, doc: doc as EngineParityReport });
    }
    parity.push({
      label: run.label ?? dir,
      description: run.description ?? '',
      generated: run.generated ?? '',
      file: runFile,
      failed: run.failed ?? [],
      reports,
    });
  }

  const accuracy: DashboardSource<AccuracyProfileReport>[] = [];
  for (const f of await list(root, 'accuracy', false)) {
    const file = `accuracy/${f}`;
    const doc = await readJsonFile(root, file);
    if (kindOf(doc) === 'devicelab-accuracy-report') accuracy.push({ file, doc: doc as AccuracyProfileReport });
  }

  const matrixFile = 'capability-matrix/capability-matrix.json';
  const matrixDoc = await readJsonFile(root, matrixFile);
  const matrix =
    kindOf(matrixDoc) === 'devicelab-capability-matrix'
      ? { file: matrixFile, doc: matrixDoc as DashboardMatrixIndex }
      : null;
  const matrixProfiles: DashboardSource<ProfileMatrixDocument>[] = [];
  for (const f of await list(root, 'capability-matrix/profiles', false)) {
    const file = `capability-matrix/profiles/${f}`;
    const doc = await readJsonFile(root, file);
    if (kindOf(doc) === 'devicelab-capability-matrix-profile')
      matrixProfiles.push({ file, doc: doc as ProfileMatrixDocument });
  }

  const wptFile = 'wpt/wpt-report.json';
  const wptDoc = await readJsonFile(root, wptFile);
  const wpt = kindOf(wptDoc) === 'devicelab-wpt-report' ? { file: wptFile, doc: wptDoc as DashboardWptInput } : null;

  return { parity, accuracy, matrix, matrixProfiles, wpt };
}

// ---------------------------------------------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------------------------------------------

export interface HistoryParityRun {
  profiles: number;
  /** Mean, lowest and highest partial score P over the run's profiles (an indicator, never the published score). */
  partialMean: number | null;
  partialMin: number | null;
  partialMax: number | null;
  checks: number;
  failed: number;
  /** The most parity-bar conditions any profile of the run meets, of `barTotal`. */
  barMetMax: number;
  barTotal: number;
}

export interface HistoryAccuracyEvaluation {
  profiles: number;
  partialMean: number | null;
  partialMin: number | null;
  checks: number;
  failed: number;
}

export interface HistoryEntry {
  /** Date of the regeneration (`YYYY-MM-DD`). */
  date: string;
  /** The git commit checked out when the dashboard was regenerated (short hash), or null when unknown. */
  commit: string | null;
  /** Per parity run label. */
  parity: Record<string, HistoryParityRun>;
  accuracy: {
    profiles: number;
    scored: number;
    noEvidence: number;
    evaluations: Record<string, HistoryAccuracyEvaluation>;
  } | null;
  wpt: {
    generated: string;
    revision: string | null;
    profile: string;
    testsCompared: number;
    subtests: number;
    agree: number;
    agreement: number | null;
  } | null;
  matrix: {
    generated: string;
    profiles: number;
    engines: Record<string, { profiles: number; cells: number } & MatrixStatusCounts>;
  } | null;
}

export interface ReportHistory {
  kind: 'devicelab-report-history';
  schemaVersion: '1';
  description: string;
  entries: HistoryEntry[];
}

export const HISTORY_DESCRIPTION =
  'Headline numbers of the reports under reports/, one entry per dashboard regeneration (devicelab report dashboard). Partial scores are indicators over the measured areas only, never published scores; null means not measured. An entry with the same date and commit as the last one replaces it.';

const r2 = (x: number) => Math.round(x * 100) / 100;
const r4 = (x: number) => Math.round(x * 10000) / 10000;
const mean = (xs: readonly number[]) => (xs.length ? r2(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
const min = (xs: readonly number[]) => (xs.length ? Math.min(...xs) : null);
const max = (xs: readonly number[]) => (xs.length ? Math.max(...xs) : null);
const nums = (xs: readonly (number | null | undefined)[]) =>
  xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));

/** The headline numbers of the reports in `input`. */
export function historyEntry(input: DashboardInput, at: { date: string; commit: string | null }): HistoryEntry {
  const parity: Record<string, HistoryParityRun> = {};
  for (const run of input.parity) {
    const docs = run.reports.map((r) => r.doc);
    const partials = nums(docs.map((d) => d.partialScore));
    parity[run.label] = {
      profiles: docs.length,
      partialMean: mean(partials),
      partialMin: min(partials),
      partialMax: max(partials),
      checks: docs.reduce((a, d) => a + d.totals.checks, 0),
      failed: docs.reduce((a, d) => a + d.totals.failed, 0),
      barMetMax: max(docs.map((d) => d.bar.met)) ?? 0,
      barTotal: max(docs.map((d) => d.bar.total)) ?? 0,
    };
  }

  let accuracy: HistoryEntry['accuracy'] = null;
  if (input.accuracy.length) {
    const docs = input.accuracy.map((a) => a.doc);
    const evaluations: Record<string, HistoryAccuracyEvaluation> = {};
    const ids = [...new Set(docs.flatMap((d) => d.evaluations.map((e) => e.id)))].sort();
    for (const id of ids) {
      const evs = docs.flatMap((d) => d.evaluations.filter((e) => e.id === id));
      const partials = nums(evs.map((e) => e.partialScore));
      evaluations[id] = {
        profiles: evs.length,
        partialMean: mean(partials),
        partialMin: min(partials),
        checks: evs.reduce((a, e) => a + e.totals.checks, 0),
        failed: evs.reduce((a, e) => a + e.totals.failed, 0),
      };
    }
    const scored = docs.filter((d) => d.status === 'scored').length;
    accuracy = { profiles: docs.length, scored, noEvidence: docs.length - scored, evaluations };
  }

  let wpt: HistoryEntry['wpt'] = null;
  if (input.wpt) {
    const w = input.wpt.doc;
    wpt = {
      generated: w.generated,
      revision: w.wpt?.revision ?? null,
      profile: w.profile,
      testsCompared: w.summary.tests.compared,
      subtests: w.summary.rows.compared,
      agree: w.summary.rows.agree,
      agreement: typeof w.summary.agreement === 'number' ? r4(w.summary.agreement) : null,
    };
  }

  let matrix: HistoryEntry['matrix'] = null;
  if (input.matrix) {
    const m = input.matrix.doc;
    const engines: Record<string, { profiles: number; cells: number } & MatrixStatusCounts> = {};
    for (const e of m.engines) {
      const s = m.summary[e.id];
      if (s) engines[e.id] = { profiles: s.profiles, cells: s.cells, ...s.counts };
    }
    matrix = { generated: m.generated, profiles: m.profiles.length, engines };
  }

  return { date: at.date, commit: at.commit, parity, accuracy, wpt, matrix };
}

/** A new history with `entry` appended, or replacing the last entry when it has the same date and commit. */
export function appendHistory(history: ReportHistory | null, entry: HistoryEntry): ReportHistory {
  const entries = [...(history?.entries ?? [])];
  const last = entries.at(-1);
  if (last && last.date === entry.date && last.commit === entry.commit) entries.pop();
  entries.push(entry);
  return { kind: 'devicelab-report-history', schemaVersion: '1', description: HISTORY_DESCRIPTION, entries };
}

/** Parses `reports/history.json`; throws on a file of another kind. */
export function parseHistory(text: string): ReportHistory {
  const doc = JSON.parse(text) as ReportHistory;
  if (doc.kind !== 'devicelab-report-history' || !Array.isArray(doc.entries))
    throw new Error('history.json is not a devicelab-report-history document');
  return doc;
}

/** The history file's text: one compact line per entry, so each regeneration adds one line to the diff. */
export function historyJson(history: ReportHistory): string {
  const head = `{\n  "kind": ${JSON.stringify(history.kind)},\n  "schemaVersion": ${JSON.stringify(history.schemaVersion)},\n  "description": ${JSON.stringify(history.description)},\n  "entries": [`;
  const lines = history.entries.map((e) => `    ${JSON.stringify(e)}`);
  return `${head}${lines.length ? `\n${lines.join(',\n')}\n  ` : ''}]\n}\n`;
}

// ---------------------------------------------------------------------------------------------------------------
// HTML helpers
// ---------------------------------------------------------------------------------------------------------------

const esc = (s: unknown) =>
  String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** Inline Markdown of the report READMEs (`code` and **bold**) as HTML. */
const md = (s: string) =>
  esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

const pct = (x: number | null | undefined) =>
  x === null || x === undefined || !Number.isFinite(x) ? null : `${(100 * x).toFixed(1)}%`;
const fixed2 = (x: number | null | undefined) =>
  x === null || x === undefined || !Number.isFinite(x) ? null : x.toFixed(2);

/** A number linking to the JSON file it comes from; the title names the field. Pages sit in `reports/dashboard/`. */
const n = (text: string | number, file: string, field: string) =>
  `<a class="n" href="../${esc(file)}" title="${esc(field)}">${esc(text)}</a>`;

/** A table cell; `v` is the value the column sorts by. */
const td = (html: string, v?: number | string | null, cls?: string) =>
  `<td${v === undefined ? '' : ` data-v="${esc(v ?? '')}"`}${cls ? ` class="${cls}"` : ''}>${html}</td>`;

const NOT_MEASURED = '<span class="nm">not measured</span>';

function table(
  headers: readonly string[],
  rows: readonly string[],
  options: { sortable?: boolean; cls?: string } = {},
) {
  const cls = [options.sortable === false ? '' : 'sortable', options.cls ?? ''].filter(Boolean).join(' ');
  return `<div class="scroll"><table${cls ? ` class="${cls}"` : ''}><thead><tr>${headers.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.join('\n') : `<tr><td colspan="${headers.length}" class="nm">none</td></tr>`}</tbody></table></div>`;
}

const tr = (cells: readonly string[]) => `<tr>${cells.join('')}</tr>`;

const STATUS_LABEL: Record<string, string> = {
  met: 'met',
  unmet: 'unmet',
  'not-measurable': 'not measurable',
  'not-measured': 'not measured',
};
const pill = (status: string, text?: string) =>
  `<span class="pill s-${esc(status)}">${esc(text ?? STATUS_LABEL[status] ?? status)}</span>`;

const short = (v: unknown, cap = 120) => {
  if (v === undefined) return '';
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > cap ? `${s.slice(0, cap - 1)}…` : s;
};

const pageFile = (id: string) => `profile-${id.replace(/[^A-Za-z0-9._-]/g, '_')}.html`;

const PARITY_AREA_LABEL: Record<string, string> = {
  'platform-surface': 'Platform surface',
  'profile-values': 'Profile values',
  'css-layout': 'CSS and layout',
  rendering: 'Rendering',
  'events-timing': 'Events and timing',
  'networking-storage': 'Networking and storage',
  'media-devices': 'Media and devices',
  'developer-experience': 'Developer experience (report parity)',
};
const areaLabel = (a: string) => PARITY_AREA_LABEL[a] ?? a;

/** Shown at the top of every page: the wording of reports/README.md. */
export const DASHBOARD_PUBLISHABLE_NOTE =
  'Neither score is publishable yet: most areas have no input, and each summary says which areas are measured, on what, and which are not.';

const STATUSES = ['exact', 'close', 'reported', 'approximate', 'simulated', 'unsupported'] as const;

const CSS = `
:root{color-scheme:light dark;--bg:#fff;--fg:#0b0b0b;--muted:#5c5c5c;--line:#e7e7e7;--axis:#c2c2c2;--panel:#f6f6f6;--link:#1f5fbf;--good:#0aac23;--warn:#fbb315;--crit:#dc3c3d;--note:#fff7e0}
@media (prefers-color-scheme:dark){:root{--bg:#191919;--fg:#ececec;--muted:#a8a8a8;--line:#303030;--axis:#474747;--panel:#222;--link:#8ab4f8;--note:#2b2618}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1440px;margin:0 auto;padding:16px 24px 48px}
h1{font-size:1.6em;margin:.4em 0 .2em}h2{font-size:1.3em;margin:1.6em 0 .4em;border-bottom:1px solid var(--line);padding-bottom:4px}h3{font-size:1.08em;margin:1.2em 0 .3em}
a{color:var(--link)}a.n{text-decoration:none;border-bottom:1px dotted var(--link)}a.n:hover{border-bottom-style:solid}
nav{display:flex;flex-wrap:wrap;gap:4px 16px;padding:8px 0;border-bottom:1px solid var(--line)}
.meta,.nm,.sub{color:var(--muted)}.nm{font-style:italic;white-space:nowrap}.sub{font-size:.88em}
td:first-child{white-space:nowrap}td code{white-space:nowrap}
.note{background:var(--note);border-left:4px solid var(--warn);padding:8px 12px;margin:10px 0}
.scroll{overflow-x:auto;margin:6px 0 12px}
table{border-collapse:collapse;font-variant-numeric:tabular-nums;min-width:40%}
th,td{border-bottom:1px solid var(--line);padding:4px 8px;text-align:left;vertical-align:top}
th{background:var(--panel);font-weight:600}td.nw{white-space:nowrap}
table.sortable th{cursor:pointer;user-select:none}table.sortable th:hover{text-decoration:underline}
th[aria-sort=ascending]::after{content:" \\25B2"}th[aria-sort=descending]::after{content:" \\25BC"}
td.wrap{max-width:520px}td.wrap code{white-space:normal;word-break:break-all}td code,li code,p code{font-size:.92em}
code{background:var(--panel);padding:0 3px;border-radius:3px}
.pill{display:inline-block;padding:0 6px;border-radius:9px;border:1px solid var(--axis);white-space:nowrap;font-size:.92em}
.pill::before{content:"";display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px;background:var(--axis)}
.s-met::before{background:var(--good)}.s-unmet::before{background:var(--crit)}.s-not-measurable::before{background:var(--warn)}
.spark{vertical-align:middle;color:var(--fg)}.spark polyline{fill:none;stroke:currentColor;stroke-width:2;stroke-linejoin:round;stroke-linecap:round}.spark line{stroke:var(--axis);stroke-width:1}
details{margin:6px 0}summary{cursor:pointer}
footer{margin-top:32px;color:var(--muted);font-size:.9em}
`;

const SORT_SCRIPT = `
for (const table of document.querySelectorAll('table.sortable')) {
  const heads = table.tHead ? [...table.tHead.rows[0].cells] : [];
  heads.forEach((th, i) => {
    th.tabIndex = 0;
    const sort = () => {
      const dir = th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending';
      for (const h of heads) h.removeAttribute('aria-sort');
      th.setAttribute('aria-sort', dir);
      const key = (row) => {
        const cell = row.cells[i];
        if (!cell) return '';
        const v = cell.dataset.v !== undefined ? cell.dataset.v : cell.textContent.trim();
        const x = Number(v);
        return v !== '' && Number.isFinite(x) ? x : v.toLowerCase();
      };
      const body = table.tBodies[0];
      const rows = [...body.rows].sort((a, b) => {
        const x = key(a), y = key(b);
        const c = typeof x === 'number' && typeof y === 'number' ? x - y
          : typeof x === 'number' ? -1 : typeof y === 'number' ? 1 : String(x).localeCompare(String(y));
        return dir === 'ascending' ? c : -c;
      });
      for (const r of rows) body.appendChild(r);
    };
    th.addEventListener('click', sort);
    th.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sort(); } });
  });
}
`;

function page(title: string, nav: string, body: string, options: DashboardOptions): string {
  const commit = options.commit ? `, commit <code>${esc(options.commit)}</code>` : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<main>
<nav>${nav}</nav>
<h1>${esc(title)}</h1>
<p class="meta">Generated ${esc(options.generated)} by <code>devicelab report dashboard</code> from the JSON reports in <code>reports/</code>${commit}. Every number links to the JSON file it comes from (hover for the field in it).</p>
<p class="note">${esc(DASHBOARD_PUBLISHABLE_NOTE)}</p>
${body}
<footer>Static page: no external assets. Regenerate with <code>devicelab report dashboard</code>.</footer>
</main>
<script>${SORT_SCRIPT}</script>
</body>
</html>
`;
}

// ---------------------------------------------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------------------------------------------

export interface DashboardOptions {
  /** Date the pages state (`YYYY-MM-DD`). */
  generated: string;
  /** Git commit (short hash) the reports were regenerated on, or null. */
  commit: string | null;
  /** The history the trend table shows (with this regeneration's entry, when it is recorded). */
  history: ReportHistory | null;
  /** Trend rows shown on the overview, newest first. Default 20. */
  trendRows?: number;
}

const barCountsText = (c: Record<string, number>, met: number, total: number) =>
  `${met}/${total} met; ${['unmet', 'not-measurable', 'not-measured']
    .filter((s) => c[s])
    .map((s) => `${c[s]} ${STATUS_LABEL[s]}`)
    .join(', ')}`;

function parityAreaCell(d: EngineParityReport, area: string, file: string): string {
  const i = d.areas.findIndex((a) => a.area === area);
  const a = d.areas[i];
  if (!a?.measured || a.score === null) return td(NOT_MEASURED, -1);
  const cov = a.coverage === null ? 'coverage unknown' : `coverage ${pct(a.coverage)}`;
  return td(
    `${n(pct(a.score) ?? '', file, `areas[${i}].score`)} (${n(a.passed, file, `areas[${i}].passed`)}/${n(a.checks, file, `areas[${i}].checks`)})<br><span class="sub">${a.coverage === null ? cov : n(cov, file, `areas[${i}].coverage`)}</span>`,
    a.score,
    'nw',
  );
}

function parityOverview(input: DashboardInput): string {
  const out: string[] = ['<h2 id="parity">Parity: lite mode against full mode</h2>'];
  if (!input.parity.length) {
    out.push(`<p class="nm">No parity report in <code>reports/parity/</code>.</p>`);
    return out.join('\n');
  }
  out.push(
    `<p>Score definitions: docs/adr/0006-parity-score-and-parity-bar.md and plans/08 "The parity score". Summary: <a href="../parity/README.md">parity/README.md</a>.</p>`,
  );
  out.push(`<p class="note">${md(PARITY_NOT_MEASURED)}</p>`);
  for (const run of input.parity) {
    out.push(`<h3 id="parity-${esc(run.label)}">Run <code>${esc(run.label)}</code></h3>`);
    out.push(
      `<p>${esc(run.description)} Generated ${run.generated ? n(run.generated, run.file, 'generated') : 'on an unknown date'}.${run.failed.length ? ` ${n(run.failed.length, run.file, 'failed')} profiles could not be compared: ${run.failed.map((f) => `<code>${esc(f.id)}</code> (${esc(f.error)})`).join('; ')}.` : ''}</p>`,
    );
    const rows = run.reports.map(({ file, doc: d }) => {
      const measured = d.areas.filter((a) => a.measured).length;
      return tr([
        td(`<a href="${esc(pageFile(d.profile.id))}">${esc(d.profile.id)}</a>`, d.profile.id),
        td(
          d.partialScore === null ? NOT_MEASURED : n(fixed2(d.partialScore) ?? '', file, 'partialScore'),
          d.partialScore ?? -1,
        ),
        td(`${n(measured, file, 'areas[].measured')} of ${n(d.areas.length, file, 'areas')}`, measured),
        parityAreaCell(d, 'platform-surface', file),
        parityAreaCell(d, 'profile-values', file),
        parityAreaCell(d, 'developer-experience', file),
        td(d.score === null ? `null (${esc(d.status)})` : n(fixed2(d.score) ?? '', file, 'score'), d.score ?? -1, 'nw'),
        td(
          `${n(d.totals.checks, file, 'totals.checks')} (${n(d.totals.failed, file, 'totals.failed')})`,
          d.totals.checks,
        ),
        td(n(d.totals.excluded, file, 'totals.excluded'), d.totals.excluded),
        td(
          `${n(`${d.bar.met}/${d.bar.total} met`, file, 'bar.met')}<br><span class="sub">${esc(barCountsText(d.bar.counts, d.bar.met, d.bar.total).replace(/^[^;]*; /, ''))}</span>`,
          d.bar.met,
        ),
      ]);
    });
    out.push(
      table(
        [
          'Profile',
          'Partial P (measured areas)',
          'Areas measured',
          'Platform surface (WPT)',
          'Profile values',
          'Report parity',
          'P(p)',
          'Checks (failed)',
          'Excluded',
          'Parity bar',
        ],
        rows,
      ),
    );
    const notMeasured = [...new Set(run.reports.flatMap((r) => r.doc.notMeasured))].filter((a) =>
      run.reports.every((r) => r.doc.notMeasured.includes(a)),
    );
    if (notMeasured.length)
      out.push(
        `<p class="meta">Areas with no input in every profile of this run (score null, not 0 or 100): ${notMeasured.map((a) => esc(areaLabel(a))).join(', ')}.</p>`,
      );
    out.push(parityBarOverview(run));
  }
  return out.join('\n');
}

function parityBarOverview(run: DashboardParityRun): string {
  const byNumber = new Map<
    number,
    { requirement: string; counts: Map<string, number>; values: Set<string>; file: string; index: number }
  >();
  for (const { file, doc } of run.reports) {
    doc.bar.conditions.forEach((c, index) => {
      const x = byNumber.get(c.number) ?? {
        requirement: c.requirement,
        counts: new Map<string, number>(),
        values: new Set<string>(),
        file,
        index,
      };
      x.counts.set(c.status, (x.counts.get(c.status) ?? 0) + 1);
      if (c.value !== null) x.values.add(typeof c.value === 'number' ? (pct(c.value) ?? '') : String(c.value));
      byNumber.set(c.number, x);
    });
  }
  const rows = [...byNumber.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([num, x]) =>
      tr([
        td(String(num), num),
        td(esc(x.requirement), undefined, 'wrap'),
        td(
          ['met', 'unmet', 'not-measurable', 'not-measured']
            .filter((s) => x.counts.get(s))
            .map((s) => `${pill(s)} ${n(x.counts.get(s) ?? 0, x.file, `bar.conditions[${x.index}].status`)}`)
            .join(' '),
          x.counts.get('met') ?? 0,
        ),
        td(x.values.size ? esc([...x.values].join('; ')) : '-', undefined, 'wrap'),
      ]),
    );
  return `<details open><summary>Parity bar over the ${run.reports.length} profiles of run <code>${esc(run.label)}</code> (ADR 6 §3)</summary>
<p class="meta">${md(PARITY_BAR_STATUSES_TEXT)}</p>
${table(['#', 'Condition', 'Status (profiles)', 'Values'], rows)}
<p class="meta">The status counts link to the first profile report of the run; each profile page lists its own conditions with their notes.</p>
</details>`;
}

function accuracyOverview(input: DashboardInput): string {
  const out: string[] = ['<h2 id="accuracy">Accuracy: profiles and devicelab sessions against real hardware</h2>'];
  if (!input.accuracy.length) {
    out.push(`<p class="nm">No accuracy report in <code>reports/accuracy/</code>.</p>`);
    return out.join('\n');
  }
  out.push(
    `<p>Score definitions: docs/adr/0005-accuracy-score-definition.md and plans/08 "The accuracy score". Summary: <a href="../accuracy/README.md">accuracy/README.md</a>.</p>`,
  );
  out.push(`<p class="note">${md(ACCURACY_NOT_MEASURED)}</p>`);
  const scored = input.accuracy.filter((a) => a.doc.status === 'scored');
  const areas = [
    ...new Set(
      scored.flatMap((a) => a.doc.evaluations.flatMap((e) => e.areas.filter((x) => x.measured).map((x) => x.area))),
    ),
  ];
  const rows: string[] = [];
  for (const { file, doc } of scored) {
    doc.evaluations.forEach((e, ei) => {
      rows.push(
        tr([
          td(`<a href="${esc(pageFile(doc.profile.id))}">${esc(doc.profile.id)}</a>`, doc.profile.id),
          td(esc(e.id), e.id),
          td(n(e.captures.length, file, `evaluations[${ei}].captures`), e.captures.length),
          ...areas.map((area) => {
            const ai = e.areas.findIndex((x) => x.area === area);
            const a = e.areas[ai];
            if (!a?.measured) return td(NOT_MEASURED, -1);
            return td(
              `${n(pct(a.score) ?? '', file, `evaluations[${ei}].areas[${ai}].score`)} (${n(a.passed, file, `evaluations[${ei}].areas[${ai}].passed`)}/${n(a.checks, file, `evaluations[${ei}].areas[${ai}].checks`)})`,
              a.score,
            );
          }),
          td(
            e.partialScore === null
              ? NOT_MEASURED
              : n(fixed2(e.partialScore) ?? '', file, `evaluations[${ei}].partialScore`),
            e.partialScore ?? -1,
          ),
          td(e.score === null ? `null (${esc(e.status)})` : n(fixed2(e.score) ?? '', file, `evaluations[${ei}].score`)),
          td(
            `${n(e.totals.checks, file, `evaluations[${ei}].totals.checks`)} (${n(e.totals.failed, file, `evaluations[${ei}].totals.failed`)})`,
            e.totals.checks,
          ),
        ]),
      );
    });
  }
  out.push(`<h3>Scored profiles (${scored.length} of ${input.accuracy.length})</h3>`);
  out.push(
    table(
      [
        'Profile',
        'Evaluation',
        'Captures',
        ...areas.map(esc),
        'Partial A (measured areas)',
        'A(p, e)',
        'Checks (failed)',
      ],
      rows,
    ),
  );
  const none = input.accuracy.filter((a) => a.doc.status !== 'scored');
  if (none.length) {
    const byReason = new Map<string, DashboardSource<AccuracyProfileReport>[]>();
    for (const a of none) {
      const k = a.doc.reason ?? 'no reason given';
      byReason.set(k, [...(byReason.get(k) ?? []), a]);
    }
    out.push(
      `<details><summary>No evidence: ${none.length} profiles are not scored (no real-hardware capture for them)</summary>${table(
        ['Reason', 'Profiles'],
        [...byReason.entries()].map(([reason, xs]) =>
          tr([
            td(esc(reason), undefined, 'wrap'),
            td(
              `${xs.length}: ${xs.map((x) => `<a href="${esc(pageFile(x.doc.profile.id))}">${esc(x.doc.profile.id)}</a>`).join(', ')}`,
              xs.length,
              'wrap',
            ),
          ]),
        ),
      )}</details>`,
    );
  }
  return out.join('\n');
}

/** The included directories of a WPT report with the rows of their subdirectories added up. */
function wptIncluded(w: DashboardWptInput): { directory: string; compared: number; agree: number }[] {
  const include = w.subset?.include?.length
    ? [...w.subset.include]
    : [...new Set(w.summary.directories.map((d) => d.directory.split('/')[0] ?? d.directory))];
  return include.map((inc) => {
    const ds = w.summary.directories.filter((d) => d.directory === inc || d.directory.startsWith(`${inc}/`));
    return {
      directory: inc,
      compared: ds.reduce((a, d) => a + d.compared, 0),
      agree: ds.reduce((a, d) => a + d.agree, 0),
    };
  });
}

function wptSection(input: DashboardInput, profileId?: string): string {
  const out: string[] = [];
  if (!input.wpt) {
    if (!profileId) {
      out.push('<h2 id="wpt">Web-platform-tests agreement</h2>');
      out.push(`<p class="nm">No WPT report in <code>reports/wpt/</code>.</p>`);
    }
    return out.join('\n');
  }
  const { file, doc: w } = input.wpt;
  if (profileId && w.profile !== profileId) return '';
  out.push(
    profileId
      ? '<h2 id="wpt">Web-platform-tests agreement</h2>'
      : '<h2 id="wpt">Web-platform-tests agreement: lite mode against full mode</h2>',
  );
  const protocol = w.protocol ?? { runsPerEngine: 1, retries: 0, fullModeStabilityRuns: 1 };
  const lite = w.engines.find((e) => e.engine === 'lite')?.label ?? 'unknown';
  const full = w.engines.find((e) => e.engine === 'full')?.label ?? 'unknown';
  out.push(
    `<p>From the WPT report (generated ${n(w.generated, file, 'generated')}; WPT <code>${esc(w.wpt?.revision ?? 'unknown')}</code>), profile <a href="${esc(pageFile(w.profile))}"><code>${esc(w.profile)}</code></a>; lite: ${esc(lite)}; full: ${esc(full)}. ${n(protocol.runsPerEngine, file, 'protocol.runsPerEngine')} run per engine, ${n(protocol.retries, file, 'protocol.retries')} retries, ${protocol.fullModeStabilityRuns === 1 ? 'no full-mode stability baseline' : `${n(protocol.fullModeStabilityRuns, file, 'protocol.fullModeStabilityRuns')} full-mode stability runs`}. ${n(w.summary.tests.compared, file, 'summary.tests.compared')} of ${n(w.summary.tests.discovered, file, 'summary.tests.discovered')} test files compared. Summary and what is not measured: <a href="../wpt/README.md">wpt/README.md</a>.</p>`,
  );
  out.push(
    `<p class="note">A small subset at a pinned revision, not the plans/05 L1 acceptance measurement or ADR 6 bar condition 2 yet.${protocol.runsPerEngine <= 1 && protocol.retries === 0 ? ' One run per engine: no retries and no flake baseline yet (plans/08 asks for 2 retries and 10 full-mode runs per new test).' : ''}${w.subset?.exclude?.length ? ` Left out of the run: tests whose id contains ${w.subset.exclude.map((x) => `<code>${esc(x)}</code>`).join(', ')}.` : ''}</p>`,
  );
  out.push(
    `<p>Overall agreement: <strong>${n(pct(w.summary.agreement) ?? 'none', file, 'summary.agreement')}</strong> (${n(w.summary.rows.agree, file, 'summary.rows.agree')} of ${n(w.summary.rows.compared, file, 'summary.rows.compared')} compared subtests).</p>`,
  );
  // Floors per included directory, from a parity report that carries this WPT report (ADR 6 condition 2).
  const parityWpt = input.parity
    .flatMap((run) => run.reports)
    .find((r) => r.doc.wpt && r.doc.wpt.profile === w.profile);
  const floors = new Map(parityWpt?.doc.wpt?.directories.map((d, i) => [d.directory, { d, i }]) ?? []);
  const rows = wptIncluded(w).map((d) => {
    const f = floors.get(d.directory);
    const agreement = d.compared ? d.agree / d.compared : null;
    const floor = f
      ? n(pct(f.d.floor) ?? '', parityWpt?.file ?? '', `wpt.directories[${f.i}].floor`)
      : '<span class="nm">no parity report</span>';
    const atFloor = f && agreement !== null ? (agreement >= f.d.floor ? pill('met', 'yes') : pill('unmet', 'no')) : '-';
    return tr([
      td(`<code>${esc(d.directory)}/</code>`, d.directory),
      td(n(d.compared, file, `summary.directories[${d.directory}*].compared`), d.compared),
      td(n(d.agree, file, `summary.directories[${d.directory}*].agree`), d.agree),
      td(
        agreement === null ? '-' : n(pct(agreement) ?? '', file, `summary.directories[${d.directory}*]`),
        agreement ?? -1,
      ),
      td(floor, f?.d.floor ?? -1),
      td(atFloor),
    ]);
  });
  out.push(
    table(['Included directory', 'Subtests', 'Agree', 'Agreement', 'Floor (ADR 6 condition 2)', 'At the floor'], rows),
  );
  if (parityWpt?.doc.wpt && parityWpt.doc.wpt.rows.compared !== w.summary.rows.compared)
    out.push(
      `<p class="note">The floors come from <a href="../${esc(parityWpt.file)}">${esc(parityWpt.file)}</a>, which used the WPT report generated ${esc(parityWpt.doc.wpt.generated)} (${esc(parityWpt.doc.wpt.rows.compared)} subtests); this WPT report has ${esc(w.summary.rows.compared)}. Regenerate the parity report to evaluate condition 2 on it.</p>`,
    );
  const sub = w.summary.directories.map((d, i) =>
    tr([
      td(`<code>${esc(d.directory)}</code>`, d.directory),
      td(n(d.compared, file, `summary.directories[${i}].compared`), d.compared),
      td(n(d.agree, file, `summary.directories[${i}].agree`), d.agree),
      td(
        d.compared ? n(pct(d.agree / d.compared) ?? '', file, `summary.directories[${i}].agreement`) : '-',
        d.compared ? d.agree / d.compared : -1,
      ),
    ]),
  );
  out.push(
    `<details><summary>Per directory as the report lists them (${w.summary.directories.length})</summary>${table(['Directory', 'Subtests', 'Agree', 'Agreement'], sub)}</details>`,
  );
  return out.join('\n');
}

const topReasons = (reasons: readonly ReasonCount[] | undefined, k = 3) =>
  reasons?.length
    ? reasons
        .slice(0, k)
        .map((r) => `<code>${esc(r.code)}</code> (${esc(r.count)})`)
        .join(', ')
    : '-';

function matrixOverview(input: DashboardInput): string {
  const out: string[] = ['<h2 id="matrix">Capability matrix</h2>'];
  if (!input.matrix) {
    out.push(`<p class="nm">No capability matrix in <code>reports/capability-matrix/</code>.</p>`);
    return out.join('\n');
  }
  const { file, doc: m } = input.matrix;
  out.push(
    `<p>Generated ${n(m.generated, file, 'generated')}: per profile and engine, which report fields devicelab delivers and at what status (docs/adr/0010-applied-report-statuses-mechanisms-evidence.md), ${n(m.profiles.length, file, 'profiles')} profiles, ${n(Object.keys(m.fields).length, file, 'fields')} report fields. Summary: <a href="../capability-matrix/README.md">capability-matrix/README.md</a>.</p>`,
  );
  const planned = m.engines.filter((e) => !e.verified);
  if (planned.length) out.push(`<p class="note">${md(matrixPlannedNote(planned.map((e) => e.label)))}</p>`);
  const rows = m.engines.map((e) => {
    const s = m.summary[e.id];
    return tr([
      td(`${esc(e.label)}${e.verified ? '' : ' <span class="nm">(planned, not verified)</span>'}`, e.label),
      td(s ? n(s.profiles, file, `summary.${e.id}.profiles`) : '-', s?.profiles ?? -1),
      td(s ? n(s.cells, file, `summary.${e.id}.cells`) : '-', s?.cells ?? -1),
      ...STATUSES.map((st) =>
        td(s ? n(s.counts[st] ?? 0, file, `summary.${e.id}.counts.${st}`) : '-', s?.counts[st] ?? -1),
      ),
      td(topReasons(s?.reasons), undefined, 'wrap'),
    ]);
  });
  out.push(table(['Engine', 'Profiles', 'Cells', ...STATUSES, 'Top reason codes'], rows));
  out.push(
    `<p class="meta">Cells are field x profile. Engines cover different field sets (lite reports its own engine areas, full mode reports browser identity and GPU sub-fields), so counts are not comparable across engines as shares of one set.</p>`,
  );
  return out.join('\n');
}

function trendSeries(entries: readonly HistoryEntry[]) {
  const series: { label: string; get: (e: HistoryEntry) => number | null; fmt: (x: number) => string }[] = [];
  const asPct = (x: number) => `${(100 * x).toFixed(1)}%`;
  const asNum = (x: number) => x.toFixed(2);
  if (entries.some((e) => e.wpt))
    series.push({ label: 'WPT agreement', get: (e) => e.wpt?.agreement ?? null, fmt: asPct });
  for (const run of [...new Set(entries.flatMap((e) => Object.keys(e.parity)))].sort())
    series.push({
      label: `Parity partial P, mean (run ${run})`,
      get: (e) => e.parity[run]?.partialMean ?? null,
      fmt: asNum,
    });
  for (const ev of [...new Set(entries.flatMap((e) => Object.keys(e.accuracy?.evaluations ?? {})))].sort())
    series.push({
      label: `Accuracy partial A, mean (${ev})`,
      get: (e) => e.accuracy?.evaluations[ev]?.partialMean ?? null,
      fmt: asNum,
    });
  for (const eng of [...new Set(entries.flatMap((e) => Object.keys(e.matrix?.engines ?? {})))].sort())
    series.push({
      label: `Matrix exact cells share (${eng})`,
      get: (e) => {
        const x = e.matrix?.engines[eng];
        return x?.cells ? x.exact / x.cells : null;
      },
      fmt: asPct,
    });
  return series;
}

/** An inline SVG sparkline of the points (oldest first); gaps (null) are skipped. */
export function sparkline(points: readonly (number | null)[], label: string): string {
  const w = 120;
  const h = 24;
  const pad = 3;
  const xs = points.map((v, i) => ({ v, i })).filter((p): p is { v: number; i: number } => p.v !== null);
  if (!xs.length) return '<span class="nm">no data</span>';
  const lo = Math.min(...xs.map((p) => p.v));
  const hi = Math.max(...xs.map((p) => p.v));
  const span = hi - lo || 1;
  const last = Math.max(points.length - 1, 1);
  const coord = (p: { v: number; i: number }) =>
    `${(pad + ((w - 2 * pad) * p.i) / last).toFixed(1)},${(h - pad - ((h - 2 * pad) * (p.v - lo)) / span).toFixed(1)}`;
  const end = xs.at(-1) as { v: number; i: number };
  const [ex, ey] = coord(end).split(',');
  return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}"><title>${esc(label)}</title><line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}"/>${xs.length > 1 ? `<polyline points="${xs.map(coord).join(' ')}"/>` : ''}<circle cx="${ex}" cy="${ey}" r="3" fill="currentColor"/></svg>`;
}

function trendSection(options: DashboardOptions): string {
  const out: string[] = ['<h2 id="trend">Trend</h2>'];
  const entries = options.history?.entries ?? [];
  if (!entries.length) {
    out.push(`<p class="nm">No history yet: <code>reports/history.json</code> gets one entry per regeneration.</p>`);
    return out.join('\n');
  }
  const H = 'history.json';
  out.push(
    `<p>From <a href="../history.json">history.json</a>: ${n(entries.length, H, 'entries')} regenerations, ${esc(entries[0]?.date)} to ${esc(entries.at(-1)?.date)}. Partial scores are indicators over the measured areas only, never published scores.</p>`,
  );
  const series = trendSeries(entries);
  const last = entries.length - 1;
  const seriesRows = series.map((s) => {
    const values = entries.map(s.get);
    const firstI = values.findIndex((v) => v !== null);
    let lastI = -1;
    values.forEach((v, i) => {
      if (v !== null) lastI = i;
    });
    const first = firstI >= 0 ? (values[firstI] as number) : null;
    const latest = lastI >= 0 ? (values[lastI] as number) : null;
    const change = first !== null && latest !== null && lastI > firstI ? latest - first : null;
    const sign = change === null ? '' : change > 0 ? '+' : change < 0 ? '−' : '±';
    return tr([
      td(esc(s.label), s.label),
      td(sparkline(values, `${s.label}: ${values.map((v) => (v === null ? 'none' : s.fmt(v))).join(', ')}`)),
      td(first === null ? '-' : n(s.fmt(first), H, `entries[${firstI}]`), first ?? -1),
      td(latest === null ? '-' : n(s.fmt(latest), H, `entries[${lastI}]`), latest ?? -1),
      td(change === null ? '-' : `${sign}${s.fmt(Math.abs(change))}`, change ?? 0),
      td(esc(values.filter((v) => v !== null).length), values.filter((v) => v !== null).length),
    ]);
  });
  out.push(table(['Series', 'Trend', 'First', 'Latest', 'Change', 'Points'], seriesRows));
  const shown = entries
    .map((e, i) => ({ e, i }))
    .reverse()
    .slice(0, options.trendRows ?? 20);
  const rows = shown.map(({ e, i }) =>
    tr([
      td(esc(e.date), e.date),
      td(e.commit ? `<code>${esc(e.commit)}</code>` : '<span class="nm">unknown</span>', e.commit ?? ''),
      ...series.map((s) => {
        const v = s.get(e);
        return td(v === null ? '<span class="nm">-</span>' : n(s.fmt(v), H, `entries[${i}]`), v ?? -1);
      }),
    ]),
  );
  out.push(
    `<details${last < 1 ? '' : ' open'}><summary>Per regeneration, newest first (${shown.length} of ${entries.length})</summary>${table(['Date', 'Commit', ...series.map((s) => esc(s.label))], rows)}</details>`,
  );
  return out.join('\n');
}

interface ProfileIndexRow {
  id: string;
  parity: { run: string; file: string; doc: EngineParityReport }[];
  accuracy: DashboardSource<AccuracyProfileReport> | null;
  matrix: DashboardSource<ProfileMatrixDocument> | null;
}

function profileIndex(input: DashboardInput): ProfileIndexRow[] {
  const rows = new Map<string, ProfileIndexRow>();
  const get = (id: string) => {
    let r = rows.get(id);
    if (!r) {
      r = { id, parity: [], accuracy: null, matrix: null };
      rows.set(id, r);
    }
    return r;
  };
  for (const run of input.parity)
    for (const r of run.reports) get(r.doc.profile.id).parity.push({ run: run.label, file: r.file, doc: r.doc });
  for (const a of input.accuracy) get(a.doc.profile.id).accuracy = a;
  for (const m of input.matrixProfiles) get(m.doc.profile.id).matrix = m;
  if (input.wpt) get(input.wpt.doc.profile);
  return [...rows.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function profilesOverview(input: DashboardInput, profiles: readonly ProfileIndexRow[]): string {
  const runs = input.parity.map((r) => r.label);
  const rows = profiles.map((p) => {
    const acc = p.accuracy;
    const accText = !acc
      ? '<span class="nm">no report</span>'
      : acc.doc.status !== 'scored'
        ? '<span class="nm">no evidence</span>'
        : acc.doc.evaluations
            .map((e, i) =>
              e.partialScore === null
                ? `${esc(e.id)} ${NOT_MEASURED}`
                : `${esc(e.id)} ${n(fixed2(e.partialScore) ?? '', acc.file, `evaluations[${i}].partialScore`)}`,
            )
            .join('<br>');
    const engines = p.matrix ? Object.keys(p.matrix.doc.engines) : [];
    return tr([
      td(`<a href="${esc(pageFile(p.id))}">${esc(p.id)}</a>`, p.id),
      ...runs.map((run) => {
        const r = p.parity.find((x) => x.run === run);
        return r
          ? td(
              r.doc.partialScore === null ? NOT_MEASURED : n(fixed2(r.doc.partialScore) ?? '', r.file, 'partialScore'),
              r.doc.partialScore ?? -1,
            )
          : td('<span class="nm">-</span>', -2);
      }),
      td(accText, acc?.doc.status === 'scored' ? (acc.doc.evaluations[0]?.partialScore ?? -1) : -2),
      td(engines.length ? esc(engines.join(', ')) : '<span class="nm">-</span>', engines.length),
      td(input.wpt?.doc.profile === p.id ? 'yes' : '-'),
    ]);
  });
  return `<h2 id="profiles">Profiles</h2>
<p>One page per profile with the area sub-scores, the parity-bar conditions, the failing checks and the top reason codes.</p>
${table(['Profile', ...runs.map((r) => `Parity partial P (${esc(r)})`), 'Accuracy partial A', 'Matrix engines', 'WPT'], rows)}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Profile pages
// ---------------------------------------------------------------------------------------------------------------

function countTop(items: readonly string[], k: number): ReasonCount[] {
  const m = new Map<string, number>();
  for (const x of items) m.set(x, (m.get(x) ?? 0) + 1);
  return [...m.entries()]
    .map(([code, count]) => ({ code, count }))
    .sort((a, b) => b.count - a.count || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
    .slice(0, k);
}

function profileParity(p: ProfileIndexRow): string {
  const out: string[] = ['<h2 id="parity">Parity: lite mode against full mode</h2>'];
  if (!p.parity.length) {
    out.push('<p class="nm">Not in any parity run.</p>');
    return out.join('\n');
  }
  out.push(`<p class="note">${md(PARITY_NOT_MEASURED)}</p>`);
  for (const { run, file, doc: d } of p.parity) {
    out.push(`<h3>Run <code>${esc(run)}</code></h3>`);
    out.push(
      `<p>Full mode: ${esc(d.engines.full.browser.name)} ${esc(d.engines.full.browser.version)}${d.engines.full.browser.build ? ` (${esc(d.engines.full.browser.build)})` : ''}. Partial P (measured areas): <strong>${d.partialScore === null ? NOT_MEASURED : n(fixed2(d.partialScore) ?? '', file, 'partialScore')}</strong>; P(p): ${d.score === null ? `null (${esc(d.status)})` : n(fixed2(d.score) ?? '', file, 'score')}; publishable: ${esc(d.publishable ? 'yes' : 'no')}. Checks ${n(d.totals.checks, file, 'totals.checks')}, passed ${n(d.totals.passed, file, 'totals.passed')}, failed ${n(d.totals.failed, file, 'totals.failed')}, excluded ${n(d.totals.excluded, file, 'totals.excluded')}. Full-mode stability filter: ${esc(d.fullModeStabilityFilter ? 'on (a second full-mode run)' : 'off')}. Source: <a href="../${esc(file)}">${esc(file)}</a>.</p>`,
    );
    const areaRows = d.areas.map((a, i) =>
      tr([
        td(esc(areaLabel(a.area)), a.area),
        td(n(a.weight, file, `areas[${i}].weight`), a.weight),
        td(a.measured ? 'yes' : NOT_MEASURED, a.measured ? 1 : 0),
        td(a.measured ? n(a.checks, file, `areas[${i}].checks`) : '-', a.checks),
        td(a.measured ? n(a.passed, file, `areas[${i}].passed`) : '-', a.passed),
        td(a.score === null ? NOT_MEASURED : n(pct(a.score) ?? '', file, `areas[${i}].score`), a.score ?? -1),
        td(
          a.coverage === null
            ? `<span class="nm">${a.measured ? 'unknown' : 'null'}</span>`
            : n(pct(a.coverage) ?? '', file, `areas[${i}].coverage`),
          a.coverage ?? -1,
        ),
        td(
          a.interval
            ? `${n(pct(a.interval.lower) ?? '', file, `areas[${i}].interval.lower`)} – ${n(pct(a.interval.upper) ?? '', file, `areas[${i}].interval.upper`)}`
            : '-',
          a.interval?.lower ?? -1,
        ),
        td(esc(a.basis), undefined, 'wrap'),
      ]),
    );
    out.push('<h4>Area sub-scores</h4>');
    out.push(
      table(['Area', 'Weight', 'Measured', 'Checks', 'Passed', 'Score Q', 'Coverage', 'Interval', 'Basis'], areaRows),
    );
    const barRows = d.bar.conditions.map((c, i) =>
      tr([
        td(String(c.number), c.number),
        td(esc(c.requirement), undefined, 'wrap'),
        td(pill(c.status), c.status),
        td(
          c.value === null
            ? '-'
            : n(
                typeof c.value === 'number' ? (pct(c.value) ?? '') : String(c.value),
                file,
                `bar.conditions[${i}].value`,
              ),
        ),
        td(esc(c.note), undefined, 'wrap'),
      ]),
    );
    out.push(`<h4>Parity bar: ${n(barCountsText(d.bar.counts, d.bar.met, d.bar.total), file, 'bar.counts')}</h4>`);
    out.push(
      `<details><summary>What the four statuses mean</summary><p class="meta">${md(PARITY_BAR_STATUSES_TEXT)}</p></details>`,
    );
    out.push(table(['#', 'Condition', 'Status', 'Value', 'Note'], barRows));
    const top = countTop(
      d.failures.map((f) => f.note ?? 'values differ'),
      8,
    );
    out.push(`<h4>Failing checks: ${n(d.failures.length, file, 'failures')}</h4>`);
    if (top.length) out.push(`<p>Top reasons: ${top.map((t) => `${esc(t.code)} (${esc(t.count)})`).join('; ')}.</p>`);
    const failRows = d.failures.map((f) =>
      tr([
        td(`<code>${esc(f.id)}</code>`, f.id),
        td(esc(areaLabel(f.area)), f.area),
        td(esc(f.kind), f.kind),
        td(esc(f.note ?? ''), f.note ?? '', 'wrap'),
        td(f.lite === undefined ? '-' : `<code>${esc(short(f.lite))}</code>`, short(f.lite), 'wrap'),
        td(f.full === undefined ? '-' : `<code>${esc(short(f.full))}</code>`, short(f.full), 'wrap'),
      ]),
    );
    out.push(table(['Check', 'Area', 'Kind', 'Why', 'Lite', 'Full'], failRows));
    if (d.excluded.length)
      out.push(
        `<details><summary>Excluded checks: ${n(d.excluded.length, file, 'excluded')}</summary>${table(
          ['Check', 'Area', 'Reason'],
          d.excluded.map((x) =>
            tr([
              td(`<code>${esc(x.id)}</code>`, x.id),
              td(esc(areaLabel(x.area)), x.area),
              td(esc(x.reason), x.reason, 'wrap'),
            ]),
          ),
        )}</details>`,
      );
  }
  return out.join('\n');
}

function profileAccuracy(p: ProfileIndexRow): string {
  const out: string[] = ['<h2 id="accuracy">Accuracy: against real hardware</h2>'];
  const a = p.accuracy;
  if (!a) {
    out.push('<p class="nm">No accuracy report.</p>');
    return out.join('\n');
  }
  const { file, doc } = a;
  if (doc.status !== 'scored') {
    out.push(
      `<p>Not scored: no evidence (${esc(doc.reason ?? 'no reason given')}). Source: <a href="../${esc(file)}">${esc(file)}</a>.</p>`,
    );
    return out.join('\n');
  }
  out.push(`<p class="note">${md(ACCURACY_NOT_MEASURED)}</p>`);
  out.push(
    `<p>GPU: ${esc(doc.profile.gpu?.name ?? 'none')}${doc.profile.gpu?.record ? ` (record <code>${esc(doc.profile.gpu.record)}</code>, ${esc(doc.profile.gpu.recordClass ?? 'unknown class')})` : ''}. Source: <a href="../${esc(file)}">${esc(file)}</a>.</p>`,
  );
  doc.evaluations.forEach((e, ei) => {
    const base = `evaluations[${ei}]`;
    out.push(`<h3><code>${esc(e.id)}</code></h3>`);
    out.push(
      `<p>${esc(e.description)}. Captures: ${n(e.captures.length, file, `${base}.captures`)} (${esc([...new Set(e.captures.map((c) => `${c.browser ?? '?'} ${c.browserVersion ?? ''}`.trim()))].join(', '))}). Partial A (measured areas): <strong>${e.partialScore === null ? NOT_MEASURED : n(fixed2(e.partialScore) ?? '', file, `${base}.partialScore`)}</strong>; A(p, e): ${e.score === null ? `null (${esc(e.status)})` : n(fixed2(e.score) ?? '', file, `${base}.score`)}. Checks ${n(e.totals.checks, file, `${base}.totals.checks`)}, failed ${n(e.totals.failed, file, `${base}.totals.failed`)}.</p>`,
    );
    out.push(
      table(
        ['Area', 'Weight', 'Measured', 'Checks', 'Passed', 'Score', 'Interval', 'Basis'],
        e.areas.map((x, i) =>
          tr([
            td(esc(x.area), x.area),
            td(n(x.weight, file, `${base}.areas[${i}].weight`), x.weight),
            td(x.measured ? 'yes' : NOT_MEASURED, x.measured ? 1 : 0),
            td(x.measured ? n(x.checks, file, `${base}.areas[${i}].checks`) : '-', x.checks),
            td(x.measured ? n(x.passed, file, `${base}.areas[${i}].passed`) : '-', x.passed),
            td(
              x.score === null ? NOT_MEASURED : n(pct(x.score) ?? '', file, `${base}.areas[${i}].score`),
              x.score ?? -1,
            ),
            td(
              x.interval
                ? `${n(pct(x.interval.lower) ?? '', file, `${base}.areas[${i}].interval.lower`)} – ${n(pct(x.interval.upper) ?? '', file, `${base}.areas[${i}].interval.upper`)}`
                : '-',
              x.interval?.lower ?? -1,
            ),
            td(esc(x.basis), undefined, 'wrap'),
          ]),
        ),
      ),
    );
    if (e.layers?.length)
      out.push(
        `<details><summary>GPU per-layer sub-scores (${e.layers.length})</summary>${table(
          ['Layer', 'Metric', 'Value', 'Target', 'Level', 'Note'],
          e.layers.map((l, i) =>
            tr([
              td(esc(l.layer), l.layer),
              td(esc(l.metric), undefined, 'wrap'),
              td(l.value === null ? '-' : n(l.value, file, `${base}.layers[${i}].value`), l.value ?? -1),
              td(l.target === null ? '-' : n(l.target, file, `${base}.layers[${i}].target`), l.target ?? -1),
              td(esc(l.level), l.level),
              td(esc(l.reason ?? ''), undefined, 'wrap'),
            ]),
          ),
        )}</details>`,
      );
    const top = countTop(
      e.failures.map((f) => `${f.layer} ${f.status}`),
      6,
    );
    out.push(`<h4>Failing checks: ${n(e.failures.length, file, `${base}.failures`)}</h4>`);
    if (top.length)
      out.push(`<p>By layer and status: ${top.map((t) => `${esc(t.code)} (${esc(t.count)})`).join('; ')}.</p>`);
    if (e.failures.length)
      out.push(
        table(
          ['Check', 'Area', 'Layer', 'Status', 'Reason'],
          e.failures.map((f) =>
            tr([
              td(`<code>${esc(f.id)}</code>`, f.id),
              td(esc(f.area), f.area),
              td(esc(f.layer), f.layer),
              td(esc(f.status), f.status),
              td(esc(f.reason ?? ''), f.reason ?? '', 'wrap'),
            ]),
          ),
        ),
      );
  });
  if (doc.notUsed.length)
    out.push(
      `<details><summary>Captures not used: ${n(doc.notUsed.length, file, 'notUsed')}</summary>${table(
        ['Capture', 'Set', 'Reason'],
        doc.notUsed.map((c) =>
          tr([
            td(`<code>${esc(c.captureId)}</code>`, c.captureId),
            td(esc(c.set), c.set),
            td(esc(c.reason), c.reason, 'wrap'),
          ]),
        ),
      )}</details>`,
    );
  return out.join('\n');
}

function profileMatrix(p: ProfileIndexRow, input: DashboardInput): string {
  const out: string[] = ['<h2 id="matrix">Capability matrix</h2>'];
  const m = p.matrix;
  if (!m) {
    out.push('<p class="nm">Not in the capability matrix (base profiles are left out).</p>');
    return out.join('\n');
  }
  const { file, doc } = m;
  const engineIds = Object.keys(doc.engines) as MatrixEngineId[];
  const planned = engineIds.filter((id) => doc.engines[id] && !doc.engines[id]?.verified);
  if (planned.length)
    out.push(`<p class="note">${md(matrixPlannedNote(planned.map((id) => doc.engines[id]?.label ?? id)))}</p>`);
  out.push(
    `<p>Generated ${n(doc.generated, file, 'generated')}. Source: <a href="../${esc(file)}">${esc(file)}</a>.</p>`,
  );
  const rows = engineIds.map((id) => {
    const e = doc.engines[id];
    if (!e) return '';
    const cells = Object.values(e.cells);
    const reasons = countTop(
      cells
        .filter((c) => (c.status === 'approximate' || c.status === 'unsupported') && c.reason)
        .map((c) => c.reason as string),
      5,
    );
    return tr([
      td(`${esc(e.label)}${e.verified ? '' : ' <span class="nm">(planned, not verified)</span>'}`, e.label),
      td(n(cells.length, file, `engines.${id}.cells`), cells.length),
      ...STATUSES.map((st) => td(n(e.counts[st] ?? 0, file, `engines.${id}.counts.${st}`), e.counts[st] ?? 0)),
      td(topReasons(reasons, 5), undefined, 'wrap'),
    ]);
  });
  out.push(table(['Engine', 'Cells', ...STATUSES, 'Top reason codes (approximate, unsupported)'], rows));
  const fields = [...new Set(engineIds.flatMap((id) => Object.keys(doc.engines[id]?.cells ?? {})))].sort();
  const areaLabelOf = new Map(input.matrix?.doc.areas.map((a) => [a.id, a.label]) ?? []);
  const cellRows = fields.map((f) => {
    const area = engineIds.map((id) => doc.engines[id]?.cells[f]?.area).find((x) => x) ?? '';
    return tr([
      td(`<code>${esc(f)}</code>`, f),
      td(esc(areaLabelOf.get(area) ?? area), area),
      ...engineIds.map((id) => {
        const c = doc.engines[id]?.cells[f];
        if (!c) return td('<span class="nm">-</span>', '');
        return td(`${esc(c.status)}${c.reason ? ` <code>${esc(c.reason)}</code>` : ''}`, c.status);
      }),
    ]);
  });
  out.push(
    `<details><summary>Every cell (${fields.length} fields)</summary>${table(['Field', 'Area', ...engineIds.map((id) => esc(doc.engines[id]?.label ?? id))], cellRows)}</details>`,
  );
  return out.join('\n');
}

function profilePage(p: ProfileIndexRow, input: DashboardInput, options: DashboardOptions): string {
  const nav = [
    '<a href="index.html">Overview</a>',
    '<a href="#parity">Parity</a>',
    '<a href="#accuracy">Accuracy</a>',
    '<a href="#matrix">Capability matrix</a>',
    ...(input.wpt?.doc.profile === p.id ? ['<a href="#wpt">WPT</a>'] : []),
  ].join('');
  const body = [profileParity(p), wptSection(input, p.id), profileAccuracy(p), profileMatrix(p, input)].join('\n');
  return page(`Profile ${p.id}`, nav, body, options);
}

// ---------------------------------------------------------------------------------------------------------------
// Pages and generation
// ---------------------------------------------------------------------------------------------------------------

/** The dashboard's pages: file name (in `reports/dashboard/`) to HTML. */
export function dashboardPages(input: DashboardInput, options: DashboardOptions): Record<string, string> {
  const profiles = profileIndex(input);
  const nav = [
    '<a href="#trend">Trend</a>',
    '<a href="#parity">Parity</a>',
    '<a href="#accuracy">Accuracy</a>',
    '<a href="#wpt">WPT</a>',
    '<a href="#matrix">Capability matrix</a>',
    '<a href="#profiles">Profiles</a>',
    '<a href="../README.md">reports/README.md</a>',
  ].join('');
  const overview = [
    trendSection(options),
    parityOverview(input),
    accuracyOverview(input),
    wptSection(input),
    matrixOverview(input),
    profilesOverview(input, profiles),
  ].join('\n');
  const pages: Record<string, string> = {
    'index.html': page('devicelab validation dashboard', nav, overview, options),
  };
  for (const p of profiles) pages[pageFile(p.id)] = profilePage(p, input, options);
  return pages;
}

export interface GenerateDashboardOptions {
  /** Date of the regeneration (`YYYY-MM-DD`). Default: today. */
  generated?: string;
  /** Git commit the reports are on, or null when unknown. */
  commit?: string | null;
  /** Append this regeneration to `history.json` (default true); false leaves the file as it is. */
  history?: boolean;
  /** Applied to the input before anything is derived from it (the CLI checks every string for machine names). */
  transform?: (input: DashboardInput) => DashboardInput;
}

export interface GeneratedDashboard {
  /** Written files, relative to the reports directory. */
  files: string[];
  entry: HistoryEntry;
  history: ReportHistory;
  profiles: number;
}

/**
 * Reads the reports under `root`, records the headline numbers in `<root>/history.json` and rewrites
 * `<root>/dashboard/` (removed first, so pages of profiles that are gone do not stay).
 */
export async function generateDashboard(
  root: string,
  options: GenerateDashboardOptions = {},
): Promise<GeneratedDashboard> {
  const generated = options.generated ?? new Date().toISOString().slice(0, 10);
  const commit = options.commit ?? null;
  const raw = await readDashboardInput(root);
  const input = options.transform ? options.transform(raw) : raw;
  const historyFile = path.join(root, 'history.json');
  let previous: ReportHistory | null = null;
  try {
    previous = parseHistory(await readFile(historyFile, 'utf8'));
  } catch (e) {
    if (!isMissing(e)) throw e;
  }
  const entry = historyEntry(input, { date: generated, commit });
  const record = options.history !== false;
  const history = record
    ? appendHistory(previous, entry)
    : (previous ?? {
        kind: 'devicelab-report-history' as const,
        schemaVersion: '1' as const,
        description: HISTORY_DESCRIPTION,
        entries: [],
      });
  const pages = dashboardPages(input, { generated, commit, history });
  const dir = path.join(root, 'dashboard');
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const files: string[] = [];
  for (const [name, html] of Object.entries(pages)) {
    await writeFile(path.join(dir, name), html, 'utf8');
    files.push(`dashboard/${name}`);
  }
  if (record) {
    await writeFile(historyFile, historyJson(history), 'utf8');
    files.push('history.json');
  }
  return { files, entry, history, profiles: Object.keys(pages).length - 1 };
}
