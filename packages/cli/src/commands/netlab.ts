/**
 * `devicelab netlab list` and `devicelab netlab run [scenario...] [--pack <name>]`: the @devicelab/netlab TLS, HTTP,
 * fault and shaping scenarios, run locally. Each run creates a test CA in a temporary directory (removed afterwards),
 * serves each scenario on 127.0.0.1 and checks every expectation with a node client. No outside network is involved.
 *
 * `--pack <name>` (repeatable) adds a named scenario pack (`tls-basics`, `faults`, `shaping`, ...); scenario ids and
 * packs combine, in pack order then argument order, without duplicates.
 *
 * `--browser <path>` checks the scenarios' Chromium-family browser expectations instead, in that browser (Edge,
 * Chrome, Chromium), launched headless per scenario with a temporary user-data-dir and per-launch switches only.
 */
import { existsSync } from 'node:fs';
import {
  builtinScenarios,
  compareProbeResult,
  createLabPki,
  type LabPki,
  type LabServer,
  packScenarios,
  probeExpectation,
  runScenarioInBrowser,
  type Scenario,
  type ScenarioExpectation,
  scenarioPacks,
  startLabServer,
} from '@devicelab/netlab';
import { devicelabError } from 'devicelab';
import { UsageError } from '../context.js';
import { table } from '../format.js';
import { type Command, str, strs, unknownId } from './shared.js';

export interface ExpectationResult {
  scenario: string;
  expectation: string;
  pass: boolean;
  /** What did not match; empty when the expectation passed. */
  problems: string[];
  observed: unknown;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function check(server: LabServer, scenario: Scenario, e: ScenarioExpectation, pki: LabPki) {
  const before = server.connections.length;
  const problems: string[] = [];
  let observed: unknown;
  try {
    const result = await probeExpectation(server, e, pki);
    // Large bodies (shaping routes) are summarised, not echoed.
    observed = result.ok && result.body.length > 256 ? { ...result, body: `(${result.body.length} bytes)` } : result;
    problems.push(...compareProbeResult(e, result));
    const want = e.outcome;
    if (!want.ok && !result.ok && want.serverSeesTlsError) {
      for (let i = 0; i < 40 && server.connections.length <= before; i++) await sleep(25);
      const last = server.connections.length > before ? server.connections.at(-1) : undefined;
      if (!last || last.ok) problems.push('server logged no failed handshake');
    }
  } catch (err) {
    problems.push(`probe failed: ${(err as Error).message}`);
  }
  const r: ExpectationResult = {
    scenario: scenario.id,
    expectation: e.name,
    pass: problems.length === 0,
    problems,
    observed,
  };
  return r;
}

export const netlabList: Command = {
  name: 'netlab list',
  summary: 'Network lab scenarios (TLS, HTTP, faults, shaping) and scenario packs',
  usage: 'devicelab netlab list [--packs] [--json]',
  args: [0, 0],
  options: { packs: { type: 'boolean' } },
  async run(ctx, _args, values) {
    if (values.packs === true) {
      if (ctx.flags.json) {
        ctx.json(scenarioPacks.map((p) => ({ id: p.id, description: p.description, scenarios: [...p.scenarios] })));
        return 0;
      }
      ctx.out(
        [
          `${scenarioPacks.length} packs`,
          table(scenarioPacks.map((p) => [p.id, `${p.scenarios.length} scenarios`, p.description])),
        ].join('\n'),
      );
      return 0;
    }
    if (ctx.flags.json) {
      ctx.json(
        builtinScenarios.map((s) => ({
          id: s.id,
          description: s.description,
          reference: s.reference,
          packs: scenarioPacks.filter((p) => p.id !== 'all' && p.scenarios.includes(s.id)).map((p) => p.id),
          expectations: s.expect.map((e) => e.name),
        })),
      );
      return 0;
    }
    ctx.out(
      [
        `${builtinScenarios.length} scenarios`,
        table(builtinScenarios.map((s) => [s.id, `${s.expect.length} expectations`, s.description])),
        `packs: ${scenarioPacks.map((p) => p.id).join(', ')} (devicelab netlab list --packs)`,
      ].join('\n'),
    );
    return 0;
  },
};

export const netlabRun: Command = {
  name: 'netlab run',
  summary: 'Runs network lab scenarios or packs on 127.0.0.1 with a temporary test CA; pass/fail per expectation',
  usage: 'devicelab netlab run [scenario...] [--pack <name>]... [--browser <chromium-executable>] [--json]',
  args: [0, Number.POSITIVE_INFINITY],
  options: { browser: { type: 'string' }, pack: { type: 'string', multiple: true } },
  async run(ctx, args, values) {
    const known = builtinScenarios.map((s) => s.id);
    for (const id of args) if (!known.includes(id)) throw unknownId('scenario', id, known);
    const packIds = strs(values.pack);
    if (values.pack !== undefined && packIds.some((p) => p === '')) throw new UsageError('--pack needs a pack name');
    const fromPacks: Scenario[] = [];
    for (const id of packIds) {
      const scenarios = packScenarios(id);
      if (!scenarios)
        throw unknownId(
          'pack',
          id,
          scenarioPacks.map((p) => p.id),
        );
      fromPacks.push(...scenarios);
    }
    const chosen = [...fromPacks, ...builtinScenarios.filter((s) => args.includes(s.id))];
    const selected = chosen.length ? [...new Set(chosen)] : builtinScenarios;
    const browser = str(values.browser);
    if (values.browser !== undefined && !browser)
      throw new UsageError('--browser needs the path of a browser executable');
    if (browser !== undefined && !existsSync(browser)) throw new UsageError(`--browser: no such file "${browser}"`);

    let pki: LabPki;
    try {
      pki = createLabPki();
    } catch (err) {
      throw devicelabError('EB_COMPONENT_MISSING', `cannot create the lab test CA: ${(err as Error).message}`, {
        fix: 'install openssl or set NETLAB_OPENSSL to its path',
        cause: err,
      });
    }
    const results: ExpectationResult[] = [];
    const products = new Set<string>();
    try {
      for (const scenario of selected) {
        if (browser !== undefined) {
          const run = await runScenarioInBrowser(scenario, { family: 'chromium', executablePath: browser }, { pki });
          for (const p of run.products) products.add(p);
          for (const r of run.results) {
            results.push({
              scenario: r.scenario,
              expectation: r.expectation,
              pass: r.pass,
              problems: [...r.problems],
              observed: r.observed,
            });
          }
          continue;
        }
        const server = await startLabServer(scenario, pki);
        try {
          for (const e of scenario.expect) results.push(await check(server, scenario, e, pki));
        } finally {
          await server.close();
        }
      }
    } finally {
      pki.dispose();
    }

    const failed = results.filter((r) => !r.pass).length;
    if (ctx.flags.json) {
      ctx.json({
        packs: packIds,
        scenarios: selected.map((s) => s.id),
        client: browser !== undefined ? { browser: [...products] } : 'node',
        passed: results.length - failed,
        failed,
        results,
      });
    } else {
      const lines: string[] = [];
      for (const scenario of selected) {
        lines.push(`${scenario.id}: ${scenario.description}`);
        for (const r of results.filter((x) => x.scenario === scenario.id)) {
          lines.push(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.expectation}`);
          for (const p of r.problems) lines.push(`        ${p}`);
        }
      }
      if (browser !== undefined) lines.push(`browser: ${[...products].join(', ') || 'none started'}`);
      lines.push(`${results.length - failed} passed, ${failed} failed`);
      ctx.out(lines.join('\n'));
    }
    return failed === 0 ? 0 : 1;
  },
};
