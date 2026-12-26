/**
 * `devicelab report parity|accuracy|matrix|wpt|dashboard`: regenerates the parity reports (lite mode against full mode, ADR 6), the
 * accuracy reports (profiles and devicelab sessions against real hardware, ADR 5) and the capability matrix (ADR 10
 * statuses per profile and engine, plans/08) under `reports/` (PLAN.md M3 "first accuracy and parity reports", M4
 * "dashboard and capability matrix").
 *
 * - `report parity [<profile>...] [--label <name>] [--executable-path <exe>]`: launches each profile twice in full mode
 *   and once in lite mode, compares the applied reports (@devicelab/validate `engineParityReport`) and writes
 *   `<out>/parity/<label>/<profile>.json`, then rewrites `<out>/parity/README.md` from every run directory. Every
 *   full-mode launch gets a fresh temporary sessions directory (which holds the user-data-dir), removed afterwards.
 *   The WPT report (`--wpt-report`, default `<out>/wpt/wpt-report.json`) is added to the profile it ran on when its
 *   full-mode browser is the run's (ADR 6 bar condition 2 and the platform-surface area); `--without-wpt` leaves it
 *   out.
 * - `report accuracy [<profile>...] [--dataset <dir>]`: compares the GPU dataset captures with each profile
 *   (@devicelab/validate `accuracyReport`) and writes `<out>/accuracy/<profile>.json` and `<out>/accuracy/README.md`.
 * - `report matrix [<profile>...] [--reports <dir>] [--executable-path <exe>]`: plans each profile in full mode (dry
 *   run, no browser, planned for a host of the profile's OS) and opens it in lite mode, adds real-browser session
 *   reports when given (saved applied reports, or full-mode sessions on `--executable-path`), builds the matrix
 *   (@devicelab/validate `capabilityMatrix`) and writes `<out>/capability-matrix/capability-matrix.json`, one
 *   `profiles/<profile>.json` per profile and `README.md`. Without arguments: every profile except the base profiles.
 * - `report wpt [<profile>] [--wpt-dir <dir>] [--include <path>...] [--filter <text>...] [--exclude <text>...]
 *   [--executable-path <exe>]
 *   [--lite-only]`: runs the testharness.js tests of a web-platform-tests checkout (default `.cache/sources/wpt`,
 *   directories `WPT_DEFAULT_INCLUDE` that the checkout holds) in a lite session and in a full-mode session of the
 *   profile (@devicelab/wpt), and writes the agreement (plans/08, ADR 6) to `<out>/wpt/wpt-report.json`,
 *   `disagreements.json` and `README.md`.
 *   The full-mode session gets a fresh temporary sessions directory (which holds the user-data-dir), removed afterwards.
 * - `report dashboard [--out <dir>] [--commit <hash>] [--without-history]`: reads the JSON reports under `<out>` (no
 *   browser), appends their headline numbers to `<out>/history.json` (with the git commit checked out, when there is
 *   one) and rewrites the static dashboard `<out>/dashboard/` (@devicelab/validate `generateDashboard`).
 *
 * The files never carry machine names, user names or paths: the reports keep browser names and versions only, and
 * every string is checked (`redact`) before it is written.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { DatasetRecordsFile } from '@devicelab/validate';
import {
  type AccuracyProfileReport,
  accuracyMarkdown,
  accuracyReport,
  capabilityMatrix,
  type EngineParityReport,
  type EvidenceCapture,
  type EvidenceSet,
  engineParityReport,
  generateDashboard,
  gpuProfileFromResolved,
  isBaseProfile,
  type MatrixReportInput,
  matrixIndex,
  matrixMarkdown,
  type ParityRun,
  type ParityWptInput,
  parityMarkdown,
  profileMatrixDocument,
} from '@devicelab/validate';
import {
  buildWptReport,
  checkoutRevision,
  type EngineDriver,
  type EngineInfo,
  openFullDriver,
  openLiteDriver,
  runWpt,
  sparsePaths,
  WPT_DEFAULT_INCLUDE,
  wptMarkdown,
} from '@devicelab/wpt';
import { type DeviceLabConfig, launch } from 'devicelab';
import { type CliContext, UsageError } from '../context.js';
import { table } from '../format.js';
import { type Command, HOST_OPTIONS, hostFromFlags, resolveForCommand, str, strs, type Values } from './shared.js';

/** Rows per test file kept in reports/wpt/disagreements.json (the totals per test are always written). */
const DISAGREEMENTS_PER_TEST = 20;

const parityUsage =
  'devicelab report parity [<profile>...] [--browser <name>] [--out <dir>] [--label <name>] [--description <text>] [--executable-path <exe>] [--headed] [--host-gpu vendor:device[:driver]] [--wpt-report <file>] [--without-wpt] [--json]';
const accuracyUsage =
  'devicelab report accuracy [<profile>...] [--out <dir>] [--dataset <dir>] [--include-inferred] [--json]';
const matrixUsage =
  'devicelab report matrix [<profile>...] [--out <dir>] [--reports <dir>] [--executable-path <exe>] [--browser <name>] [--headed] [--host-gpu vendor:device[:driver]] [--json]';

const dashboardUsage = 'devicelab report dashboard [--out <dir>] [--commit <hash>] [--without-history] [--json]';

const wptUsage =
  'devicelab report wpt [<profile>] [--out <dir>] [--wpt-dir <dir>] [--include <path>...] [--filter <text>...] [--exclude <text>...] [--exclude-reason <text>] [--executable-path <exe>] [--headed] [--lite-only] [--timeout-multiplier <n>] [--json]';

/** The profile `report wpt` uses without an argument: the repository's example Edge profile. */
export const WPT_DEFAULT_PROFILE = 'example-win11-edge-rtx5070ti-1440p';

const CHROMIUM_BROWSERS = new Set(['chrome', 'chromium', 'edge', 'brave']);

const pct = (x: number | null | undefined) => (x === null || x === undefined ? '-' : `${(100 * x).toFixed(1)}%`);
const today = () => new Date().toISOString().slice(0, 10);

// ---------------------------------------------------------------------------------------------------------------
// Redaction: nothing machine-specific leaves this process
// ---------------------------------------------------------------------------------------------------------------

/** Strings that identify this machine or its user: home and temp directories, user name, host name, working dir. */
function machineStrings(cwd: string): string[] {
  const out = new Set<string>();
  const add = (s: string | undefined) => {
    if (s && s.length >= 3) {
      out.add(s);
      out.add(s.replaceAll('\\', '/'));
      out.add(s.replaceAll('\\', '\\\\'));
    }
  };
  add(os.homedir());
  add(os.tmpdir());
  add(cwd);
  try {
    add(os.userInfo().username);
  } catch {
    // no user record
  }
  add(os.hostname());
  return [...out].sort((a, b) => b.length - a.length);
}

/** Absolute paths: a drive path (segments may hold spaces when a separator follows), or a Unix home or temp path. */
const ABSOLUTE_PATH =
  /(?:\b[A-Za-z]:[\\/](?:[^\\/"'<>|\r\n]*?[\\/])*[^\s\\/"'<>|]*)|(?:(?<![\w.])\/(?:Users|home|tmp|var|private|mnt|opt)\/[^\s"'<>|]*)/g;

/**
 * A deep copy with every machine-specific string replaced: this machine's directories, user and host names become
 * `<redacted>`, any other absolute path `<path>`.
 */
export function redact<T>(value: T, cwd: string): T {
  const secrets = machineStrings(cwd);
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      let s = v;
      for (const m of secrets) {
        const re = new RegExp(m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
        s = s.replace(re, '<redacted>');
      }
      return s.replace(ABSOLUTE_PATH, '<path>');
    }
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v === 'object' && v !== null) {
      const o: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) o[k] = walk(x);
      return o;
    }
    return v;
  };
  return walk(value) as T;
}

async function writeText(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text.endsWith('\n') ? text : `${text}\n`, 'utf8');
}

const writeJson = (file: string, value: unknown) => writeText(file, JSON.stringify(value, null, 2));

/** Profile ids from the arguments, or every profile in the repository that passes `filter`. */
async function profileIds(
  ctx: CliContext,
  args: readonly string[],
  filter: (browser: string | undefined) => boolean,
): Promise<string[]> {
  if (args.length) return [...args];
  const repo = await ctx.repository();
  const out: string[] = [];
  for (const id of repo.listProfiles().sort()) {
    const res = await resolveForCommand(ctx, id, { check: false });
    const browser = (res.resolved.value as { browser?: { name?: string } }).browser?.name;
    if (filter(browser)) out.push(id);
  }
  return out;
}

const safeName = (s: string) => {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s))
    throw new UsageError(`"${s}" is not a valid file name (letters, digits, . _ -)`);
  return s;
};

// ---------------------------------------------------------------------------------------------------------------
// Parity
// ---------------------------------------------------------------------------------------------------------------

interface RunInfo {
  label: string;
  description: string;
  generated: string;
  failed?: { id: string; error: string }[];
}

async function readRuns(dir: string): Promise<ParityRun[]> {
  let names: string[] = [];
  try {
    names = (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
  const runs: ParityRun[] = [];
  for (const name of names.sort()) {
    const runDir = path.join(dir, name);
    let info: RunInfo;
    try {
      info = JSON.parse(await readFile(path.join(runDir, 'run.json'), 'utf8')) as RunInfo;
    } catch {
      continue;
    }
    const reports: EngineParityReport[] = [];
    for (const f of (await readdir(runDir)).filter((f) => f.endsWith('.json') && f !== 'run.json').sort()) {
      const doc = JSON.parse(await readFile(path.join(runDir, f), 'utf8')) as EngineParityReport;
      if (doc.kind === 'devicelab-parity-report') reports.push(doc);
    }
    runs.push({
      label: info.label,
      description: `${info.description} Generated ${info.generated}.`,
      reports,
      ...(info.failed?.length ? { failed: info.failed } : {}),
    });
  }
  return runs;
}

/** The launch hooks the CLI's injected services provide (tests run full mode on a fake browser through them). */
function launchHooks(ctx: CliContext) {
  return ctx.deps.launcher || ctx.deps.detect || ctx.deps.executableVersion
    ? {
        ...(ctx.deps.launcher ? { launcher: ctx.deps.launcher } : {}),
        ...(ctx.deps.detect ? { detect: ctx.deps.detect } : {}),
        ...(ctx.deps.executableVersion ? { executableVersion: ctx.deps.executableVersion } : {}),
      }
    : undefined;
}

/**
 * One full-mode session of a profile, closed straight away: its applied report. The session gets a fresh temporary
 * sessions directory (which holds the user-data-dir), removed afterwards.
 */
async function fullSessionReport(
  ctx: CliContext,
  id: string,
  options: { headless: boolean; executablePath: string | undefined; host: Record<string, string> | undefined },
) {
  const hooks = launchHooks(ctx);
  const sessionsDir = await mkdtemp(path.join(os.tmpdir(), 'devicelab-parity-'));
  try {
    const cliConfig: DeviceLabConfig = {
      ...ctx.cliConfig,
      engine: 'full',
      full: {
        headless: options.headless,
        sessionsDir,
        ...(options.executablePath === undefined ? {} : { executablePath: options.executablePath }),
      },
    };
    // The launch option pins full mode: DEVICELAB_ENGINE (above the CLI layer) must not turn this into a lite session.
    const env = await launch(id, {
      engine: 'full',
      cwd: ctx.cwd,
      env: ctx.env,
      cliConfig,
      ...(ctx.flags.config === undefined ? {} : { config: ctx.flags.config }),
      ...(options.host ? { host: options.host } : {}),
      ...(hooks ? { hooks } : {}),
    });
    return (await env.close()).toJSON();
  } finally {
    await rm(sessionsDir, { recursive: true, force: true });
  }
}

/** The lite session report of a profile (the session runs in-process and is closed straight away). */
async function liteSessionReport(ctx: CliContext, id: string) {
  const liteEnv = await launch(id, {
    engine: 'lite',
    cwd: ctx.cwd,
    env: ctx.env,
    cliConfig: ctx.cliConfig,
    ...(ctx.flags.config === undefined ? {} : { config: ctx.flags.config }),
  });
  try {
    return liteEnv.report().toJSON();
  } finally {
    await liteEnv.close();
  }
}

/** The WPT report the parity run uses: the document, where it was read from, or why there is none. */
async function readWptReport(
  ctx: CliContext,
  out: string,
  values: Values,
): Promise<{ doc: ParityWptInput; source: string } | { unavailable: string }> {
  if (values['without-wpt'] === true) return { unavailable: 'WPT input not used for this run (--without-wpt)' };
  const file = path.resolve(ctx.cwd, str(values['wpt-report']) ?? path.join(out, 'wpt', 'wpt-report.json'));
  // Named relative to the working directory, else to --out (`<out>/...`), else by file name: never an absolute path.
  const rel = (from: string) => {
    const r = path.relative(from, file);
    return r && !r.startsWith('..') && !path.isAbsolute(r) ? r.split(path.sep).join('/') : null;
  };
  const source = rel(ctx.cwd) ?? (rel(out) === null ? path.basename(file) : `<out>/${rel(out)}`);
  let doc: ParityWptInput & { kind?: string };
  try {
    doc = JSON.parse(await readFile(file, 'utf8')) as ParityWptInput & { kind?: string };
  } catch {
    if (values['wpt-report'] !== undefined) throw new UsageError(`cannot read the WPT report ${source}`, parityUsage);
    return { unavailable: `no WPT report at ${source}` };
  }
  if (doc.kind !== 'devicelab-wpt-report') throw new UsageError(`${source} is not a devicelab WPT report`, parityUsage);
  return { doc, source };
}

/** The browser that ran a WPT report's full mode: its structured field, or the product in its label. */
function wptFullBrowser(doc: ParityWptInput): { name: string; version: string } | null {
  const e = doc.engines.find((x) => x.engine === 'full');
  if (!e) return null;
  if (e.browser) return e.browser;
  const m = /^(\S+) \([^/]+\/([^)]+)\)/.exec(e.label);
  return m ? { name: m[1] as string, version: m[2] as string } : null;
}

/** Whether the WPT report applies to this profile and full-mode browser; the reason when it does not. */
function wptFor(
  wpt: { doc: ParityWptInput; source: string } | { unavailable: string },
  id: string,
  browser: { name: string; version: string },
): { wpt: ParityWptInput; wptSource: string } | { wptUnavailable: string } {
  if ('unavailable' in wpt) return { wptUnavailable: wpt.unavailable };
  if (wpt.doc.profile !== id)
    return { wptUnavailable: `the WPT report (${wpt.source}) ran profile ${wpt.doc.profile} only` };
  const b = wptFullBrowser(wpt.doc);
  if (!b || b.name !== browser.name || b.version !== browser.version) {
    return {
      wptUnavailable: `the WPT report (${wpt.source}) ran full mode on ${b ? `${b.name} ${b.version}` : 'no browser'}, this run on ${browser.name} ${browser.version}`,
    };
  }
  return { wpt: wpt.doc, wptSource: wpt.source };
}

async function parity(ctx: CliContext, args: string[], values: Values): Promise<number> {
  const out = path.resolve(ctx.cwd, str(values.out) ?? 'reports');
  const executablePath = str(values['executable-path']);
  const headless = values.headed !== true;
  const host = hostFromFlags(values);
  const labelFlag = str(values.label);
  if (labelFlag !== undefined) safeName(labelFlag);
  const only = str(values.browser);
  const ids = await profileIds(ctx, args, (b) =>
    only === undefined ? b !== undefined && CHROMIUM_BROWSERS.has(b) : b === only,
  );
  if (ids.length === 0) throw new UsageError('no profiles to compare', parityUsage);
  const wptReport = await readWptReport(ctx, out, values);
  const reports: EngineParityReport[] = [];
  const failed: { id: string; error: string }[] = [];
  for (const id of ids) {
    ctx.info(`parity ${id}`);
    try {
      const fullRun = () => fullSessionReport(ctx, id, { headless, executablePath, host });
      const full = await fullRun();
      const fullRepeat = await fullRun();
      const lite = await liteSessionReport(ctx, id);
      const browser = {
        name: full.engine.browser.name,
        version: full.engine.browser.product?.split('/')[1] ?? full.engine.browser.version,
      };
      reports.push(engineParityReport(lite, full, { fullRepeat, ...wptFor(wptReport, id, browser) }));
    } catch (e) {
      failed.push({ id, error: (e as Error).message });
    }
  }
  if (reports.length === 0) {
    throw new Error(`no profile could be compared: ${failed.map((f) => `${f.id}: ${f.error}`).join('; ')}`);
  }

  const first = reports[0] as EngineParityReport;
  const browser = first.engines.full.browser;
  const label = safeName(labelFlag ?? browser.name);
  const description =
    str(values.description) ??
    `Full mode on ${browser.name} ${browser.version} (${browser.build ?? 'stock'} build), ${headless ? 'headless' : 'headed'}, a fresh temporary user-data-dir per launch, removed afterwards; lite mode in-process. ${reports.length} profiles compared.`;
  const runDir = path.join(out, 'parity', label);
  await rm(runDir, { recursive: true, force: true });
  for (const r of reports) await writeJson(path.join(runDir, `${safeName(r.profile.id)}.json`), redact(r, ctx.cwd));
  await writeJson(path.join(runDir, 'run.json'), redact({ label, description, generated: today(), failed }, ctx.cwd));
  const runs = await readRuns(path.join(out, 'parity'));
  await writeText(path.join(out, 'parity', 'README.md'), redact(parityMarkdown(runs, today()), ctx.cwd));

  if (ctx.flags.json) {
    ctx.json({
      label,
      profiles: reports.map((r) => ({
        id: r.profile.id,
        partialScore: r.partialScore,
        areas: Object.fromEntries(r.areas.filter((a) => a.measured).map((a) => [a.area, a.score])),
        failed: r.totals.failed,
        wpt: r.wpt !== null,
        bar: Object.fromEntries(r.bar.conditions.map((c) => [c.id, c.status])),
      })),
      failed,
    });
  } else {
    ctx.out(
      table([
        ['profile', 'platform surface (WPT)', 'profile values', 'report parity', 'partial P', 'failed', 'bar'],
        ...reports.map((r) => [
          r.profile.id,
          pct(r.areas.find((a) => a.area === 'platform-surface')?.score),
          pct(r.areas.find((a) => a.area === 'profile-values')?.score),
          pct(r.areas.find((a) => a.area === 'developer-experience')?.score),
          r.partialScore === null ? '-' : r.partialScore.toFixed(2),
          String(r.totals.failed),
          `${r.bar.met}/${r.bar.total} met, ${r.bar.counts.unmet} unmet`,
        ]),
      ]),
    );
    for (const f of failed) ctx.out(`not compared: ${f.id}: ${f.error}`);
    ctx.info(`wrote ${path.relative(ctx.cwd, runDir) || runDir} and the parity README`);
  }
  return 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Accuracy
// ---------------------------------------------------------------------------------------------------------------

const CAPTURE_SETS: readonly { dir: string; set: EvidenceSet }[] = [
  { dir: 'reference/captures', set: 'reference' },
  { dir: 'pilot/captures', set: 'pilot' },
  { dir: 'pilot/patched', set: 'patched' },
];

async function loadDataset(dir: string): Promise<{ pool: EvidenceCapture[]; records: DatasetRecordsFile[] }> {
  const pool: EvidenceCapture[] = [];
  for (const { dir: sub, set } of CAPTURE_SETS) {
    const d = path.join(dir, sub);
    let files: string[] = [];
    try {
      files = (await readdir(d)).filter((f) => f.endsWith('.json')).sort();
    } catch {
      continue;
    }
    for (const f of files) {
      const doc = JSON.parse(await readFile(path.join(d, f), 'utf8'));
      if (typeof doc?.captureId === 'string') pool.push({ input: { doc, file: path.join(d, f) }, set });
    }
  }
  const records: DatasetRecordsFile[] = [];
  const recDir = path.join(dir, 'records');
  try {
    for (const f of (await readdir(recDir)).filter((f) => f.endsWith('.json')).sort()) {
      records.push(JSON.parse(await readFile(path.join(recDir, f), 'utf8')) as DatasetRecordsFile);
    }
  } catch {
    // no records
  }
  if (pool.length === 0) throw new UsageError(`no GPU dataset captures under ${dir}`, accuracyUsage);
  return { pool, records };
}

async function accuracy(ctx: CliContext, args: string[], values: Values): Promise<number> {
  const out = path.resolve(ctx.cwd, str(values.out) ?? 'reports');
  const dataset = path.resolve(ctx.cwd, str(values.dataset) ?? path.join('research', 'gpu-dataset'));
  const { pool, records } = await loadDataset(dataset);
  const ids = await profileIds(ctx, args, () => true);
  const reports: AccuracyProfileReport[] = [];
  for (const id of ids) {
    const res = await resolveForCommand(ctx, id, { check: false });
    const value = res.resolved.value as {
      browser?: { name?: string; family?: string };
      gpu?: { ref?: string; pci?: { device?: string } };
    };
    let gpu: Parameters<typeof accuracyReport>[0]['gpu'] = null;
    if (value.gpu?.ref !== undefined) {
      gpu = { ref: value.gpu.ref, pciDevice: value.gpu.pci?.device, profile: gpuProfileFromResolved(res.resolved) };
    }
    reports.push(
      accuracyReport({ id, browser: value.browser?.name, family: value.browser?.family, gpu }, pool, records, {
        includeInferred: values['include-inferred'] === true,
      }),
    );
  }
  const dir = path.join(out, 'accuracy');
  await rm(dir, { recursive: true, force: true });
  for (const r of reports) await writeJson(path.join(dir, `${safeName(r.profile.id)}.json`), redact(r, ctx.cwd));
  await writeText(path.join(dir, 'README.md'), redact(accuracyMarkdown(reports, today()), ctx.cwd));

  if (ctx.flags.json) {
    ctx.json(
      reports.map((r) => ({
        id: r.profile.id,
        status: r.status,
        evaluations: r.evaluations.map((e) => ({
          id: e.id,
          partialScore: e.partialScore,
          areas: Object.fromEntries(e.areas.filter((a) => a.measured).map((a) => [a.area, a.score])),
          checks: e.totals.checks,
          failed: e.totals.failed,
        })),
      })),
    );
  } else {
    const rows: string[][] = [
      ['profile', 'evaluation', 'apis', 'graphics', 'performance', 'partial A', 'checks (failed)'],
    ];
    for (const r of reports) {
      if (r.status !== 'scored') {
        rows.push([r.profile.id, 'no evidence', '', '', '', '', '']);
        continue;
      }
      for (const e of r.evaluations) {
        const a = (k: string) => e.areas.find((x) => x.area === k);
        rows.push([
          r.profile.id,
          e.id,
          pct(a('apis')?.score),
          pct(a('graphics')?.score),
          pct(a('performance')?.score),
          e.partialScore === null ? '-' : e.partialScore.toFixed(2),
          `${e.totals.checks} (${e.totals.failed})`,
        ]);
      }
    }
    ctx.out(table(rows));
    ctx.info(`wrote ${path.relative(ctx.cwd, dir) || dir}`);
  }
  return 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Capability matrix
// ---------------------------------------------------------------------------------------------------------------

/** Every profile in the repository except the base profiles (`-base` ids or the `base` tag). */
async function deviceProfileIds(ctx: CliContext): Promise<string[]> {
  const repo = await ctx.repository();
  const out: string[] = [];
  for (const id of repo.listProfiles().sort()) {
    const { profile } = await repo.getProfile(id);
    if (!isBaseProfile(id, (profile as { tags?: unknown }).tags)) out.push(id);
  }
  return out;
}

/**
 * Applied reports of real-browser sessions saved under `dir`: JSON files holding an applied report (as
 * `devicelab launch --json` prints on close) or `{ report }`. Only full-mode session reports are used.
 */
async function readSessionReports(ctx: CliContext, dir: string): Promise<MatrixReportInput[]> {
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort();
  } catch {
    throw new UsageError(`cannot read the reports directory ${dir}`, matrixUsage);
  }
  const out: MatrixReportInput[] = [];
  for (const f of files) {
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(path.join(dir, f), 'utf8'));
    } catch {
      ctx.info(`skipped ${f}: not JSON`);
      continue;
    }
    const doc = ((raw as { report?: unknown })?.report ?? raw) as Partial<MatrixReportInput> & { kind?: string };
    if (doc?.kind !== 'devicelab-applied-report' || doc.phase !== 'session' || doc.engine?.kind !== 'full') {
      ctx.info(`skipped ${f}: not the applied report of a full-mode session`);
      continue;
    }
    out.push(doc as MatrixReportInput);
  }
  return out;
}

async function matrix(ctx: CliContext, args: string[], values: Values): Promise<number> {
  const out = path.resolve(ctx.cwd, str(values.out) ?? 'reports');
  const executablePath = str(values['executable-path']);
  const reportsDir = str(values.reports);
  const only = str(values.browser);
  if (only !== undefined && executablePath === undefined) {
    throw new UsageError('--browser selects the profiles to run on --executable-path; give both', matrixUsage);
  }
  const host = hostFromFlags(values);
  const ids = args.length ? [...args] : await deviceProfileIds(ctx);
  if (ids.length === 0) throw new UsageError('no profiles', matrixUsage);

  const reports: MatrixReportInput[] = [];
  const sessions: string[] = [];
  for (const id of ids) {
    ctx.info(`matrix ${id}`);
    const res = await resolveForCommand(ctx, id, { check: false });
    const value = res.resolved.value as { browser?: { name?: string }; os?: { name?: string; arch?: string } };
    // Planned for a host of the profile's own OS (plans/08: OS-matched reference hosts), so the plan does not depend
    // on the machine that generates the matrix. No host GPU: GPU fields are planned as on a host without the card.
    const planHost: Record<string, string> = {
      os: value.os?.name ?? 'windows',
      arch: value.os?.arch ?? 'x64',
      ...(host ?? {}),
    };
    const planned = await launch(id, {
      dryRun: true,
      engine: 'full',
      cwd: ctx.cwd,
      env: ctx.env,
      cliConfig: ctx.cliConfig,
      ...(ctx.flags.config === undefined ? {} : { config: ctx.flags.config }),
      host: planHost,
    });
    reports.push(planned.report().toJSON());
    reports.push(await liteSessionReport(ctx, id));
    const browser = value.browser?.name;
    const runs = only === undefined ? browser !== undefined && CHROMIUM_BROWSERS.has(browser) : browser === only;
    if (executablePath !== undefined && runs) {
      reports.push(await fullSessionReport(ctx, id, { headless: values.headed !== true, executablePath, host }));
      sessions.push(id);
    }
  }
  const ran = sessions.length;
  if (reportsDir !== undefined) {
    for (const r of await readSessionReports(ctx, path.resolve(ctx.cwd, reportsDir))) {
      if (!ids.includes(r.profile.id)) {
        ctx.info(`skipped the session report of ${r.profile.id}: not one of the profiles`);
        continue;
      }
      if (sessions.includes(r.profile.id)) {
        throw new UsageError(`${r.profile.id} has a saved session report and a session on --executable-path`);
      }
      reports.push(r);
      sessions.push(r.profile.id);
    }
  }

  const saved = sessions.length - ran;
  const how = [
    ran
      ? `${ran} from \`devicelab report matrix --executable-path\` (${values.headed === true ? 'headed' : 'headless'}, a fresh temporary user-data-dir per session, removed afterwards)`
      : '',
    saved ? `${saved} from saved applied reports` : '',
  ].filter(Boolean);
  const m = capabilityMatrix(reports, {
    generated: today(),
    engineNotes: {
      'full-planned': host
        ? 'Planned for the host given by the --host-* flags.'
        : "Planned for a host of the profile's own OS with no GPU given, so the GPU rendering and video fields are planned host-limited.",
      ...(how.length ? { 'full-session': `Sessions: ${how.join('; ')}.` } : {}),
    },
  });
  const dir = path.join(out, 'capability-matrix');
  await rm(dir, { recursive: true, force: true });
  await writeJson(path.join(dir, 'capability-matrix.json'), redact(matrixIndex(m), ctx.cwd));
  for (const p of m.profiles) {
    await writeJson(
      path.join(dir, 'profiles', `${safeName(p.id)}.json`),
      redact(profileMatrixDocument(m, p.id), ctx.cwd),
    );
  }
  await writeText(path.join(dir, 'README.md'), redact(matrixMarkdown(m), ctx.cwd));

  if (ctx.flags.json) {
    ctx.json({
      profiles: m.profiles.length,
      fields: Object.keys(m.fields).length,
      engines: m.engines.map((e) => ({
        id: e.id,
        verified: e.verified,
        profiles: e.profiles,
        counts: m.summary[e.id]?.counts,
        reasons: m.summary[e.id]?.reasons,
      })),
    });
  } else {
    ctx.out(
      table([
        ['engine', 'profiles', 'cells', ...m.statuses, 'top reasons'],
        ...m.engines.map((e) => {
          const s = m.summary[e.id];
          return [
            `${e.label}${e.verified ? '' : ' (not verified)'}`,
            String(e.profiles),
            String(s?.cells ?? 0),
            ...m.statuses.map((st) => String(s?.counts[st] ?? 0)),
            (s?.reasons ?? []).map((r) => `${r.code} ${r.count}`).join(', '),
          ];
        }),
      ]),
    );
    ctx.info(`wrote ${path.relative(ctx.cwd, dir) || dir}`);
  }
  return 0;
}

// ---------------------------------------------------------------------------------------------------------------
// web-platform-tests
// ---------------------------------------------------------------------------------------------------------------

async function wpt(ctx: CliContext, args: string[], values: Values): Promise<number> {
  const out = path.resolve(ctx.cwd, str(values.out) ?? 'reports');
  const root = path.resolve(ctx.cwd, str(values['wpt-dir']) ?? path.join('.cache', 'sources', 'wpt'));
  try {
    await readFile(path.join(root, 'resources', 'testharness.js'));
  } catch {
    throw new UsageError(
      `no WPT checkout at ${path.relative(ctx.cwd, root) || root} (resources/testharness.js is missing); see packages/wpt/README.md`,
      wptUsage,
    );
  }
  const profile = args[0] ?? WPT_DEFAULT_PROFILE;
  const includeFlag = strs(values.include);
  // Without --include: the default directories that the checkout holds.
  const include = includeFlag.length ? includeFlag : WPT_DEFAULT_INCLUDE.filter((d) => existsSync(path.join(root, d)));
  if (include.length === 0) throw new UsageError('none of the default WPT directories is checked out', wptUsage);
  const filter = strs(values.filter);
  const exclude = strs(values.exclude);
  const excludeReason = str(values['exclude-reason']);
  const multiplierText = str(values['timeout-multiplier']);
  const timeoutMultiplier = multiplierText === undefined ? 1 : Number(multiplierText);
  if (!(timeoutMultiplier > 0)) throw new UsageError('--timeout-multiplier must be a number > 0', wptUsage);
  const executablePath = str(values['executable-path']);
  const liteOnly = values['lite-only'] === true;
  const engines: EngineInfo[] = [];
  const opened = (d: EngineDriver) => {
    engines.push({
      engine: d.engine,
      label: d.label,
      features: [...d.features].sort(),
      ...(d.browser ? { browser: { ...d.browser } } : {}),
    });
    ctx.info(`wpt: ${d.engine} mode: ${d.label}`);
    return d;
  };
  const openers = [
    async () => opened(await openLiteDriver({ profile, cwd: ctx.cwd })),
    ...(liteOnly
      ? []
      : [
          async () =>
            opened(
              await openFullDriver({
                profile,
                cwd: ctx.cwd,
                headless: values.headed !== true,
                ...(executablePath === undefined ? {} : { executablePath }),
              }),
            ),
        ]),
  ];
  const { tests, results } = await runWpt(
    {
      root,
      include,
      ...(filter.length ? { filter } : {}),
      ...(exclude.length ? { exclude } : {}),
      timeoutMultiplier,
      onTest: (engine, _test, _outcome, i, n) => {
        if (i % 50 === 0 || i === n) ctx.info(`wpt: ${engine} ${i}/${n}`);
      },
    },
    openers,
  );
  const lite = results.find((r) => r.engine === 'lite');
  if (!lite) throw new Error('the lite run produced no results');
  const full = results.find((r) => r.engine === 'full') ?? null;
  const { document, disagreements } = buildWptReport({
    generated: today(),
    revision: checkoutRevision(root),
    checkout: sparsePaths(root) ?? ['(full checkout)'],
    include,
    ...(filter.length ? { filter } : {}),
    ...(exclude.length ? { exclude, ...(excludeReason ? { excludeReason } : {}) } : {}),
    profile,
    tests,
    lite,
    full,
    engines,
  });
  const dir = path.join(out, 'wpt');
  await writeJson(path.join(dir, 'wpt-report.json'), redact(document, ctx.cwd));
  // Keep the committed file small: at most DISAGREEMENTS_PER_TEST rows per test file, with the totals.
  const perTest = new Map<string, number>();
  const rows = disagreements.filter((d) => {
    const n = (perTest.get(d.test) ?? 0) + 1;
    perTest.set(d.test, n);
    return n <= DISAGREEMENTS_PER_TEST;
  });
  await writeJson(
    path.join(dir, 'disagreements.json'),
    redact(
      {
        total: disagreements.length,
        perTestLimit: DISAGREEMENTS_PER_TEST,
        omitted: disagreements.length - rows.length,
        tests: [...perTest.entries()].map(([test, count]) => ({ test, disagreements: count })),
        rows,
      },
      ctx.cwd,
    ),
  );
  await writeText(path.join(dir, 'README.md'), redact(wptMarkdown(document), ctx.cwd));

  const s = document.summary;
  if (ctx.flags.json) {
    ctx.json({
      revision: document.wpt.revision,
      tests: s.tests,
      rows: s.rows,
      agreement: s.agreement,
      passRates: { lite: s.passRates.lite.own.rate, full: s.passRates.full.own.rate },
      disagreements: s.disagreements,
    });
  } else {
    ctx.out(
      table([
        ['tests', 'compared', 'lite not run', 'full not run', 'skipped', 'rows', 'agreement', 'lite pass', 'full pass'],
        [
          String(s.tests.discovered),
          String(s.tests.compared),
          String(s.tests.liteNotRun),
          String(s.tests.fullNotRun),
          String(s.tests.skipped),
          String(s.rows.compared),
          pct(s.agreement),
          pct(s.passRates.lite.own.rate),
          pct(s.passRates.full.own.rate),
        ],
      ]),
    );
    ctx.info(`wrote ${path.relative(ctx.cwd, dir) || dir}`);
  }
  return 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------------------------------------------

const COMMIT = /^[0-9a-f]{4,40}$/i;

/** The short hash of the commit checked out in `cwd`, or null (no git, not a repository). */
function gitCommit(cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('git', ['rev-parse', '--short', 'HEAD'], { cwd, timeout: 10_000, windowsHide: true }, (err, stdout) => {
      const hash = String(stdout ?? '').trim();
      resolve(err || !COMMIT.test(hash) ? null : hash);
    });
  });
}

async function dashboard(ctx: CliContext, _args: string[], values: Values): Promise<number> {
  const out = path.resolve(ctx.cwd, str(values.out) ?? 'reports');
  const given = str(values.commit);
  if (given !== undefined && !COMMIT.test(given))
    throw new UsageError(`--commit takes a git commit hash, not "${given}"`);
  const commit = given ?? (await gitCommit(ctx.cwd));
  const result = await generateDashboard(out, {
    generated: today(),
    commit,
    history: values['without-history'] !== true,
    transform: (input) => redact(input, ctx.cwd),
  });
  const e = result.entry;
  if (ctx.flags.json) {
    ctx.json({
      files: result.files,
      profiles: result.profiles,
      entry: e,
      historyEntries: result.history.entries.length,
    });
  } else {
    const rows: string[][] = [['report', 'headline']];
    for (const [label, p] of Object.entries(e.parity))
      rows.push([
        `parity ${label}`,
        `${p.profiles} profiles, partial P mean ${p.partialMean ?? '-'} (${p.partialMin ?? '-'}-${p.partialMax ?? '-'}), bar ${p.barMetMax}/${p.barTotal} met at most`,
      ]);
    if (e.accuracy)
      rows.push([
        'accuracy',
        `${e.accuracy.scored} of ${e.accuracy.profiles} profiles scored, ${e.accuracy.noEvidence} no evidence`,
      ]);
    if (e.wpt) rows.push(['wpt', `agreement ${pct(e.wpt.agreement)} of ${e.wpt.subtests} subtests (${e.wpt.profile})`]);
    if (e.matrix)
      rows.push([
        'capability matrix',
        `${e.matrix.profiles} profiles, ${Object.keys(e.matrix.engines).length} engines`,
      ]);
    if (rows.length === 1) rows.push(['-', 'no reports found']);
    ctx.out(table(rows));
    const rel = (f: string) => path.relative(ctx.cwd, path.join(out, f)) || f;
    ctx.info(
      `wrote ${rel('dashboard')} (${result.profiles + 1} pages)${result.files.includes('history.json') ? ` and ${rel('history.json')} (${result.history.entries.length} entries)` : ''}`,
    );
  }
  return 0;
}

const REPORT_OPTIONS = {
  out: { type: 'string' },
  description: { type: 'string' },
} as const;

export const reportParityCommand: Command = {
  name: 'report parity',
  summary: 'Regenerate the parity reports (lite mode against full mode, ADR 6) under reports/parity',
  usage: parityUsage,
  args: [0, Number.POSITIVE_INFINITY],
  options: {
    ...HOST_OPTIONS,
    ...REPORT_OPTIONS,
    label: { type: 'string' },
    browser: { type: 'string' },
    'executable-path': { type: 'string' },
    headed: { type: 'boolean' },
    'wpt-report': { type: 'string' },
    'without-wpt': { type: 'boolean' },
  },
  run: (ctx, args, values) => parity(ctx, args, values),
};

export const reportAccuracyCommand: Command = {
  name: 'report accuracy',
  summary: 'Regenerate the accuracy reports (against real-hardware GPU captures, ADR 5) under reports/accuracy',
  usage: accuracyUsage,
  args: [0, Number.POSITIVE_INFINITY],
  options: {
    out: { type: 'string' },
    dataset: { type: 'string' },
    'include-inferred': { type: 'boolean' },
  },
  run: (ctx, args, values) => accuracy(ctx, args, values),
};

export const reportMatrixCommand: Command = {
  name: 'report matrix',
  summary:
    'Regenerate the capability matrix (ADR 10 statuses per profile and engine, with reason codes) under reports/capability-matrix',
  usage: matrixUsage,
  args: [0, Number.POSITIVE_INFINITY],
  options: {
    ...HOST_OPTIONS,
    out: { type: 'string' },
    reports: { type: 'string' },
    browser: { type: 'string' },
    'executable-path': { type: 'string' },
    headed: { type: 'boolean' },
  },
  run: (ctx, args, values) => matrix(ctx, args, values),
};

export const reportWptCommand: Command = {
  name: 'report wpt',
  summary: 'Run web-platform-tests in lite and full mode and write the agreement (plans/08, ADR 6) under reports/wpt',
  usage: wptUsage,
  args: [0, 1],
  options: {
    out: { type: 'string' },
    'wpt-dir': { type: 'string' },
    include: { type: 'string', multiple: true },
    exclude: { type: 'string', multiple: true },
    'exclude-reason': { type: 'string' },
    filter: { type: 'string', multiple: true },
    'executable-path': { type: 'string' },
    headed: { type: 'boolean' },
    'lite-only': { type: 'boolean' },
    'timeout-multiplier': { type: 'string' },
  },
  run: (ctx, args, values) => wpt(ctx, args, values),
};

export const reportDashboardCommand: Command = {
  name: 'report dashboard',
  summary:
    'Regenerate the static dashboard (reports/dashboard) and append to reports/history.json from the JSON reports; no browser',
  usage: dashboardUsage,
  args: [0, 0],
  options: {
    out: { type: 'string' },
    commit: { type: 'string' },
    'without-history': { type: 'boolean' },
  },
  run: (ctx, args, values) => dashboard(ctx, args, values),
};
