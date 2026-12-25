import { stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { InstalledBrowser } from '@devicelab/full';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeLauncher } from './fake-browser.js';
import {
  capturesDir,
  PILOT_RECORD,
  PILOT_RECORDS_FILE,
  PROFILE,
  REFERENCE_RECORD,
  REFERENCE_RECORDS_FILE,
  RTX_HOST_GPU,
  referenceEdgeCaptures,
  run,
  tempDir,
} from './helpers.js';

let dir: string;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ dir, cleanup } = await tempDir());
});
afterEach(() => cleanup());

describe('devicelab launch --dry-run', () => {
  it('prints the plan: engine, browser, host, tier, command line, policies, CDP commands and not-exact entries', async () => {
    const r = await run(['launch', PROFILE, '--dry-run', '--host-gpu', RTX_HOST_GPU, '--host-os', 'windows']);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^launch plan \(dry run\): example-win11-edge-rtx5070ti-1440p/);
    expect(r.stdout).toMatch(/engine\s+full \(auto: /);
    expect(r.stdout).toMatch(/browser\s+edge \d+\.\d+\.\d+\.\d+ \(stable, edge-update-api\)/);
    expect(r.stdout).toMatch(/gpu tier\s+hardware/);
    expect(r.stdout).toContain('  --use-angle=d3d11');
    expect(r.stdout).toContain('  --remote-debugging-pipe');
    expect(r.stdout).not.toContain('  --headless'); // the CLI opens a headed window unless --headless
    expect(r.stdout).toMatch(/Emulation\.setTimezoneOverride \(page, launch\) <- timezone/);
    // ADR 0010: nothing is exact in a planned report; planned-exact entries await read-back
    expect(r.stdout).toMatch(/entries: 0 exact · \d+ reported · \d+ approximate · \d+ unsupported \(planned/);
    expect(r.stdout).toMatch(/\d+ entries expected exact, awaiting read-back/);
    expect(r.stdout).toMatch(/field\s+status\s+expected\s+fidelity\s+mechanism\s+reason/);
    expect(r.stdout).toMatch(/display\.colorDepth\s+unsupported\s+unsupported\s+none\s+none\s+no-mechanism: /);
  });

  it('--json prints the plan and the planned applied report', async () => {
    const j = (await run(['launch', PROFILE, '--dry-run', '--json', '--headless'])).json() as {
      plan: { kind: string; args: string[] };
      report: { phase: string; engine: { selectedBy: string }; config: { sources: Record<string, string> } };
    };
    expect(j.plan.kind).toBe('devicelab-launch-plan');
    expect(j.plan.args).toContain('--headless');
    expect(j.report.phase).toBe('planned');
    expect(j.report.config.sources['full.headless']).toBe('cli');
  });

  it('--set applies overrides through the rules engine', async () => {
    const j = (await run(['launch', PROFILE, '--dry-run', '--json', '--set', 'timezone=Asia/Tokyo'])).json() as {
      plan: { cdp: { method: string; params: Record<string, unknown> }[] };
    };
    expect(j.plan.cdp.find((c) => c.method === 'Emulation.setTimezoneOverride')?.params).toEqual({
      timezoneId: 'Asia/Tokyo',
    });
    const bad = await run(['launch', PROFILE, '--dry-run', '--set', 'gpu.backend=metal']);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain('EB_RULE_VIOLATION');
    expect((await run(['launch', PROFILE, '--dry-run', '--set', 'novalue'])).code).toBe(2);
  });

  it('exits 3 for the lite engine (flag or DEVICELAB_ENGINE) and 2 for a bad engine name', async () => {
    const r = await run(['launch', PROFILE, '--dry-run', '--engine', 'lite']);
    expect(r.code).toBe(3);
    expect(r.stderr).toContain('error EB_ENGINE_UNAVAILABLE');
    expect(r.stderr).toContain("fix: use engine: 'full'");
    expect((await run(['launch', PROFILE, '--dry-run'], { env: { DEVICELAB_ENGINE: 'lite' } })).code).toBe(3);
    // DEVICELAB_ENGINE beats the --engine flag (plans/09: env > CLI flags)
    expect(
      (await run(['launch', PROFILE, '--dry-run', '--engine', 'lite'], { env: { DEVICELAB_ENGINE: 'full' } })).code,
    ).toBe(0);
    expect((await run(['launch', PROFILE, '--dry-run', '--engine', 'warp'])).code).toBe(2);
  });
});

describe('devicelab launch (session on a fake browser process)', () => {
  it('starts the session, waits for the stop signal, closes and prints the final summary', async () => {
    const launcher = new FakeLauncher({ product: 'Edg/159.0.4402.72' });
    let stopped = false;
    const r = await run(['launch', PROFILE, '--executable-path', 'C:\\fake\\msedge.exe', '--host-gpu', RTX_HOST_GPU], {
      env: { DEVICELAB_SESSIONS_DIR: path.join(dir, 'sessions'), DEVICELAB_TIMEOUT: '2000' },
      deps: {
        launcher,
        detect: async () => [],
        waitForStop: async (env) => {
          expect(env.session?.pageSessions.size).toBeGreaterThan(0);
          stopped = true;
        },
      },
    });
    expect(r.code).toBe(0);
    expect(stopped).toBe(true);
    expect(launcher.launched).toHaveLength(1);
    expect(launcher.launched[0]?.spec.args).not.toContain('--headless');
    expect(r.stdout).toMatch(/session \S+ running/);
    expect(r.stdout).toMatch(/session \S+ closed: \d+ exact/);
    expect(launcher.launched[0]?.received.some((m) => m.method === 'Browser.close')).toBe(true);
  });

  it('exits 3 without downloading when the pinned browser is neither cached nor installed', async () => {
    const launcher = new FakeLauncher();
    const local: InstalledBrowser = {
      name: 'edge',
      channel: 'stable',
      executablePath: 'C:\\fake\\msedge.exe',
      version: '1.2.3.4',
      versionSource: 'pe-version-resource',
    };
    const r = await run(['launch', PROFILE], {
      env: { DEVICELAB_CACHE: path.join(dir, 'cache') },
      deps: { launcher, detect: async () => [local] },
    });
    expect(r.code).toBe(3);
    expect(r.stderr).toContain('error EB_COMPONENT_MISSING');
    expect(r.stderr).toContain('--executable-path');
    expect(launcher.launched).toHaveLength(0);
  });
});

describe('devicelab browsers list', () => {
  const fakeInstalls: InstalledBrowser[] = [
    {
      name: 'chrome',
      channel: 'stable',
      executablePath: 'C:\\fake\\chrome.exe',
      version: '159.0.8154.112',
      engineVersion: '159.0.8154.112',
      versionSource: 'pe-version-resource',
      scope: 'user',
    },
  ];

  it('lists detected installs, the (empty) cache and the pinned versions', async () => {
    const r = await run(['browsers', 'list'], {
      env: { DEVICELAB_CACHE: path.join(dir, 'cache') },
      deps: { detect: async () => fakeInstalls },
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/chrome\s+stable\s+159\.0\.8154\.112\s+user\s+C:\\fake\\chrome\.exe/);
    expect(r.stdout).toContain(`browser cache (${path.join(dir, 'cache')})\n  empty`);
    expect(r.stdout).toMatch(/edge\s+stable \d+\.\d+\.\d+\.\d+ · beta/);
    // listing does not create the cache directory
    await expect(stat(path.join(dir, 'cache'))).rejects.toThrow();
  });

  it('--json, with the real read-only detection of this machine', async () => {
    const j = (
      await run(['browsers', 'list', '--json'], { env: { DEVICELAB_CACHE: path.join(dir, 'cache') } })
    ).json() as {
      installed: unknown[];
      cache: { root: string; entries: unknown[] };
      pinned: Record<string, Record<string, string>>;
    };
    expect(Array.isArray(j.installed)).toBe(true);
    expect(j.cache).toEqual({ root: path.join(dir, 'cache'), entries: [] });
    expect(j.pinned.chrome?.stable).toMatch(/^\d+\./);
    expect(j.pinned.chrome).not.toHaveProperty('endpoint');
  });
});

describe('devicelab compare', () => {
  it('compares the Edge reference captures with the RTX 5070 Ti profile (reference record; pass, exit 0)', async () => {
    const r = await run(['compare', ...referenceEdgeCaptures, '--profile', PROFILE]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(
      /^expected: profile \(profile profiles\/composed\/example-win11-edge-rtx5070ti-1440p\.json, record /,
    );
    expect(r.stdout).toContain(`record ${REFERENCE_RECORD}`);
    expect(r.stdout).toMatch(/aggregate over 3 capture\(s\): .*mismatch 0, lower 0, missing 0, .*verdict PASS/);
  });

  it('compares the Edge reference captures with the part plus the full reference record (kit 0.2.x perRange and variant scenes read; pass)', async () => {
    const r = await run([
      'compare',
      ...referenceEdgeCaptures,
      '--profile',
      PROFILE,
      '--records',
      REFERENCE_RECORDS_FILE,
      '--record',
      REFERENCE_RECORD,
    ]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/render 16\/16 hashes equal/);
    expect(r.stdout).toMatch(/aggregate over 3 capture\(s\): .*mismatch 0, lower 0, missing 0, .*verdict PASS/);
  });

  it('compares the pilot captures with the pilot record (Edge pass; Chrome and Brave differ only in media)', async () => {
    const recordArgs = ['--profile', PROFILE, '--records', PILOT_RECORDS_FILE, '--record', PILOT_RECORD];
    // the pilot Edge captures pass against the part plus the pilot record
    const edge = (await run(['compare', capturesDir, ...recordArgs, '--json'])).json() as {
      expected: { record: { id: string } };
      captures: { captureId: string; verdict: string; fields: { path: string; gating: boolean; status: string }[] }[];
    };
    expect(edge.expected.record.id).toBe(PILOT_RECORD);
    expect(edge.captures).toHaveLength(5);
    for (const c of edge.captures) {
      const issues = c.fields.filter((f) => f.gating && f.status !== 'match').map((f) => f.path);
      if (c.captureId.includes('-edge159-')) {
        expect(c.verdict, c.captureId).toBe('pass');
        expect(issues).toEqual([]);
      } else {
        // the part now carries the Edge-only reference media values, so the pilot Chrome 158 and Brave 159 media
        // answers (media.encodingInfo@brave+chrome in the pilot record) differ; nothing else does
        expect(c.verdict, c.captureId).toBe('fail');
        expect(issues.sort()).toEqual(['media.encodingInfo', 'media.videoEncoderConfig']);
      }
    }
    const edgeFiles = edge.captures
      .filter((c) => c.captureId.includes('-edge159-'))
      .map((c) => path.join(capturesDir, `${c.captureId}.json`));
    const r = await run(['compare', ...edgeFiles, ...recordArgs]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(`record ${PILOT_RECORD} [measured-pilot]`);
    expect(r.stdout).toMatch(/aggregate over 3 capture\(s\): .*verdict PASS/);
  });

  it('--json gives the compare report; single capture files work', async () => {
    const file = path.join(capturesDir, 'cap-2026-12-20-nvidia-2c05-edge159-d3d11-011859.json');
    const j = (await run(['compare', file, '--profile', PROFILE, '--json'])).json() as {
      kind: string;
      captures: { captureId: string; sameModel: boolean }[];
      aggregate: { verdict: string; captures: number };
    };
    expect(j.kind).toBe('gpu-dataset-compare');
    expect(j.aggregate).toMatchObject({ captures: 1, verdict: 'pass' });
    expect(j.captures[0]).toMatchObject({
      captureId: 'cap-2026-12-20-nvidia-2c05-edge159-d3d11-011859',
      sameModel: true,
    });
  });

  it('exits 1 when the captures do not match the profile GPU', async () => {
    const file = path.join(dir, 'rtx5080-test.json');
    await writeFile(
      file,
      JSON.stringify({ id: 'rtx5080-test', extends: PROFILE, gpu: { ref: 'gpu/nvidia-rtx-5080' } }),
    );
    const r = await run(['compare', ...referenceEdgeCaptures, '--profile', file, '--json']);
    expect(r.code).toBe(1);
    const j = r.json() as {
      aggregate: { verdict: string };
      captures: { fields: { path: string; gating: boolean; status: string }[] }[];
    };
    expect(j.aggregate.verdict).toBe('fail');
    // the 5080 part is inferred from the reference record: only the identity fields differ
    for (const c of j.captures) {
      expect(
        c.fields
          .filter((f) => f.gating && f.status !== 'match')
          .map((f) => f.path)
          .sort(),
      ).toEqual(['decisions.nonWebglRendererString', 'identity.pci', 'identity.webgl.unmaskedRenderer']);
    }
  });

  it('exits 2 for usage errors', async () => {
    expect((await run(['compare', capturesDir])).code).toBe(2); // no --profile and no defaultProfile
    expect((await run(['compare', path.join(dir, 'missing.json'), '--profile', PROFILE])).code).toBe(2);
    expect((await run(['compare', capturesDir, '--profile', PROFILE, '--host-gpu', 'nvidia'])).code).toBe(2);
    expect((await run(['compare', capturesDir, '--profile', PROFILE, '--records', 'x.json'])).code).toBe(2);
    expect((await run(['compare', dir, '--profile', PROFILE])).code).toBe(2); // no captures in the directory
  });
});
