/**
 * `devicelab launch <profile> --capture <out.json>`: the GPU capture kit in a page of the session, the comparison with
 * the profile, the report with its evidence. The browser is the fake CDP process; its page answers with the Edge 159
 * reference capture the RTX 5070 Ti part was built from.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeLauncher } from './fake-browser.js';
import { PROFILE, RTX_HOST_GPU, referenceEdgeCaptures, run } from './helpers.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'devicelab-cli-capture-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

async function fakeWithKit(): Promise<FakeLauncher> {
  const ref = JSON.parse(await readFile(referenceEdgeCaptures[2] as string, 'utf8'));
  return new FakeLauncher({ product: 'Edg/159.0.4402.78', kitCapture: ref.browserCapture, systemInfo: ref.systemInfo });
}

const env = (d: string) => ({ DEVICELAB_SESSIONS_DIR: path.join(d, 'sessions'), DEVICELAB_TIMEOUT: '2000' });

describe('devicelab launch --capture', () => {
  it('captures in the session, writes the capture, prints the comparison and closes', { timeout: 30_000 }, async () => {
    const launcher = await fakeWithKit();
    const out = path.join(dir, 'captures', 'edge.json');
    const r = await run(
      ['launch', PROFILE, '--executable-path', 'C:\\fake\\msedge.exe', '--host-os', 'windows', '--capture', out],
      { env: env(dir), deps: { launcher, detect: async () => [] } },
    );
    expect(r.stderr).toBe('');
    expect([0, 1]).toContain(r.code);
    expect(r.stdout).toMatch(
      /^capture cap-\d{4}-\d{2}-\d{2}-nvidia-2c05-edge159-d3d11-\d{6} \(kit 0\.2\.2, schema 0\.2\.1\) written to /m,
    );
    expect(r.stdout).toMatch(/^compare with the profile: verdict (pass|pass-host-limited|fail) \(\d+ match · /m);
    expect(r.stdout).toMatch(/preconditions: webgl-backend ok .*profile-switch not met/);
    expect(r.stdout).toMatch(/^report: \d+ evidence records \(probe\) for \d+ entries; exact from the capture: none/m);
    expect(r.stdout).toMatch(/^session \S+ closed: /m);
    expect(r.code).toBe(r.stdout.includes('verdict fail') ? 1 : 0);
    // the session was closed without waiting for a signal
    expect(launcher.launched[0]?.received.some((m) => m.method === 'Browser.close')).toBe(true);
    const capture = JSON.parse(await readFile(out, 'utf8'));
    expect(capture.metadata.launch.pageOrigin).toBe('http-loopback-coop-coep');
    expect(capture.sources[0].run).toBe('edge.json');
    expect(JSON.stringify(capture.metadata.launch.switches)).not.toMatch(/user-data-dir|remote-debugging/);
  });

  it('--json prints the final report with the capture summary and its evidence', { timeout: 30_000 }, async () => {
    const launcher = await fakeWithKit();
    const out = path.join(dir, 'edge.json');
    const r = await run(
      [
        'launch',
        PROFILE,
        '--executable-path',
        'C:\\fake\\msedge.exe',
        '--host-gpu',
        RTX_HOST_GPU,
        '--capture',
        out,
        '--json',
      ],
      { env: env(dir), deps: { launcher, detect: async () => [] } },
    );
    const doc = r.json() as {
      phase: string;
      captures: { captureId: string; file: string; evidence: string[]; compare: { verdict: string } }[];
      evidence: { id: string; kind: string }[];
    };
    expect(doc.phase).toBe('session');
    expect(doc.captures).toHaveLength(1);
    expect(doc.captures[0]?.file).toBe(out);
    expect(r.code).toBe(doc.captures[0]?.compare.verdict === 'fail' ? 1 : 0);
    const ids = new Set(doc.evidence.filter((e) => e.kind === 'probe').map((e) => e.id));
    for (const id of doc.captures[0]?.evidence ?? []) expect(ids.has(id)).toBe(true);
  });

  it('usage errors: with --dry-run, with the lite engine, capture flags without --capture, a bad build or mode', async () => {
    const out = path.join(dir, 'x.json');
    expect((await run(['launch', PROFILE, '--dry-run', '--capture', out])).code).toBe(2);
    expect((await run(['launch', PROFILE, '--engine', 'lite', '--capture', out])).code).toBe(2);
    expect((await run(['launch', PROFILE, '--capture-mode', 'perf'])).code).toBe(2);
    expect((await run(['launch', PROFILE, '--capture', out, '--capture-mode', 'slow'])).code).toBe(2);
    expect((await run(['launch', PROFILE, '--dry-run', '--build', 'custom'])).code).toBe(2);
  });

  it('--build devicelab-chromium plans the native GPU tier', async () => {
    const r = await run(['launch', PROFILE, '--dry-run', '--json', '--build', 'devicelab-chromium']);
    const j = r.json() as { plan: { gpu: { tier: string }; args: string[] } };
    expect(j.plan.gpu.tier).toBe('native');
    expect(j.plan.args.some((a) => a.startsWith('--envbuild-gpu-profile='))).toBe(true);
  });
});
