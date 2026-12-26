import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { run } from './helpers.js';

interface RunJson {
  packs: string[];
  scenarios: string[];
  passed: number;
  failed: number;
  results: { scenario: string; expectation: string; pass: boolean; problems: string[] }[];
}

describe('netlab packs', () => {
  it('lists the packs, and each scenario names its packs', async () => {
    const r = await run(['netlab', 'list', '--packs']);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^\d+ packs/);
    for (const id of ['tls-basics', 'certificates', 'mtls', 'faults', 'http2', 'shaping', 'all']) {
      expect(r.stdout).toContain(id);
    }
    const packs = (await run(['netlab', 'list', '--packs', '--json'])).json() as { id: string; scenarios: string[] }[];
    const faults = packs.find((p) => p.id === 'faults');
    expect(faults?.scenarios).toContain('fault-h2-goaway');
    expect(faults?.scenarios.every((s) => s.startsWith('fault-'))).toBe(true);
    const scenarios = (await run(['netlab', 'list', '--json'])).json() as { id: string; packs: string[] }[];
    expect(scenarios.find((s) => s.id === 'fault-h2-rst-stream')?.packs).toEqual(['faults', 'http2']);
    expect(scenarios.find((s) => s.id === 'shaping-link')?.packs).toEqual(['shaping']);
    expect((await run(['netlab', 'list'])).stdout).toContain('packs: tls-basics');
  });

  it('runs the faults pack on loopback and every node expectation passes', async () => {
    const r = await run(['netlab', 'run', '--pack', 'faults', '--json']);
    expect(r.stderr).toBe('');
    const j = r.json() as RunJson;
    expect(j.results.filter((x) => !x.pass)).toEqual([]);
    expect(r.code).toBe(0);
    expect(j.packs).toEqual(['faults']);
    expect(j.scenarios).toContain('fault-tls-alert');
    expect(j.scenarios.every((s) => s.startsWith('fault-'))).toBe(true);
  }, 60_000);

  it('runs the shaping pack: the shaped link slows the node client down', async () => {
    const r = await run(['netlab', 'run', '--pack', 'shaping']);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/PASS {2}256 KiB: two round trips plus 524 ms at 4,000 kbit\/s/);
    expect(r.stdout).not.toContain('FAIL');
  }, 60_000);

  it('combines packs and scenario ids without running a scenario twice', async () => {
    const r = await run(['netlab', 'run', 'h2-only', '--pack', 'tls-basics', '--pack', 'mtls', '--json']);
    expect(r.code).toBe(0);
    const j = r.json() as RunJson;
    expect(j.scenarios).toEqual(['tls12-only', 'alpn-negotiation', 'h2-only', 'no-alpn', 'mutual-tls']);
    expect(j.failed).toBe(0);
  }, 60_000);

  it('rejects an unknown or empty pack with a usage error', async () => {
    const r = await run(['netlab', 'run', '--pack', 'fault']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('unknown pack "fault"');
    expect(r.stderr).toContain('faults');
    const empty = await run(['netlab', 'run', '--pack', '']);
    expect(empty.code).toBe(2);
    expect(empty.stderr).toContain('--pack needs a pack name');
  });

  // Opt-in: starts the installed Microsoft Edge (headless, temporary user-data-dir).
  const EDGE = process.env.DEVICELAB_E2E_EDGE ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  it.skipIf(process.env.DEVICELAB_E2E !== '1' || !existsSync(EDGE))(
    'runs a pack in Edge with --browser',
    async () => {
      const r = await run(['netlab', 'run', 'fault-tls-alert', 'shaping-cdp-throttle', '--browser', EDGE, '--json']);
      const j = r.json() as RunJson & { client: { browser: string[] } };
      expect(j.results.filter((x) => !x.pass)).toEqual([]);
      expect(r.code).toBe(0);
      expect(j.client.browser[0]).toMatch(/^Edg\//);
    },
    120_000,
  );
});
