/**
 * `devicelab launch <profile>` (plans/09 "CLI"): with `--dry-run`, the launch plan (plans/04 §4); without it, a headed
 * session for manual exploration through `launch()` and @devicelab/full's session lifecycle, closed on Ctrl+C.
 */
import type { LaunchPlan } from '@devicelab/full';
import { REPORT_STATUSES } from '@devicelab/schema';
import { type DeviceLabConfig, type Environment, launch, type Report, reasonText } from 'devicelab';
import { UsageError } from '../context.js';
import { plural, table } from '../format.js';
import { type Command, HOST_OPTIONS, hostFromFlags, parseSets, profileArgument, str, strs } from './shared.js';

const usage =
  'devicelab launch <profile> [--dry-run] [--engine auto|full|lite] [--host-gpu vendor:device[:driver]] [--host-os <os>] [--host-os-version <v>] [--headless] [--executable-path <exe>] [--cdp-transport pipe|websocket] [--set path=value]... [--json]';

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
  const findings = doc.profile.findings;
  if (findings.length)
    lines.push(`profile rules: ${plural(findings.length, 'finding')} (devicelab profile check ${plan.profileId})`);
  return lines.join('\n');
}

const ENGINES = ['auto', 'full', 'lite'];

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
    'cdp-transport': { type: 'string' },
    set: { type: 'string', multiple: true },
    profile: { type: 'string' },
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
    // CLI flags layer: `devicelab launch` opens a headed window unless --headless (plans/09).
    const executablePath = str(values['executable-path']);
    const cliConfig: DeviceLabConfig = {
      ...ctx.cliConfig,
      ...(engine === undefined ? {} : { engine: engine as DeviceLabConfig['engine'] & string }),
      full: {
        headless: values.headless === true,
        ...(executablePath === undefined ? {} : { executablePath }),
        ...(transport === undefined ? {} : { cdpTransport: transport as 'pipe' | 'websocket' }),
      },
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

    try {
      if (!ctx.flags.json) {
        ctx.out(renderPlan(env));
        ctx.out(`session ${env.id} running (${env.session?.sessionRoot}); press Ctrl+C to close`);
      }
      await (ctx.deps.waitForStop ?? waitForSignal)(env);
    } finally {
      const final = await env.close();
      if (ctx.flags.json) ctx.json(final.toJSON());
      else ctx.out(`session ${env.id} closed: ${summaryLine(final)}`);
    }
    return 0;
  },
};
