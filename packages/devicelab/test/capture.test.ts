/**
 * `env.capture()`: the GPU capture kit run in a page of a launched session, compared with the profile, and the
 * comparison in the applied report. The browser is the fake CDP process; the page's capture is a real kit capture
 * (the Edge 159 reference capture the RTX 5070 Ti part was built from), returned by the fake for
 * `window.__devicelabCapture`. The kit's own code assembles the capture document and serves the page.
 */
import { readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AppliedReport, type EvidenceRecord } from '@devicelab/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type AppliedReportDocument,
  applyCaptureEvidence,
  type CaptureDocument,
  DEFAULT_KIT_DIR,
  type FullLaunchOptions,
  launch,
  type Report,
  reportFieldsFor,
} from '../src/index.js';
import { type FakeBrowserOptions, FakeLauncher } from './fake-browser.js';
import { BASE_PROFILE, cleanEnv, PROFILE, repoRoot, rtxHost, tempDir } from './helpers.js';

const REFERENCE_CAPTURE = path.join(
  repoRoot,
  'research/gpu-dataset/reference/captures/cap-2026-12-25-nvidia-2c05-edge159-d3d11-042113.json',
);
/** A 1x1 PNG, so the test sees an in-page scene image written next to the capture. */
const PNG_1X1 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

interface KitCheck {
  loadCheckContext(o?: Record<string, unknown>): { validate: ((c: unknown) => boolean) & { errors?: unknown } };
  checkCapture(
    c: unknown,
    ctx: unknown,
    o?: Record<string, unknown>,
  ): { verdict: string; checks: { id: string; status: string; reasons: string[] }[] };
}
const checker = (): Promise<KitCheck> =>
  import(
    pathToFileURL(path.join(repoRoot, 'tools/collectors/gpu-dataset/check-capture.mjs')).href
  ) as Promise<KitCheck>;

/** The fake browser's kit page and SystemInfo: the reference capture's own (the RTX 5070 Ti host). */
async function referenceKitData(): Promise<Pick<FakeBrowserOptions, 'kitCapture' | 'systemInfo'>> {
  const ref = JSON.parse(await readFile(REFERENCE_CAPTURE, 'utf8'));
  const page = structuredClone(ref.browserCapture);
  page.layers.pixels.scenes[0].png = PNG_1X1;
  return { kitCapture: page, systemInfo: ref.systemInfo };
}

let dir: string;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ dir, cleanup } = await tempDir());
});
afterEach(() => cleanup());

function sessionOptions(launcher: FakeLauncher, extra: FullLaunchOptions = {}): FullLaunchOptions {
  return {
    cwd: repoRoot,
    env: cleanEnv(),
    config: false,
    host: rtxHost,
    timeout: 5000,
    executablePath: 'C:\\fake\\msedge.exe',
    full: { sessionsDir: path.join(dir, 'sessions'), browsersPath: path.join(dir, 'cache') },
    hooks: { launcher, detect: async () => [] },
    ...extra,
  };
}

/** ADR 0010: exact only with matching evidence; a mismatching record is never behind an exact entry. */
function expectHonest(report: Report): void {
  const doc = report.toJSON();
  expect(AppliedReport.safeParse(doc).success).toBe(true);
  const byId = new Map<string, EvidenceRecord>(doc.evidence.map((r) => [r.id, r]));
  expect(byId.size).toBe(doc.evidence.length);
  for (const [field, e] of Object.entries(doc.entries)) {
    const records = (e.evidence ?? []).map((id) => byId.get(id));
    expect(records.every(Boolean), `${field}: evidence ids resolve`).toBe(true);
    if (e.status === 'exact')
      expect(
        records.every((r) => r?.match === true),
        `${field}: exact`,
      ).toBe(true);
    if (records.some((r) => r?.match === false)) {
      expect(e.status, field).not.toBe('exact');
      expect(e.deviation, field).toBeTypeOf('string');
    }
  }
}

describe('env.capture() on a stock browser (identity tier, fake process)', () => {
  it('runs the kit page in the session, writes a valid capture, compares it and cites it in the report', async () => {
    const launcher = new FakeLauncher({ product: 'Edg/159.0.4402.78', ...(await referenceKitData()) });
    // no host GPU given: the identity tier, as on a stock browser of an unknown host
    const env = await launch(PROFILE, sessionOptions(launcher, { host: { os: 'windows', arch: 'x64' } }));
    expect(env.plan.gpu.tier).toBe('identity');
    const out = path.join(dir, 'out', 'edge-capture.json');
    let result: Awaited<ReturnType<typeof env.capture>>;
    try {
      result = await env.capture({ out });
    } finally {
      await env.close();
    }
    const browser = launcher.launched[0];
    if (!browser) throw new Error('not launched');
    // The kit page: served on loopback, opened in a page of the session, closed afterwards.
    const nav = browser.received.find(
      (m) => m.method === 'Page.navigate' && String(m.params.url).includes('/probe.html'),
    );
    expect(nav?.params.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/probe\.html\?mode=quick$/);
    expect(env.session?.pageSessions.has(nav?.sessionId as string)).toBe(true);
    expect(browser.received.some((m) => m.method === 'Target.closeTarget')).toBe(true);

    // The capture file, in the kit's format, with the in-page scene PNG next to it.
    const { capture, compare, summary } = result;
    expect(result.file).toBe(out);
    const written = JSON.parse(await readFile(out, 'utf8')) as CaptureDocument;
    expect(written.captureId).toBe(capture.captureId);
    expect(capture.captureId).toMatch(/^cap-\d{4}-\d{2}-\d{2}-nvidia-2c05-edge159-d3d11-\d{6}$/);
    expect(capture.schemaVersion).toBe('0.2.1');
    expect(capture.kit?.version).toBe('0.2.2');
    expect((capture.kit as { files: string[] }).files).toContain('assemble.mjs');
    const png = capture.browserCapture?.layers?.pixels?.scenes?.[0] as { png: string };
    expect(png.png).toBe(`${capture.captureId}/webgl-triangles-msaa--webgl2-rb4x.png`);
    expect((await stat(path.join(dir, 'out', png.png))).size).toBeGreaterThan(0);
    const md = capture.metadata as Record<string, Record<string, unknown>>;
    expect(md.launch?.pageOrigin).toBe('http-loopback-coop-coep');
    expect(md.host?.label).toBe('devicelab-session');
    expect((md.host?.gpu as { source?: string } | undefined)?.source).toBe('cdp-systeminfo-unprofiled');
    expect(md.profile).toBeUndefined();
    expect((capture.sources as { run: string }[])[0]?.run).toBe('edge-capture.json');

    // Privacy: no session root, user-data-dir, debugging transport, executable path, machine or user name.
    const text = JSON.stringify(written);
    const switches = md.launch?.switches as string[];
    expect(switches.some((s) => /user-data-dir|remote-debugging|enable-automation/.test(s))).toBe(false);
    expect(switches).toContain('--use-angle=d3d11');
    for (const secret of [env.session?.sessionRoot ?? '', dir, 'msedge.exe', os.hostname(), os.userInfo().username]) {
      if (secret.length > 2) expect(text.includes(secret), secret).toBe(false);
    }

    // Schema and the submission checks (the reference data is internally consistent; a replay only warns).
    const kit = await checker();
    const ctx = kit.loadCheckContext({ corpusDirs: [] });
    const ok = ctx.validate(written);
    expect(ok, JSON.stringify(ctx.validate.errors)).toBe(true);
    const checked = kit.checkCapture(written, ctx, { file: out });
    expect(checked.verdict, JSON.stringify(checked.checks)).not.toBe('fail');

    // The comparison: the same card as the profile's (the reference host), so the GPU values match.
    expect(compare?.kind).toBe('gpu-dataset-compare');
    expect(compare?.captures[0]?.sameModel).toBe(true);
    expect(compare?.captures[0]?.preconditions.find((p) => p.check === 'profile-switch')?.ok).toBe(false);
    expect(summary.compare?.verdict).toBe(compare?.captures[0]?.verdict);
    expect(summary.compare?.counts.match).toBeGreaterThan(100);

    // The report: evidence for the compared entries; on the stock build the GPU values come from the identity tier's
    // script (a page-level component), so they stay `reported` and nothing becomes exact.
    const report = env.report();
    expectHonest(report);
    const doc = report.toJSON();
    expect(doc.captures).toHaveLength(1);
    expect(doc.captures?.[0]?.captureId).toBe(capture.captureId);
    const records = doc.evidence.filter((r) => r.id.startsWith('ev_capture_'));
    expect(records.length).toBe(summary.evidence.length);
    expect(records.length).toBeGreaterThan(50);
    expect(
      records.every((r) => r.kind === 'probe' && r.profile === PROFILE && r.profileHash === doc.profile.hash),
    ).toBe(true);
    const renderer = report.entry('gpu.webgl.unmaskedRenderer');
    expect(renderer).toMatchObject({ status: 'reported', mechanism: 'script-override', verifiedBy: ['probe'] });
    expect(renderer?.observed).toMatch(/RTX 5070 Ti/);
    for (const e of summary.entries) if (e.from !== 'approximate' || e.to !== 'exact') expect(e.to).toBe(e.from);
    expect(summary.entries.some((e) => e.to === 'exact' && e.from !== 'exact')).toBe(false);
  });

  it('a dry run has nothing to capture; scenes need a folder for their images', async () => {
    const dry = await launch(PROFILE, { cwd: repoRoot, env: cleanEnv(), config: false, dryRun: true });
    await expect(dry.capture()).rejects.toMatchObject({ code: 'EB_BROWSER_LAUNCH' });
    const launcher = new FakeLauncher({ product: 'Edg/159.0.4402.78', ...(await referenceKitData()) });
    const env = await launch(PROFILE, sessionOptions(launcher));
    try {
      await expect(env.capture({ scenes: true })).rejects.toMatchObject({ code: 'EB_CONFIG_INVALID' });
      await expect(env.capture({ kitDir: path.join(dir, 'no-kit') })).rejects.toMatchObject({
        code: 'EB_COMPONENT_MISSING',
      });
    } finally {
      await env.close();
    }
    await expect(env.capture()).rejects.toMatchObject({ code: 'EB_BROWSER_LAUNCH' });
  });

  it('a page that never produces a capture is recorded as a page error, not compared', async () => {
    const launcher = new FakeLauncher({ product: 'Edg/159.0.4402.78' });
    const env = await launch(PROFILE, sessionOptions(launcher));
    try {
      const r = await env.capture({ timeoutMs: 600 });
      expect(r.capture.pageError).toMatch(/^timeout/);
      expect(r.capture.browserCapture).toBeNull();
      // The comparison still runs (every page field missing): nothing in the report becomes exact from it.
      const doc = env.report().toJSON();
      expect(doc.captures?.[0]?.captureId).toBe(r.capture.captureId);
      expect(doc.evidence.filter((e) => e.id.startsWith('ev_capture_') && e.match)).toHaveLength(
        r.summary.entries.filter((e) => e.evidence && e.matched === e.fields).length,
      );
      expectHonest(env.report());
    } finally {
      await env.close();
    }
  });
});

describe('env.capture() on the devicelab Chromium build (native tier, fake process)', () => {
  const nativeProfile = {
    id: 'test-native-rtx5070ti',
    extends: BASE_PROFILE,
    browser: { name: 'chromium', version: '159.0.8154.112' },
    gpu: { ref: 'gpu/nvidia-rtx-5070-ti', backend: 'd3d11' },
  } as const;

  it('entries planned exact become exact only when every field they cover matched', async () => {
    const launcher = new FakeLauncher({ product: 'Chrome/159.0.8154.112', ...(await referenceKitData()) });
    const env = await launch(
      nativeProfile,
      sessionOptions(launcher, {
        executablePath: 'C:\\fake\\devicelab\\chrome.exe',
        full: {
          sessionsDir: path.join(dir, 'sessions'),
          browsersPath: path.join(dir, 'cache'),
          build: 'devicelab-chromium',
        },
        hooks: { launcher, detect: async () => [], executableVersion: async () => '159.0.8154.112' },
      }),
    );
    let result: Awaited<ReturnType<typeof env.capture>>;
    try {
      expect(env.plan.gpu.tier).toBe('native');
      for (const field of ['gpu.webgl', 'gpu.webgl2', 'gpu.webgpu', 'gpu.decisions'])
        expect(env.report().entry(field)).toMatchObject({ status: 'approximate', reason: { code: 'no-evidence' } });
      result = await env.capture({ native: false });
    } finally {
      await env.close();
    }
    const { capture, summary } = result;
    const md = capture.metadata as Record<string, Record<string, unknown>>;
    // The profile switch: record id and SHA-256 of the switch value, never the value itself.
    expect(md.profile).toMatchObject({ switch: '--envbuild-gpu-profile', sha256Of: 'switch value' });
    expect((md.launch?.switches as string[] | undefined)?.find((s) => s.startsWith('--envbuild-gpu-profile'))).toBe(
      '--envbuild-gpu-profile=<redacted: see metadata.profile>',
    );
    const payload = launcher.launched[0]?.spec.args.find((a) => a.startsWith('--envbuild-gpu-profile='))?.split('=')[1];
    expect(JSON.stringify(capture).includes(payload as string)).toBe(false);
    expect((md.browser as { name: string }).name).toBe('chromium');
    // Profiled session, no native part: the host GPU comes from the plan's host.
    expect((md.host?.gpu as { source?: string } | undefined)?.source).toBe('unavailable');
    expect(result.compare?.options.hostGpu).toBe('0x10de:0x2c05');

    const report = env.report();
    expectHonest(report);
    const byField = new Map(summary.entries.map((e) => [e.field, e]));
    for (const field of ['gpu.webgl', 'gpu.webgl2', 'gpu.webgpu', 'gpu.decisions']) {
      const effect = byField.get(field);
      const entry = report.entry(field);
      expect(effect, field).toBeDefined();
      if (effect && effect.matched === effect.fields) {
        expect(entry, field).toMatchObject({ status: 'exact', verifiedBy: ['probe'] });
      } else {
        expect(entry?.status, field).toBe('approximate');
        expect(entry?.reason?.code, field).not.toBe('no-evidence');
      }
    }
    expect(byField.get('gpu.webgl2')).toMatchObject({ to: 'exact' });
    expect(report.entry('gpu.webgl2')?.evidence?.some((id) => id.startsWith('ev_capture_'))).toBe(true);
    // The physical GPU stays the host's: a capture never makes it exact.
    expect(report.entry('gpu.ref')?.status).not.toBe('exact');
  });
});

describe('applyCaptureEvidence (report rules)', () => {
  /** A planned document of the native tier, with session-like statuses for the GPU entries. */
  async function nativeDoc(): Promise<AppliedReportDocument> {
    const env = await launch(
      {
        id: 'test-native',
        extends: BASE_PROFILE,
        browser: { name: 'chromium', version: '159.0.8154.112' },
        gpu: { ref: 'gpu/nvidia-rtx-5080', backend: 'd3d11' },
      },
      { cwd: repoRoot, env: cleanEnv(), config: false, dryRun: true, full: { build: 'devicelab-chromium' } },
    );
    return env.report().toJSON();
  }
  const field = (path: string, status: string, extra: Record<string, unknown> = {}) => ({
    path,
    layer: 'A',
    scope: 'profile',
    metric: 'exact',
    status,
    gating: true,
    expected: 1,
    actual: status === 'match' ? 1 : status === 'missing' ? null : 0,
    ...extra,
  });
  const compared = (fields: ReturnType<typeof field>[]) =>
    ({
      kind: 'gpu-dataset-compare',
      tool: 'gpu-dataset/compare',
      toolVersion: '0.1.0',
      captures: [
        {
          captureId: 'cap-2026-12-26-test',
          verdict: fields.some((f) => f.status === 'mismatch') ? 'fail' : 'pass',
          counts: {},
          preconditions: [],
          hostGpu: { vendor: null, device: null, name: null, architecture: null, source: 'test' },
          sameModel: null,
          fields,
        },
      ],
      aggregate: { failingFields: [], hostLimitedFields: [] },
    }) as never;
  const capture = {
    captureId: 'cap-2026-12-26-test',
    schemaVersion: '0.2.1',
    metadata: { browser: { name: 'chromium' } },
  } as CaptureDocument;

  it('promotes a planned-exact, unverified entry only when all of its fields match', async () => {
    const doc = await nativeDoc();
    const s = applyCaptureEvidence(doc, {
      capture,
      compare: compared([
        field('webgl2.params.MAX_SAMPLES', 'match'),
        field('webgl2.params.MAX_TEXTURE_SIZE', 'match'),
        field('webgl1.params.MAX_TEXTURE_SIZE', 'match'),
        field('webgl1.extensions', 'missing'),
        field('webgpu.limits.maxBindGroups', 'mismatch'),
        field('decisions.featureStatus', 'lower', { hostLimit: { confirmed: true } }),
        field('spec.tmus', 'not-comparable'),
      ]),
    });
    expect(doc.entries['gpu.webgl2']).toMatchObject({
      status: 'exact',
      verifiedBy: ['probe'],
      evidence: ['ev_capture_3'],
    });
    // a field the capture lacks: matching evidence for the rest, the status stays unverified
    expect(doc.entries['gpu.webgl']).toMatchObject({ status: 'approximate', reason: { code: 'no-evidence' } });
    expect(doc.entries['gpu.webgl']?.reason?.detail).toMatch(/matched 1 of 2.*webgl1\.extensions/);
    expect(doc.entries['gpu.webgpu']).toMatchObject({ status: 'approximate', reason: { code: 'readback-mismatch' } });
    expect(doc.entries['gpu.webgpu']?.deviation).toMatch(/webgpu\.limits\.maxBindGroups mismatch/);
    expect(doc.entries['gpu.decisions']).toMatchObject({ status: 'approximate', reason: { code: 'host-limited' } });
    expect(s.entries.find((e) => e.field === 'gpu.webgl2')).toMatchObject({
      from: 'approximate',
      to: 'exact',
      matched: 2,
    });
    expect(doc.evidence.map((r) => [r.id, r.subject, r.match])).toEqual([
      ['ev_capture_1', 'gpu.decisions', false],
      ['ev_capture_2', 'gpu.webgl', true],
      ['ev_capture_3', 'gpu.webgl2', true],
      ['ev_capture_4', 'gpu.webgpu', false],
    ]);
    expect(doc.summary.exact).toBe(Object.values(doc.entries).filter((e) => e.status === 'exact').length);
    expect(doc.captures?.[0]?.evidence).toHaveLength(4);
  });

  it('compares each planned feature status on its own; the decisions group covers the whole map', async () => {
    const statuses = (treesInViz: string) => ({ gpu_compositing: 'enabled', trees_in_viz: treesInViz });
    const expected = statuses('disabled_off');
    const doc = await nativeDoc();
    expect(doc.entries['gpu.decisions.featureStatus.trees_in_viz']).toMatchObject({
      requested: 'disabled_off',
      status: 'approximate',
      reason: { code: 'no-evidence' },
    });
    applyCaptureEvidence(doc, {
      capture,
      compare: compared([field('decisions.featureStatus', 'match', { expected, actual: expected })]),
    });
    expect(doc.entries['gpu.decisions.featureStatus.trees_in_viz']).toMatchObject({
      status: 'exact',
      observed: 'disabled_off',
      verifiedBy: ['probe'],
    });
    expect(doc.evidence.find((r) => r.subject === 'gpu.decisions.featureStatus.trees_in_viz')).toMatchObject({
      expected: 'disabled_off',
      observed: 'disabled_off',
      match: true,
    });
    // The build's own status (the field trial testing config's TreesInViz): a mismatch, never exact.
    const other = await nativeDoc();
    applyCaptureEvidence(other, {
      capture,
      compare: compared([field('decisions.featureStatus', 'mismatch', { expected, actual: statuses('enabled_on') })]),
    });
    expect(other.entries['gpu.decisions.featureStatus.trees_in_viz']).toMatchObject({
      status: 'approximate',
      reason: { code: 'readback-mismatch' },
      observed: 'enabled_on',
    });
    expect(other.entries['gpu.decisions']?.status).toBe('approximate');
    // An entry that asks for something else than the record's status (a list outcome) gets no evidence from it.
    const listOutcome = await nativeDoc();
    const e = listOutcome.entries['gpu.decisions.featureStatus.trees_in_viz'];
    if (!e) throw new Error('no trees_in_viz entry');
    e.requested = 'blocklisted';
    applyCaptureEvidence(listOutcome, {
      capture,
      compare: compared([field('decisions.featureStatus', 'match', { expected, actual: expected })]),
    });
    expect(e.evidence).toBeUndefined();
    expect(e.status).toBe('approximate');
  });

  it('lowers an exact entry on a mismatch and keeps reported or unsupported statuses', async () => {
    const doc = await nativeDoc();
    const renderer = doc.entries['gpu.webgl.unmaskedRenderer'];
    if (!renderer) throw new Error('no renderer entry');
    renderer.status = 'exact';
    delete renderer.reason;
    renderer.evidence = ['ev_session_1'];
    const ref = doc.entries['gpu.gpuInfo'];
    applyCaptureEvidence(
      doc,
      {
        capture,
        compare: compared([
          field('identity.webgl.unmaskedRenderer', 'mismatch', { expected: 'A', actual: 'B' }),
          field('identity.pci', 'mismatch'),
        ]),
      },
      7,
    );
    expect(renderer).toMatchObject({ status: 'approximate', reason: { code: 'readback-mismatch' }, observed: 'B' });
    expect(renderer.evidence).toEqual(['ev_session_1', 'ev_capture_8']);
    // gpu.gpuInfo was planned host-limited: it keeps that reason and gains the deviation
    expect(doc.entries['gpu.gpuInfo']).toMatchObject({ status: ref?.status, reason: { code: 'host-limited' } });
    expect(doc.entries['gpu.gpuInfo']?.deviation).toMatch(/identity\.pci/);
  });

  it('maps dataset paths to the most specific report entry', () => {
    const entries = {
      'gpu.webgl.unmaskedRenderer': 1,
      'gpu.webgl.vendor': 1,
      'gpu.webgl.renderer': 1,
      'gpu.webgl.params.MAX_SAMPLES': 1,
      'gpu.webgl2': 1,
      'gpu.webgpu.limits': 1,
      'gpu.video.capabilities': 1,
      'gpu.gpuInfo': 1,
    };
    expect(reportFieldsFor('identity.webgl.unmaskedRenderer', entries, 'edge')).toEqual([
      { field: 'gpu.webgl.unmaskedRenderer' },
    ]);
    expect(reportFieldsFor('identity.webgl.maskedVendorRenderer', entries, 'edge')).toEqual([
      { field: 'gpu.webgl.vendor', index: 0 },
      { field: 'gpu.webgl.renderer', index: 1 },
    ]);
    expect(reportFieldsFor('webgl1.params.MAX_SAMPLES', entries, 'edge')).toEqual([
      { field: 'gpu.webgl.params.MAX_SAMPLES' },
    ]);
    expect(reportFieldsFor('webgl1.params.MAX_TEXTURE_SIZE', entries, 'edge')).toEqual([]);
    expect(reportFieldsFor('webgl2.params.MAX_SAMPLES', entries, 'edge')).toEqual([{ field: 'gpu.webgl2' }]);
    expect(reportFieldsFor('webgpu.limits.maxBindGroups', entries, 'edge')).toEqual([{ field: 'gpu.webgpu.limits' }]);
    expect(reportFieldsFor('media.decodingInfo@edge', entries, 'edge')).toEqual([{ field: 'gpu.video.capabilities' }]);
    expect(reportFieldsFor('media.decodingInfo@brave+chrome', entries, 'edge')).toEqual([]);
    expect(reportFieldsFor('media.videoEncoderConfig', entries, 'edge')).toEqual([{ field: 'gpu.video.capabilities' }]);
    expect(reportFieldsFor('identity.pci', entries, 'edge')).toEqual([{ field: 'gpu.gpuInfo' }]);
    // One entry per video API when the plan has them.
    const perApi = { ...entries, 'gpu.video.encodingInfo': 1, 'gpu.video.videoEncoderConfig': 1 };
    expect(reportFieldsFor('media.encodingInfo@edge', perApi, 'edge')).toEqual([{ field: 'gpu.video.encodingInfo' }]);
    expect(reportFieldsFor('media.videoEncoderConfig', perApi, 'edge')).toEqual([
      { field: 'gpu.video.videoEncoderConfig' },
    ]);
    expect(reportFieldsFor('media.decodingInfo', perApi, 'edge')).toEqual([{ field: 'gpu.video.capabilities' }]);
    expect(reportFieldsFor('spec.tmus', entries, 'edge')).toEqual([]);
    // Feature statuses: the decisions group, and each feature that has its own entry.
    const withStatus = { ...entries, 'gpu.decisions': 1, 'gpu.decisions.featureStatus.trees_in_viz': 1 };
    expect(reportFieldsFor('decisions.featureStatus', withStatus, 'chromium')).toEqual([
      { field: 'gpu.decisions' },
      { field: 'gpu.decisions.featureStatus.trees_in_viz', key: 'trees_in_viz' },
    ]);
    expect(reportFieldsFor('decisions.driverBugWorkarounds', withStatus, 'chromium')).toEqual([
      { field: 'gpu.decisions' },
    ]);
  });
});

describe('the capture kit (assemble.mjs) switch redaction', () => {
  it('drops the session switches and redacts profile values and file paths', async () => {
    const kit = (await import(pathToFileURL(path.join(DEFAULT_KIT_DIR, 'assemble.mjs')).href)) as {
      recordableSwitches(a: string[]): string[];
      recordedSwitch(s: string): string;
    };
    const args = [
      '--user-data-dir=C:\\Users\\someone\\AppData\\Local\\Temp\\devicelab-session-x\\user-data',
      '--remote-debugging-pipe',
      '--remote-debugging-port=0',
      '--enable-automation',
      '--headless',
      '--use-angle=d3d11',
      '--lang=en-US',
      '--envbuild-gpu-profile=eyJiYWNrZW5kcyI6e319',
      '--use-file-for-fake-video-capture=C:\\Users\\someone\\cam.y4m',
      '--log-file=/home/someone/log.txt',
    ];
    expect(kit.recordableSwitches(args).map(kit.recordedSwitch)).toEqual([
      '--headless',
      '--use-angle=d3d11',
      '--lang=en-US',
      '--envbuild-gpu-profile=<redacted: see metadata.profile>',
      '--use-file-for-fake-video-capture=<redacted: file path>',
      '--log-file=<redacted: file path>',
    ]);
  });
});
