/**
 * `devicelab report parity|accuracy`: regenerates the parity reports (lite mode against full mode, ADR 6) and the
 * accuracy reports (profiles and devicelab sessions against real hardware, ADR 5) under `reports/` (PLAN.md M3
 * "first accuracy and parity reports").
 *
 * - `report parity [<profile>...] [--label <name>] [--executable-path <exe>]`: launches each profile twice in full mode
 *   and once in lite mode, compares the applied reports (@devicelab/validate `engineParityReport`) and writes
 *   `<out>/parity/<label>/<profile>.json`, then rewrites `<out>/parity/README.md` from every run directory. Every
 *   full-mode launch gets a fresh temporary sessions directory (which holds the user-data-dir), removed afterwards.
 * - `report accuracy [<profile>...] [--dataset <dir>]`: compares the GPU dataset captures with each profile
 *   (@devicelab/validate `accuracyReport`) and writes `<out>/accuracy/<profile>.json` and `<out>/accuracy/README.md`.
 *
 * The files never carry machine names, user names or paths: the reports keep browser names and versions only, and
 * every string is checked (`redact`) before it is written.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { DatasetRecordsFile } from '@devicelab/validate';
import {
  type AccuracyProfileReport,
  accuracyMarkdown,
  accuracyReport,
  type EngineParityReport,
  type EvidenceCapture,
  type EvidenceSet,
  engineParityReport,
  gpuProfileFromResolved,
  type ParityRun,
  parityMarkdown,
} from '@devicelab/validate';
import { type DeviceLabConfig, launch } from 'devicelab';
import { type CliContext, UsageError } from '../context.js';
import { table } from '../format.js';
import { type Command, HOST_OPTIONS, hostFromFlags, resolveForCommand, str, type Values } from './shared.js';

const parityUsage =
  'devicelab report parity [<profile>...] [--browser <name>] [--out <dir>] [--label <name>] [--description <text>] [--executable-path <exe>] [--headed] [--host-gpu vendor:device[:driver]] [--json]';
const accuracyUsage =
  'devicelab report accuracy [<profile>...] [--out <dir>] [--dataset <dir>] [--include-inferred] [--json]';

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
  const hooks =
    ctx.deps.launcher || ctx.deps.detect || ctx.deps.executableVersion
      ? {
          ...(ctx.deps.launcher ? { launcher: ctx.deps.launcher } : {}),
          ...(ctx.deps.detect ? { detect: ctx.deps.detect } : {}),
          ...(ctx.deps.executableVersion ? { executableVersion: ctx.deps.executableVersion } : {}),
        }
      : undefined;

  const reports: EngineParityReport[] = [];
  const failed: { id: string; error: string }[] = [];
  for (const id of ids) {
    ctx.info(`parity ${id}`);
    try {
      const fullRun = async () => {
        const sessionsDir = await mkdtemp(path.join(os.tmpdir(), 'devicelab-parity-'));
        try {
          const cliConfig: DeviceLabConfig = {
            ...ctx.cliConfig,
            engine: 'full',
            full: { headless, sessionsDir, ...(executablePath === undefined ? {} : { executablePath }) },
          };
          const env = await launch(id, {
            cwd: ctx.cwd,
            env: ctx.env,
            cliConfig,
            ...(ctx.flags.config === undefined ? {} : { config: ctx.flags.config }),
            ...(host ? { host } : {}),
            ...(hooks ? { hooks } : {}),
          });
          return (await env.close()).toJSON();
        } finally {
          await rm(sessionsDir, { recursive: true, force: true });
        }
      };
      const full = await fullRun();
      const fullRepeat = await fullRun();
      const liteEnv = await launch(id, {
        engine: 'lite',
        cwd: ctx.cwd,
        env: ctx.env,
        cliConfig: ctx.cliConfig,
        ...(ctx.flags.config === undefined ? {} : { config: ctx.flags.config }),
      });
      let lite: ReturnType<ReturnType<typeof liteEnv.report>['toJSON']>;
      try {
        lite = liteEnv.report().toJSON();
      } finally {
        await liteEnv.close();
      }
      reports.push(engineParityReport(lite, full, { fullRepeat }));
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
      })),
      failed,
    });
  } else {
    ctx.out(
      table([
        ['profile', 'profile values', 'report parity', 'partial P', 'failed'],
        ...reports.map((r) => [
          r.profile.id,
          pct(r.areas.find((a) => a.area === 'profile-values')?.score),
          pct(r.areas.find((a) => a.area === 'developer-experience')?.score),
          r.partialScore === null ? '-' : r.partialScore.toFixed(2),
          String(r.totals.failed),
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
