import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RTX_HOST_GPU, repoRoot, run, tempDir } from './helpers.js';

const FULL_PROFILE = path.join(repoRoot, 'profiles', 'composed', 'example-win11-edge-rtx5070ti-1440p-full.json');
const HOST = ['--host-cores', '32', '--host-memory-gb', '64'];

interface PerfJson {
  profile: string;
  executed: boolean;
  host: { logicalProcessors: number; memoryGB: number; gpu: { vendorId: string; deviceId: string } | null };
  resources: { logicalProcessors: number; coreTypes?: { performance: number; efficiency: number } } | null;
  cpuThrottle: { rate: number; cdpShare: number; quotaRate: number; cdpRate: number } | null;
  plans: {
    windows: { windows: { basicLimitFlags: string[]; affinityMask?: string; jobMemoryLimitBytes?: number } } | null;
    linux: {
      linux: { properties: [string, string][]; cgroupFiles: Record<string, string>; command: { executed: boolean } };
    } | null;
  };
  gpuClocks: {
    entry: { expected: string };
    commands: { argv: string[]; requiresAdmin: boolean; executed: boolean; note: string }[];
  } | null;
  gpuPerf: { status: string; anchor?: string; metrics: { field: string; fidelity: string; provenance: string }[] };
}

describe('perf plan', () => {
  it('prints the resource-shaping plan of the composed RTX 5070 Ti profile', async () => {
    const r = await run(['perf', 'plan', FULL_PROFILE, ...HOST, '--host-gpu', RTX_HOST_GPU]);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('example-win11-edge-rtx5070ti-1440p-full: resource-shaping plan (nothing is executed)');
    expect(r.stdout).toContain('cores: 22 logical processors (12 P + 10 E)');
    expect(r.stdout).toContain('windows job object');
    expect(r.stdout).toContain('JOB_OBJECT_LIMIT_AFFINITY');
    expect(r.stdout).toContain('linux cgroup scope session-example-win11-edge-rtx5070ti-1440p-full.scope');
    expect(r.stdout).toContain('AllowedCPUs');
    expect(r.stdout).toMatch(/nvidia-smi -i 0 --lock-gpu-clocks=\d+,\d+ {2}\[needs admin, not executed\]/);
    expect(r.stdout).toContain('gpu perf: measured');
  });

  it('returns the plan as JSON with nothing executed', async () => {
    const r = await run(['perf', 'plan', FULL_PROFILE, ...HOST, '--host-gpu', RTX_HOST_GPU, '--json']);
    expect(r.code).toBe(0);
    const j = r.json() as PerfJson;
    expect(j.profile).toBe('example-win11-edge-rtx5070ti-1440p-full');
    expect(j.executed).toBe(false);
    expect(j.host).toMatchObject({ logicalProcessors: 32, memoryGB: 64, gpu: { vendorId: '0x10de' } });
    expect(j.resources).toMatchObject({ logicalProcessors: 22, coreTypes: { performance: 12, efficiency: 10 } });
    expect(j.plans.windows?.windows.affinityMask).toBe('0x3fffff');
    expect(j.plans.linux?.linux.cgroupFiles['cpuset.cpus']).toBe('0-21');
    expect(j.plans.linux?.linux.command.executed).toBe(false);
    expect(j.gpuClocks?.commands.length).toBeGreaterThan(0);
    for (const c of j.gpuClocks?.commands ?? []) {
      expect(c).toMatchObject({ requiresAdmin: true, executed: false, note: 'needs admin, not executed' });
    }
    expect(j.gpuPerf.status).toBe('measured');
  });

  it('splits a fixed CPU rate, plans the memory limit and predicts perf for an inferred GPU', async () => {
    const { dir, cleanup } = await tempDir();
    try {
      const file = path.join(dir, 'inferred-5080.json');
      await writeFile(
        file,
        JSON.stringify({
          id: 'tmp-inferred-5080',
          extends: 'example-win11-edge-rtx5070ti-1440p-full',
          gpu: { ref: 'gpu/nvidia-rtx-5080' },
          performance: { cpuThrottle: 4 },
          memory: { enforceGB: 8 },
        }),
      );
      const r = await run(['perf', 'plan', file, ...HOST, '--json']);
      expect(r.stderr).toBe('');
      expect(r.code).toBe(0);
      const j = r.json() as PerfJson;
      expect(j.cpuThrottle).toMatchObject({ rate: 4, cdpShare: 0.5 });
      expect((j.cpuThrottle?.quotaRate ?? 0) * (j.cpuThrottle?.cdpRate ?? 0)).toBeCloseTo(4);
      expect(j.plans.windows?.windows.jobMemoryLimitBytes).toBe(8 * 1024 ** 3);
      expect(j.plans.linux?.linux.cgroupFiles['memory.max']).toBe(String(8 * 1024 ** 3));
      expect(j.plans.linux?.linux.cgroupFiles['cpu.max']).toBeDefined();
      // No host GPU given: the clock lock cannot be planned on this host.
      expect(j.gpuClocks?.entry.expected).toBe('unsupported');
      expect(j.gpuPerf.status).toBe('predicted');
      expect(j.gpuPerf.anchor).toBe('gpurec-nvidia-rtx-5070-ti-reference-win11');
      expect(j.gpuPerf.metrics.length).toBeGreaterThan(0);
      for (const m of j.gpuPerf.metrics) expect(m).toMatchObject({ provenance: 'inferred', fidelity: 'predicted' });

      const human = await run(['perf', 'plan', file, ...HOST]);
      expect(human.code).toBe(0);
      expect(human.stdout).toContain('cpu throttle: rate 4 = quota x2.000 * CDP x2.000');
      expect(human.stdout).toContain('memory: 8 GB hard limit');
      expect(human.stdout).toContain('fidelity predicted');
    } finally {
      await cleanup();
    }
  });

  it('rejects a bad host flag with a usage error', async () => {
    const r = await run(['perf', 'plan', FULL_PROFILE, '--host-cores', 'many']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--host-cores');
  });
});

describe('netlab', () => {
  it('lists the scenarios', async () => {
    const r = await run(['netlab', 'list']);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^\d+ scenarios/);
    expect(r.stdout).toContain('tls12-only');
    const j = (await run(['netlab', 'list', '--json'])).json() as { id: string; expectations: string[] }[];
    expect(j.map((s) => s.id)).toContain('alpn-negotiation');
    expect(j.every((s) => s.expectations.length > 0)).toBe(true);
  });

  it('runs one scenario on loopback and every expectation passes', async () => {
    const r = await run(['netlab', 'run', 'alpn-negotiation']);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('alpn-negotiation:');
    expect(r.stdout).toMatch(/PASS {2}client offering h2 and http\/1\.1 gets h2/);
    expect(r.stdout).not.toContain('FAIL');
    const j = (await run(['netlab', 'run', 'alpn-negotiation', '--json'])).json() as {
      scenarios: string[];
      passed: number;
      failed: number;
      results: { pass: boolean }[];
    };
    expect(j.scenarios).toEqual(['alpn-negotiation']);
    expect(j.failed).toBe(0);
    expect(j.passed).toBe(j.results.length);
  }, 30_000);

  it('rejects an unknown scenario with a usage error', async () => {
    const r = await run(['netlab', 'run', 'no-such-scenario']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('unknown scenario "no-such-scenario"');
  });

  it('rejects --browser with a missing executable before starting anything', async () => {
    const r = await run(['netlab', 'run', 'no-alpn', '--browser', path.join(repoRoot, 'no-such-browser.exe')]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--browser: no such file');
    const empty = await run(['netlab', 'run', 'no-alpn', '--browser', '']);
    expect(empty.code).toBe(2);
    expect(empty.stderr).toContain('--browser needs the path of a browser executable');
  });

  // Opt-in: starts the installed Microsoft Edge (headless, temporary user-data-dir).
  const EDGE = process.env.DEVICELAB_E2E_EDGE ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  it.skipIf(process.env.DEVICELAB_E2E !== '1' || !existsSync(EDGE))(
    'runs the browser expectations of one scenario in Edge with --browser',
    async () => {
      const r = await run(['netlab', 'run', 'no-alpn', '--browser', EDGE, '--json']);
      expect(r.code).toBe(0);
      const j = r.json() as { client: { browser: string[] }; failed: number; passed: number };
      expect(j.client.browser[0]).toMatch(/^Edg\//);
      expect(j.failed).toBe(0);
      expect(j.passed).toBeGreaterThan(0);
    },
    60_000,
  );
});
