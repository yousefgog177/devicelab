/**
 * `devicelab netlab list` and `devicelab netlab run [scenario...]`: the @devicelab/netlab TLS/HTTP scenarios, run
 * locally. Each run creates a test CA in a temporary directory (removed afterwards), serves each scenario on
 * 127.0.0.1 and checks every expectation with a node client. No browser and no outside network is involved.
 */
import {
  builtinScenarios,
  createLabPki,
  type LabPki,
  type LabServer,
  probeExpectation,
  type Scenario,
  type ScenarioExpectation,
  startLabServer,
} from '@devicelab/netlab';
import { devicelabError } from 'devicelab';
import { table } from '../format.js';
import { type Command, unknownId } from './shared.js';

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
    observed = result;
    const want = e.outcome;
    if (want.ok) {
      if (!result.ok) problems.push(`expected success, got ${result.errorCode}: ${result.message}`);
      else {
        if (result.status !== want.status) problems.push(`status ${result.status}, expected ${want.status}`);
        if (result.alpn !== want.alpn) problems.push(`alpn ${result.alpn}, expected ${want.alpn}`);
        if (result.tlsVersion !== want.tlsVersion) {
          problems.push(`tls ${result.tlsVersion}, expected ${want.tlsVersion}`);
        }
        if (want.body !== undefined && result.body !== want.body) problems.push('body differs');
        for (const [k, val] of Object.entries(want.headers ?? {})) {
          if (result.headers[k] !== val) problems.push(`header ${k}: ${result.headers[k]}, expected ${val}`);
        }
      }
    } else if (result.ok) {
      problems.push(`expected ${want.errorCode}, got status ${result.status}`);
    } else {
      if (result.errorCode !== want.errorCode) problems.push(`error ${result.errorCode}, expected ${want.errorCode}`);
      if (want.tlsAlert !== undefined && result.tlsAlert !== want.tlsAlert) {
        problems.push(`tls alert ${result.tlsAlert}, expected ${want.tlsAlert}`);
      }
      if (want.serverSeesTlsError) {
        for (let i = 0; i < 40 && server.connections.length <= before; i++) await sleep(25);
        const last = server.connections.length > before ? server.connections.at(-1) : undefined;
        if (!last || last.ok) problems.push('server logged no failed handshake');
      }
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
  summary: 'Network lab TLS/HTTP scenarios',
  usage: 'devicelab netlab list [--json]',
  args: [0, 0],
  options: {},
  async run(ctx) {
    if (ctx.flags.json) {
      ctx.json(
        builtinScenarios.map((s) => ({
          id: s.id,
          description: s.description,
          reference: s.reference,
          expectations: s.expect.map((e) => e.name),
        })),
      );
      return 0;
    }
    ctx.out(
      [
        `${builtinScenarios.length} scenarios`,
        table(builtinScenarios.map((s) => [s.id, `${s.expect.length} expectations`, s.description])),
      ].join('\n'),
    );
    return 0;
  },
};

export const netlabRun: Command = {
  name: 'netlab run',
  summary: 'Runs network lab scenarios on 127.0.0.1 with a temporary test CA; pass/fail per expectation',
  usage: 'devicelab netlab run [scenario...] [--json]',
  args: [0, Number.POSITIVE_INFINITY],
  options: {},
  async run(ctx, args) {
    const known = builtinScenarios.map((s) => s.id);
    for (const id of args) if (!known.includes(id)) throw unknownId('scenario', id, known);
    const selected = args.length ? builtinScenarios.filter((s) => args.includes(s.id)) : builtinScenarios;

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
    try {
      for (const scenario of selected) {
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
        scenarios: selected.map((s) => s.id),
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
      lines.push(`${results.length - failed} passed, ${failed} failed`);
      ctx.out(lines.join('\n'));
    }
    return failed === 0 ? 0 : 1;
  },
};
