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

describe('devicelab launch --engine lite', () => {
  it('--dry-run prints the lite plan: engine, platform values and every planned entry with its status', async () => {
    const r = await run(['launch', PROFILE, '--engine', 'lite', '--dry-run']);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^lite plan \(dry run\): example-win11-edge-rtx5070ti-1440p/);
    expect(r.stdout).toMatch(/engine\s+lite \(lite requested \(cli\)\)/);
    expect(r.stdout).toMatch(/lite\s+phase L1: jsdom \S+ on node-v8 \(Node v\d+/);
    expect(r.stdout).toMatch(/browser\s+edge \d+\.\d+\.\d+\.\d+ \(chromium; requested stable\)/);
    expect(r.stdout).toMatch(/session\s+none \(dry run\)/);
    expect(r.stdout).toContain('platform values');
    expect(r.stdout).toMatch(/navigator\.hardwareConcurrency\s+16/);
    expect(r.stdout).toMatch(/devicePixelRatio\s+1\.25/);
    expect(r.stdout).toMatch(/Intl\s+locale en-US, time zone America\/New_York/);
    expect(r.stdout).toMatch(/entries: 0 exact · \d+ reported · \d+ approximate · \d+ unsupported \(planned/);
    expect(r.stdout).toMatch(/field\s+status\s+expected\s+fidelity\s+mechanism\s+reason/);
    expect(r.stdout).toMatch(
      /cpu\.hardwareConcurrency\s+approximate\s+exact\s+approximate\s+lite:navigator\.hardwareConcurrency\s+no-evidence/,
    );
    // no full-mode plan in a lite run
    expect(r.stdout).not.toContain('command line');
    expect(r.stdout).not.toContain('cdp commands');
  });

  it('without --dry-run opens a lite session in this process, prints the probed report and closes it', async () => {
    const r = await run(['launch', PROFILE, '--engine', 'lite']);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^lite plan: example-win11-edge-rtx5070ti-1440p/);
    expect(r.stdout).toMatch(/session\s+lite_[0-9a-f-]+ \(in this process; closed after the probe\)/);
    expect(r.stdout).toMatch(/cpu\.hardwareConcurrency\s+exact\s+exact/);
    expect(r.stdout).toMatch(/entries: [1-9]\d* exact · /);
    expect(r.stdout).toMatch(/session lite_[0-9a-f-]+ closed: [1-9]\d* exact/);
  });

  it('--json prints the lite plan (platform values) and the report', async () => {
    const dry = (await run(['launch', PROFILE, '--engine', 'lite', '--dry-run', '--json'])).json() as {
      plan: { profileId: string; navigator: { hardwareConcurrency: number }; plan: unknown[] };
      report: { phase: string; engine: { kind: string }; entries: Record<string, { status: string }> };
    };
    expect(dry.plan.profileId).toBe(PROFILE);
    expect(dry.plan.navigator.hardwareConcurrency).toBe(16);
    expect(dry.plan.plan.length).toBeGreaterThan(10);
    expect(dry.report).toMatchObject({ phase: 'planned', engine: { kind: 'lite' } });
    const session = (await run(['launch', PROFILE, '--engine', 'lite', '--json'])).json() as typeof dry;
    expect(session.report.phase).toBe('session');
    expect(session.report.entries['cpu.hardwareConcurrency']?.status).toBe('exact');
  });

  it('--set and --evidence-store apply to lite as to full mode', async () => {
    const store = path.join(dir, 'store');
    const j = (
      await run([
        'launch',
        PROFILE,
        '--engine',
        'lite',
        '--json',
        '--set',
        'timezone=Asia/Tokyo',
        '--evidence-store',
        store,
      ])
    ).json() as {
      plan: { intl: { timeZone: string } };
      report: { storedEvidence?: { dir: string }; entries: Record<string, { status: string }> };
    };
    expect(j.plan.intl.timeZone).toBe('Asia/Tokyo');
    expect(j.report.entries.timezone?.status).toBe('exact');
    expect(j.report.storedEvidence?.dir).toBe(store);
  });

  it('refuses full-only flags for lite with a usage error naming the layer that chose lite', async () => {
    for (const flags of [
      ['--executable-path', 'C:\\x\\msedge.exe'],
      ['--build', 'devicelab-chromium'],
      ['--cdp-transport', 'websocket'],
      ['--headed'],
      ['--host-gpu', RTX_HOST_GPU],
      ['--host-os', 'windows'],
    ]) {
      const r = await run(['launch', PROFILE, '--engine', 'lite', '--dry-run', ...flags]);
      expect(r.code, flags[0]).toBe(2);
      expect(r.stderr, flags[0]).toContain(
        `error: ${flags[0]} applies to the full engine only (a browser process); the lite engine, chosen by --engine lite, runs in this process: remove it, or use --engine full`,
      );
    }
    const capture = await run(['launch', PROFILE, '--engine', 'lite', '--capture', path.join(dir, 'c.json')]);
    expect(capture.code).toBe(2);
    expect(capture.stderr).toContain('--capture applies to the full engine only');
    expect(capture.stderr).toContain('has no GPU capture');
    // several flags, lite from DEVICELAB_ENGINE: the fix names that layer
    const env = await run(['launch', PROFILE, '--dry-run', '--executable-path', 'x.exe', '--build', 'stock'], {
      env: { DEVICELAB_ENGINE: 'lite' },
    });
    expect(env.code).toBe(2);
    expect(env.stderr).toContain(
      'error: --executable-path, --build apply to the full engine only (a browser process); the lite engine, chosen by DEVICELAB_ENGINE=lite, runs in this process: remove them, or set DEVICELAB_ENGINE=full',
    );
    // lite from the configuration file
    const config = path.join(dir, 'devicelab.config.json');
    await writeFile(config, JSON.stringify({ engine: 'lite' }));
    const file = await run(['launch', PROFILE, '--dry-run', '--config', config, '--headed']);
    expect(file.code).toBe(2);
    expect(file.stderr).toContain("chosen by engine: 'lite' in the configuration file");
    expect(file.stderr).toContain('remove it, or pass --engine full');
    // the same flags are fine once a higher layer picks full mode
    const full = await run(['launch', PROFILE, '--dry-run', '--config', config, '--engine', 'full', '--headed']);
    expect(full.code, full.stderr).toBe(0);
    expect(full.stdout).toMatch(/^launch plan \(dry run\)/);
    // --headless is what lite is anyway; --headless with --headed is a usage error for either engine
    expect((await run(['launch', PROFILE, '--engine', 'lite', '--dry-run', '--headless'])).code).toBe(0);
    expect((await run(['launch', PROFILE, '--dry-run', '--headless', '--headed'])).code).toBe(2);
  });
});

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

  it('selects lite from --engine, DEVICELAB_ENGINE or the configuration file, with the plans/09 precedence', async () => {
    const engineOf = async (args: string[], env: Record<string, string> = {}) => {
      const r = await run(['launch', PROFILE, '--dry-run', '--json', ...args], { env });
      expect(r.code, r.stderr).toBe(0);
      return (r.json() as { report: { engine: { kind: string; selectedBy: string } } }).report.engine;
    };
    expect(await engineOf(['--engine', 'lite'])).toEqual(expect.objectContaining({ kind: 'lite', selectedBy: 'cli' }));
    expect(await engineOf([], { DEVICELAB_ENGINE: 'lite' })).toMatchObject({ kind: 'lite', selectedBy: 'env' });
    const config = path.join(dir, 'devicelab.config.json');
    await writeFile(config, JSON.stringify({ engine: 'lite' }));
    expect(await engineOf(['--config', config])).toMatchObject({ kind: 'lite', selectedBy: 'config-file' });
    // --engine beats the configuration file; DEVICELAB_ENGINE beats --engine (plans/09: env > CLI flags)
    expect(await engineOf(['--config', config, '--engine', 'full'])).toMatchObject({ kind: 'full', selectedBy: 'cli' });
    expect(await engineOf(['--engine', 'lite'], { DEVICELAB_ENGINE: 'full' })).toMatchObject({ kind: 'full' });
    expect(await engineOf(['--engine', 'full'], { DEVICELAB_ENGINE: 'lite' })).toMatchObject({ kind: 'lite' });
    // without any layer naming lite: full mode, as before (auto stays full until the parity bar, ADR 0006)
    expect(await engineOf([])).toMatchObject({ kind: 'full', requested: 'auto', selectedBy: 'default' });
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
