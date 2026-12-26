/**
 * `devicelab perf calibrate`: runs the devicelab CPU suite (plans/07-performance.md A2) in an installed
 * Chromium-family browser (Microsoft Edge by default) and writes the host calibration record. The browser is started
 * headless with a fresh temporary user-data-dir, closed afterwards and the directory removed, also on failure or
 * Ctrl+C. The record names the CPU model and core count but no host name, user name, serial number or path.
 *
 * `--throttle-rate <r>` runs the suite under CDP CPU throttling instead: the closed-loop verification record that
 * `devicelab perf plan --verification` takes.
 */
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type CalibrationRecord,
  type CalibrationRunOptions,
  CdpError,
  CPU_CATEGORIES,
  CPU_SUITE_WORKLOADS,
  defaultRecordPath,
  parseCalibrationRecord,
  QUICK_CALIBRATION,
  QUIET_HOST_MAX_BUSY,
  runCalibration,
  WINDOWS_EDGE_PATH,
  weakerPolicy,
} from '@devicelab/perf';
import { devicelabError } from 'devicelab';
import { UsageError } from '../context.js';
import { table } from '../format.js';
import { type Command, str } from './shared.js';

const usage =
  'devicelab perf calibrate [--out <file>] [--browser <chromium-executable>] [--quick] [--throttle-rate <r>] [--json]';

const pct = (v: number, digits = 1) => `${(v * 100).toFixed(digits)}%`;
const fmt = (v: number) => (v >= 100 ? v.toFixed(1) : v >= 10 ? v.toFixed(2) : v.toFixed(3));

/** Human summary of a record: per category median, 95% interval and its width, CV, runs and verdict. */
export function summariseRecord(r: CalibrationRecord): string[] {
  const lines = [
    `host: ${r.host.cpu}, ${r.host.logicalProcessors} logical processors, ${r.host.arch}, ${r.host.os}, ${r.host.memoryGB} GB`,
    `browser: ${r.browser.name} ${r.browser.version}${r.browser.headless ? ' (headless)' : ''}; suite ${r.suite.id} v${r.suite.version} at scale ${r.suite.scale}; ${r.shaping.mechanism === 'none' ? 'no shaping' : `CDP CPU throttling x${r.shaping.rate}`}`,
    `passes: ${r.policy.warmUpRuns} warm-up + ${r.measuredPasses} measured (policy ${r.policy.minRuns} to ${r.policy.maxRuns} runs, CV limit ${pct(r.policy.maxCv)}) in ${(r.durationMs / 1000).toFixed(1)} s; host busy ${pct(r.load.busyBefore, 0)} before, ${pct(r.load.busyAfter, 0)} after`,
  ];
  const rows: string[][] = [['category', 'median', '95% CI', 'CI width', 'CV', 'runs', 'verdict']];
  for (const c of CPU_CATEGORIES) {
    const k = r.categories[c];
    rows.push([
      c,
      fmt(k.median),
      `[${fmt(k.ci95[0])}, ${fmt(k.ci95[1])}]`,
      pct(k.ci95RelWidth),
      pct(k.cv),
      String(k.runs.length),
      k.verdict,
    ]);
  }
  const cw = (r.combined.ci95[1] - r.combined.ci95[0]) / r.combined.score;
  rows.push([
    'combined',
    fmt(r.combined.score),
    `[${fmt(r.combined.ci95[0])}, ${fmt(r.combined.ci95[1])}]`,
    pct(cw),
    '',
    '',
    '',
  ]);
  lines.push(table(rows));
  return lines;
}

/** Warnings about a record: noisy categories, a busy host, a shortened policy, unstable workloads. */
export function recordWarnings(r: CalibrationRecord): string[] {
  const out: string[] = [];
  for (const c of CPU_CATEGORIES) {
    const k = r.categories[c];
    if (k.verdict === 'noisy-host') {
      out.push(
        `${c}: CV ${pct(k.cv)} stayed above ${pct(r.policy.maxCv)} after ${k.runs.length} runs; the host is noisy in this category and gives it no rate (plans/07 A2 step 3)`,
      );
    }
  }
  if (r.load.busyBefore > QUIET_HOST_MAX_BUSY) {
    out.push(
      `host was ${pct(r.load.busyBefore, 0)} busy before the suite (quiet: at most ${pct(QUIET_HOST_MAX_BUSY, 0)}); rates from this record are approximate`,
    );
  }
  const weaker = weakerPolicy(r.policy);
  if (weaker.length)
    out.push(`shortened repetition policy (${weaker.join(', ')}): rates from this record are approximate`);
  const unstable = Object.entries(r.workloads)
    .filter(([, w]) => !w.deterministic)
    .map(([id]) => id);
  if (unstable.length) out.push(`workloads with changing checksums across passes: ${unstable.join(', ')}`);
  return out;
}

export const perfCalibrate: Command = {
  name: 'perf calibrate',
  summary: 'Run the CPU calibration suite in an installed Edge/Chromium and write the host calibration record',
  usage,
  args: [0, 0],
  options: {
    out: { type: 'string' },
    browser: { type: 'string' },
    quick: { type: 'boolean' },
    'throttle-rate': { type: 'string' },
  },
  async run(ctx, _args, values) {
    const given = str(values.browser);
    if (values.browser !== undefined && !given)
      throw new UsageError('--browser needs the path of a browser executable');
    if (given !== undefined && !existsSync(given)) throw new UsageError(`--browser: no such file "${given}"`);
    let browser = given;
    if (browser === undefined) {
      if (process.platform !== 'win32') {
        throw new UsageError('--browser is required on this OS (the default is the Windows Microsoft Edge path)');
      }
      if (!existsSync(WINDOWS_EDGE_PATH)) {
        throw devicelabError('EB_COMPONENT_MISSING', `Microsoft Edge not found at ${WINDOWS_EDGE_PATH}`, {
          fix: 'install Microsoft Edge or pass --browser <path of a Chromium-family browser>',
        });
      }
      browser = WINDOWS_EDGE_PATH;
    }
    const rateText = str(values['throttle-rate']);
    let throttleRate: number | undefined;
    if (rateText !== undefined) {
      throttleRate = Number(rateText);
      if (!Number.isFinite(throttleRate) || throttleRate < 1) {
        throw new UsageError(`--throttle-rate must be a number >= 1 (CDP cannot speed a CPU up), got "${rateText}"`);
      }
    }
    const quick = values.quick === true;
    const outFlag = str(values.out);
    if (values.out !== undefined && !outFlag) throw new UsageError('--out needs a file path');

    const options: CalibrationRunOptions = {
      executablePath: browser,
      ...(quick ? { scale: QUICK_CALIBRATION.scale as number, policy: { ...QUICK_CALIBRATION.policy } } : {}),
      ...(throttleRate !== undefined ? { throttleRate } : {}),
      onProgress: (line) => ctx.info(line),
    };
    const ac = new AbortController();
    const onSignal = () => ac.abort();
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    options.signal = ac.signal;
    ctx.info(
      `calibrating with ${path.basename(browser)}${quick ? ' (quick: scale 0.3, at most 6 runs)' : ''}${throttleRate !== undefined ? ` under CDP throttling x${throttleRate}` : ''}: ${CPU_SUITE_WORKLOADS.length} workloads in ${CPU_CATEGORIES.join(', ')}; keep the machine idle`,
    );
    let record: CalibrationRecord;
    try {
      record = parseCalibrationRecord(await (ctx.deps.calibrate ?? runCalibration)(options));
    } catch (e) {
      if (e instanceof CdpError) {
        throw devicelabError('EB_BROWSER_LAUNCH', `calibration run failed: ${e.message}`, {
          cause: e,
          fix: 'check that the browser starts headless with --remote-debugging-port, and that nothing else loads the machine',
        });
      }
      throw e;
    } finally {
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
    }

    const file = path.resolve(ctx.cwd, outFlag ?? defaultRecordPath(record));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    const warnings = recordWarnings(record);
    if (ctx.flags.json) {
      ctx.json({ file, warnings, record });
      return 0;
    }
    ctx.out(
      [
        `CPU calibration record written to ${file}`,
        ...summariseRecord(record),
        ...warnings.map((w) => `warning: ${w}`),
        'scores are devicelab suite throughput (higher is faster); a rate needs target scores on the same suite (devicelab perf plan --calibration <file> --evidence <file>)',
      ].join('\n'),
    );
    return 0;
  },
};
