/**
 * `devicelab launch <profile>` (plans/09 "CLI"): with `--dry-run`, the launch plan (plans/04 §4); without it, a headed
 * session for manual exploration through `launch()` and @devicelab/full's session lifecycle, closed on Ctrl+C.
 *
 * `--capture <out.json>` (PLAN.md M2 "the harvest probe"): instead of waiting, the session runs the GPU capture kit in
 * one of its pages (`env.capture()`), writes the capture to <out.json> (scene PNGs next to it), compares it with the
 * profile through @devicelab/validate, prints the comparison and closes; the final report carries the comparison as
 * evidence. Exit code 1 when the comparison's verdict is `fail`, as `devicelab compare`.
 */
import path from 'node:path';
import type { LaunchPlan } from '@devicelab/full';
import { REPORT_STATUSES } from '@devicelab/schema';
import {
  type DeviceLabConfig,
  type Environment,
  launch,
  type Report,
  reasonText,
  type SessionCaptureResult,
} from 'devicelab';
import { UsageError } from '../context.js';
import { plural, table } from '../format.js';
import { type Command, HOST_OPTIONS, hostFromFlags, parseSets, profileArgument, str, strs } from './shared.js';

const usage =
  'devicelab launch <profile> [--dry-run] [--engine auto|full|lite] [--host-gpu vendor:device[:driver]] [--host-os <os>] [--host-os-version <v>] [--headless] [--executable-path <exe>] [--build stock|devicelab-chromium] [--cdp-transport pipe|websocket] [--evidence-store <dir>] [--set path=value]... [--capture <out.json> [--capture-mode quick|perf] [--capture-scenes all|<id>,...]] [--json]';

/** Counts per ADR 0010 status (zero counts left out), plus how many values are predictions (`fidelity: predicted`). */
function summaryLine(report: Report): string {
  const s = report.summary();
  const counts = REPORT_STATUSES.filter((k) => s[k] > 0 || k === 'exact').map((k) => `${s[k]} ${k}`);
  const predicted = s.byFidelity.predicted ?? 0;
  return `${counts.join(' · ')}${predicted ? ` (${predicted} predicted: inferred profile values)` : ''}`;
}

function hostText(plan: LaunchPlan): string {
  const h = plan.host;
  const gpu = h.gpu
    ? `gpu ${h.gpu.vendorId}:${h.gpu.deviceId}${h.gpu.driverVersion ? ` driver ${h.gpu.driverVersion}` : ''}`
    : 'no host GPU given';
  return `${h.os} ${h.arch}${h.osVersion ? ` ${h.osVersion}` : ''}, ${gpu}`;
}

export function renderPlan(env: Environment): string {
  const { plan } = env;
  const report = env.report();
  const doc = report.toJSON();
  const lines: string[] = [];
  lines.push(`launch plan${env.dryRun ? ' (dry run)' : ''}: ${plan.profileId}`);
  lines.push(
    table([
      ['engine', `${doc.engine.kind} (${doc.engine.reason})`],
      ['browser', `${plan.browser.name} ${plan.browser.version} (${plan.browser.channel}, ${plan.browser.source})`],
      ['host', hostText(plan)],
      ['gpu tier', plan.gpu.tier],
      ['data', `chromium ${plan.dataRevision.chromium}, devtools protocol ${plan.dataRevision.devtoolsProtocol}`],
    ]),
  );
  lines.push('command line');
  for (const a of plan.args) lines.push(`  ${a}`);
  lines.push(
    `policies (${plan.policies.length})${plan.policies.length ? `: ${plan.policies.map((p) => p.name).join(', ')}` : ''}`,
  );
  const prefKeys = Object.keys(plan.preferences);
  lines.push(`preferences: ${prefKeys.length ? prefKeys.join(', ') : 'none'}`);
  lines.push(`cdp commands (${plan.cdp.length})`);
  for (const c of plan.cdp) lines.push(`  ${c.method} (${c.target}, ${c.phase}) <- ${c.fields.join(', ')}`);
  lines.push(
    `entries: ${summaryLine(report)}${env.dryRun ? ' (planned: nothing is exact until a session reads it back)' : ''}`,
  );
  // Entries that are not exact, or exact but only predicted; in a dry run the planned-exact ones are summarised.
  const shown = Object.entries(doc.entries).filter(
    ([, e]) =>
      (e.status !== 'exact' || e.fidelity === 'predicted') &&
      !(env.dryRun && e.expected === 'exact' && e.reason?.code === 'no-evidence'),
  );
  const awaiting = Object.values(doc.entries).filter(
    (e) => e.expected === 'exact' && e.reason?.code === 'no-evidence',
  ).length;
  if (env.dryRun && awaiting)
    lines.push(`  ${plural(awaiting, 'entry', 'entries')} expected exact, awaiting read-back`);
  if (shown.length) {
    lines.push(
      table([
        ['field', 'status', 'expected', 'fidelity', 'mechanism', 'reason'],
        ...shown.map(([k, e]) => [k, e.status, e.expected, e.fidelity, e.mechanismDetail, reasonText(e)]),
      ]),
    );
  }
  const warnings = doc.warnings;
  if (warnings.length) {
    lines.push(`warnings (${warnings.length})`);
    for (const w of warnings) lines.push(`  ${w}`);
  }
  const stored = storedEvidenceLine(report);
  if (stored) lines.push(stored);
  const findings = doc.profile.findings;
  if (findings.length)
    lines.push(`profile rules: ${plural(findings.length, 'finding')} (devicelab profile check ${plan.profileId})`);
  return lines.join('\n');
}

/** The line printed when the session closes, with what the evidence store did for the final report. */
function closedText(env: Environment, final: Report): string {
  const stored = storedEvidenceLine(final);
  return `session ${env.id} closed: ${summaryLine(final)}${stored ? `\n${stored}` : ''}`;
}

/** What the evidence store did for the report (absent when the store is off). */
export function storedEvidenceLine(report: Report): string | undefined {
  const s = report.toJSON().storedEvidence;
  if (!s) return undefined;
  const list = (fields: string[]) => (fields.length ? fields.join(', ') : 'none');
  const parts = [`evidence store ${s.dir}: ${plural(Object.keys(s.persisted).length, 'session record')} stored`];
  if (s.error) parts.push(`error: ${s.error}`);
  else if (!s.reuse) parts.push('stored evidence not applied (evidence.reuse false)');
  else {
    parts.push(`exact from stored evidence: ${list(s.reused)}`);
    if (s.stale.length) parts.push(`stale stored evidence only: ${list(s.stale)}`);
    if (s.mismatched.length) parts.push(`lowered by stored evidence: ${list(s.mismatched)}`);
  }
  return parts.join('; ');
}

const ENGINES = ['auto', 'full', 'lite'];
const BUILDS = ['stock', 'devicelab-chromium'];

/** What `--capture` prints: where the capture went, the comparison, and what it changed in the report. */
export function renderCapture(result: SessionCaptureResult, cwd: string): string {
  const { summary } = result;
  const lines = [
    `capture ${summary.captureId} (kit ${summary.kitVersion ?? '?'}, schema ${summary.schemaVersion})${result.file ? ` written to ${path.relative(cwd, result.file) || result.file}` : ''}`,
  ];
  if (result.capture.pageError) lines.push(`  page error: ${result.capture.pageError}`);
  const c = summary.compare;
  if (!c) {
    lines.push(`compare: not run (${summary.compareError ?? 'no comparison'})`);
    return lines.join('\n');
  }
  const counts = Object.entries(c.counts)
    .map(([k, v]) => `${v} ${k}`)
    .join(' · ');
  const host = c.hostGpu.device
    ? `${c.hostGpu.vendor}:${c.hostGpu.device}${c.hostGpu.name ? ` ${c.hostGpu.name}` : ''}`
    : 'unknown';
  lines.push(`compare with the profile: verdict ${c.verdict} (${counts})`);
  lines.push(
    `  host GPU ${host}; same model as the profile: ${c.sameModel === null ? 'unknown' : c.sameModel ? 'yes' : 'no'}`,
  );
  lines.push(`  preconditions: ${c.preconditions.map((p) => `${p.check} ${p.ok ? 'ok' : 'not met'}`).join(' · ')}`);
  if (c.failingFields.length)
    lines.push(`  failing fields: ${c.failingFields.map((f) => f.split('#')[1] ?? f).join(', ')}`);
  if (c.hostLimitedFields.length)
    lines.push(`  host-limited fields: ${c.hostLimitedFields.map((f) => f.split('#')[1] ?? f).join(', ')}`);
  const promoted = summary.entries.filter((e) => e.to === 'exact' && e.from !== 'exact').map((e) => e.field);
  const lowered = summary.entries
    .filter((e) => e.from !== e.to && e.to !== 'exact')
    .map((e) => `${e.field} (${e.from} -> ${e.to})`);
  lines.push(
    `report: ${plural(summary.evidence.length, 'evidence record')} (probe) for ${plural(summary.entries.length, 'entry', 'entries')}; exact from the capture: ${promoted.length ? promoted.join(', ') : 'none'}${lowered.length ? `; changed: ${lowered.join(', ')}` : ''}`,
  );
  return lines.join('\n');
}

/** Waits for Ctrl+C or SIGTERM. */
function waitForSignal(): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      process.off('SIGINT', done);
      process.off('SIGTERM', done);
      resolve();
    };
    process.once('SIGINT', done);
    process.once('SIGTERM', done);
  });
}

export const launchCommand: Command = {
  name: 'launch',
  summary: 'Plan (--dry-run) or open a browser session with the profile applied',
  usage,
  args: [0, 1],
  options: {
    ...HOST_OPTIONS,
    'dry-run': { type: 'boolean' },
    engine: { type: 'string' },
    headless: { type: 'boolean' },
    'executable-path': { type: 'string' },
    build: { type: 'string' },
    'cdp-transport': { type: 'string' },
    'evidence-store': { type: 'string' },
    set: { type: 'string', multiple: true },
    profile: { type: 'string' },
    capture: { type: 'string' },
    'capture-mode': { type: 'string' },
    'capture-scenes': { type: 'string' },
  },
  async run(ctx, args, values) {
    const id = await profileArgument(ctx, args, values, usage);
    const engine = str(values.engine);
    if (engine !== undefined && !ENGINES.includes(engine))
      throw new UsageError('--engine must be auto, full or lite', usage);
    const transport = str(values['cdp-transport']);
    if (transport !== undefined && transport !== 'pipe' && transport !== 'websocket') {
      throw new UsageError('--cdp-transport must be pipe or websocket', usage);
    }
    const dryRun = values['dry-run'] === true;
    const build = str(values.build);
    if (build !== undefined && !BUILDS.includes(build))
      throw new UsageError('--build must be stock or devicelab-chromium', usage);
    const captureOut = str(values.capture);
    const captureMode = str(values['capture-mode']);
    const captureScenes = str(values['capture-scenes']);
    if (captureOut === undefined && (captureMode !== undefined || captureScenes !== undefined))
      throw new UsageError('--capture-mode and --capture-scenes go with --capture <out.json>', usage);
    if (captureOut !== undefined && dryRun) throw new UsageError('--capture needs a session, not --dry-run', usage);
    if (captureOut !== undefined && engine === 'lite')
      throw new UsageError('--capture runs in a full-mode session (the lite engine has no GPU capture)', usage);
    if (captureMode !== undefined && captureMode !== 'quick' && captureMode !== 'perf')
      throw new UsageError('--capture-mode must be quick or perf', usage);
    // CLI flags layer: `devicelab launch` opens a headed window unless --headless (plans/09).
    const executablePath = str(values['executable-path']);
    // --evidence-store <dir>: the configuration's evidence.store from the command line (evidence.ts in devicelab).
    const evidenceStore = str(values['evidence-store']);
    if (evidenceStore === '') throw new UsageError('--evidence-store needs a directory', usage);
    const cliConfig: DeviceLabConfig = {
      ...ctx.cliConfig,
      ...(engine === undefined ? {} : { engine: engine as DeviceLabConfig['engine'] & string }),
      full: {
        headless: values.headless === true,
        ...(executablePath === undefined ? {} : { executablePath }),
        ...(build === undefined ? {} : { build: build as 'stock' | 'devicelab-chromium' }),
        ...(transport === undefined ? {} : { cdpTransport: transport as 'pipe' | 'websocket' }),
      },
      ...(evidenceStore === undefined ? {} : { evidence: { store: evidenceStore } }),
    };
    const host = hostFromFlags(values);
    const overrides = parseSets(strs(values.set));
    const env = await launch(id, {
      dryRun,
      cwd: ctx.cwd,
      env: ctx.env,
      cliConfig,
      ...(ctx.flags.config === undefined ? {} : { config: ctx.flags.config }),
      ...(host ? { host } : {}),
      ...(overrides ? { overrides: overrides as never } : {}),
      ...(ctx.deps.launcher || ctx.deps.detect
        ? {
            hooks: {
              ...(ctx.deps.launcher ? { launcher: ctx.deps.launcher } : {}),
              ...(ctx.deps.detect ? { detect: ctx.deps.detect } : {}),
            },
          }
        : {}),
    });

    if (dryRun) {
      if (ctx.flags.json) ctx.json({ plan: env.plan, report: env.report().toJSON() });
      else ctx.out(renderPlan(env));
      return 0;
    }

    if (captureOut !== undefined) {
      // One step: capture, compare, close. The final report carries the comparison as evidence.
      let code = 0;
      try {
        if (!ctx.flags.json) ctx.out(renderPlan(env));
        // `--capture-scenes all`: every DOM scene of the manifest; otherwise a comma-separated list of scene ids.
        const scenes =
          captureScenes === undefined
            ? undefined
            : captureScenes === 'all'
              ? true
              : captureScenes.split(',').filter(Boolean);
        const result = await env.capture({
          out: path.resolve(ctx.cwd, captureOut),
          ...(captureMode === undefined ? {} : { mode: captureMode as 'quick' | 'perf' }),
          ...(scenes === undefined ? {} : { scenes }),
        });
        if (!ctx.flags.json) ctx.out(renderCapture(result, ctx.cwd));
        if (result.summary.compare?.verdict === 'fail') code = 1;
      } finally {
        const final = await env.close();
        if (ctx.flags.json) ctx.json(final.toJSON());
        else ctx.out(closedText(env, final));
      }
      return code;
    }

    try {
      if (!ctx.flags.json) {
        ctx.out(renderPlan(env));
        ctx.out(`session ${env.id} running (${env.session?.sessionRoot}); press Ctrl+C to close`);
      }
      await (ctx.deps.waitForStop ?? waitForSignal)(env);
    } finally {
      const final = await env.close();
      if (ctx.flags.json) ctx.json(final.toJSON());
      else ctx.out(closedText(env, final));
    }
    return 0;
  },
};
