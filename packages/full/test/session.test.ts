import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { AppliedReport, countStatuses } from '@devicelab/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CdpConnection, PipeTransport, parseDevToolsUrl } from '../src/cdp/connection.js';
import { planLaunch } from '../src/plan/index.js';
import type { PolicyWriter } from '../src/session/config-writer.js';
import { startSession } from '../src/session/lifecycle.js';
import type { GpuPart } from '../src/types.js';
import { FakeLauncher } from './fake-browser.js';
import { readResearch, win11EdgeProfile, windowsHostOther } from './fixtures.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'devicelab-session-test-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const plan = () => planLaunch(win11EdgeProfile(), { host: windowsHostOther });
const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );

describe('session lifecycle (fake process, fake CDP browser)', () => {
  it('writes config, launches, attaches, applies overrides before the page runs, reads back, tears down', async () => {
    const launcher = new FakeLauncher();
    const p = plan();
    const session = await startSession(p, {
      executablePath: 'C:\\fake\\msedge.exe',
      launcher,
      sessionsDir: dir,
      timeoutMs: 2000,
    });
    const browser = launcher.launched[0];
    if (!browser) throw new Error('not launched');

    // Launch-time files and the command line
    expect(browser.spec.executable).toBe('C:\\fake\\msedge.exe');
    expect(browser.spec.transport).toBe('pipe');
    const udd = path.join(session.sessionRoot, 'user-data');
    expect(browser.spec.args).toContain(`--user-data-dir=${udd}`);
    const prefs = JSON.parse(await readFile(path.join(udd, 'Default', 'Preferences'), 'utf8'));
    expect(prefs.intl.accept_languages).toBe('en-GB,en');
    expect(await exists(path.join(udd, 'Local State'))).toBe(true);
    expect(await exists(path.join(session.sessionRoot, 'policies', 'managed', 'devicelab.json'))).toBe(true);

    // Command order: version, browser-level commands, auto-attach, page target, page overrides, resume
    const methods = browser.received.map((m) => (m.sessionId ? `${m.sessionId}:${m.method}` : m.method));
    expect(methods.slice(0, 5)).toEqual([
      'Browser.getVersion',
      'Browser.setPermission',
      'Browser.setPermission',
      'Target.setAutoAttach',
      'Target.createTarget',
    ]);
    const pageCmds = methods.filter((m) => m.startsWith('S1:'));
    const resume = pageCmds.indexOf('S1:Runtime.runIfWaitingForDebugger');
    expect(resume).toBeGreaterThan(0);
    for (const c of p.cdp.filter(
      (x) => x.target === 'page' && x.phase === 'launch' && (!x.realms || x.realms.includes('page')),
    )) {
      expect(pageCmds.indexOf(`S1:${c.method}`), c.method).toBeLessThan(resume);
    }
    // Auto-attach via @devicelab/instrumentation's target manager: paused targets, flat sessions, recursive
    expect(browser.received.find((m) => m.method === 'Target.setAutoAttach')?.params).toMatchObject({
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
      filter: expect.any(Array),
    });
    expect(pageCmds[0]).toBe('S1:Target.setAutoAttach');
    // The OOPIF the page attached gets the same commands before it is resumed
    const frameCmds = methods.filter((m) => m.startsWith('I1:'));
    const frameResume = frameCmds.indexOf('I1:Runtime.runIfWaitingForDebugger');
    expect(frameResume).toBeGreaterThan(0);
    expect(frameCmds.indexOf('I1:Emulation.setTimezoneOverride')).toBeLessThan(frameResume);
    expect(frameCmds.indexOf('I1:Emulation.setTimezoneOverride')).toBeGreaterThan(0);
    // The worker gets the non-document commands before it resumes; the ones it lacks are recorded unsupported
    const workerCmds = methods.filter((m) => m.startsWith('W1:'));
    expect(workerCmds.at(-1)).toBe('W1:Runtime.runIfWaitingForDebugger');
    expect(workerCmds.some((m) => m.startsWith('W1:Page.'))).toBe(false);
    expect(session.pageSessions.has('S1')).toBe(true);
    expect(session.pageSessions.has('W1')).toBe(false);
    const tzResults = session.initResults.filter((x) => x.method === 'Emulation.setTimezoneOverride');
    expect(Object.fromEntries(tzResults.map((x) => [x.targetId, x.status]))).toEqual({
      T1: 'ok',
      IT1: 'ok',
      WT1: 'unsupported',
    });

    // Read-back in devicelab's isolated world of the page's main frame (frame id = target id)
    expect(browser.worlds).toEqual([{ sessionId: 'S1', frameId: 'T1', worldName: '__devicelab' }]);
    expect(session.probe.length).toBeGreaterThan(5);
    expect(session.probe.every((c) => c.match)).toBe(true);

    // Report
    const r = session.report();
    expect(r.engine.browser).toMatchObject({
      name: 'edge',
      version: '159.0.4402.72',
      product: 'Edg/159.0.4402.72',
      build: 'stock',
    });
    // ADR 0010: exact only with a matching session evidence record, cited by id
    expect(r.entries.timezone).toMatchObject({
      expected: 'exact',
      status: 'exact',
      observed: 'Europe/London',
      verifiedBy: ['probe'],
      mechanism: 'native-hook',
      realms: ['window'],
      basis: 'authored',
      fidelity: 'exact',
    });
    const tzEvidence = r.evidence.find((x) => x.id === r.entries.timezone?.evidence?.[0]);
    expect(tzEvidence).toMatchObject({
      kind: 'probe',
      subject: 'timezone',
      realms: ['window'],
      observed: 'Europe/London',
      match: true,
    });
    expect(r.evidence.map((x) => x.id)).toEqual(r.evidence.map((_, i) => `ev_session_${i + 1}`));
    expect(r.entries['browser.version']).toMatchObject({ status: 'exact', verifiedBy: ['probe'] });
    // Planned exact, but nothing read it back: approximate / no-evidence, with the plan's expectation kept
    expect(r.entries['automation.protocol']).toMatchObject({
      expected: 'exact',
      status: 'approximate',
      reason: { code: 'no-evidence' },
    });
    expect(r.entries['automation.protocol']?.evidence).toBeUndefined();
    // Policies were only written to the session root: not claimed
    expect(r.entries['browser.settings.trackingPrevention']).toMatchObject({
      status: 'unsupported',
      mechanism: 'none',
      mechanismDetail: 'policy:TrackingPrevention',
      reason: { code: 'not-applied', detail: expect.stringMatching(/policy not applied/) },
    });
    // Delegated packages absent from this session: not claimed
    expect(r.entries['memory.deviceMemoryGB']).toMatchObject({
      status: 'unsupported',
      mechanism: 'none',
      mechanismDetail: expect.stringMatching(/^script-override:/),
      reason: { code: 'delegate-missing', detail: expect.stringMatching(/@devicelab\/instrumentation/) },
    });
    // The GPU values script is part of every session (identity tier): reported, never exact; this fake browser has
    // no WebGL, so nothing was read back.
    expect(r.entries['gpu.webgl.unmaskedRenderer']).toMatchObject({
      expected: 'reported',
      status: 'reported',
      mechanism: 'script-override',
    });
    expect(r.entries['network.tls.minVersion']?.status).toBe('unsupported');
    // The whole report matches the shared schema (status rules, derived fidelity, evidence ids)
    const parsed = AppliedReport.safeParse(r);
    expect(parsed.success, JSON.stringify(parsed.error?.issues.slice(0, 3))).toBe(true);
    expect(r.summary).toEqual(countStatuses(r.entries));
    expect(r.automation.launchSwitches.map((s) => s.switch)).toContain('--remote-debugging-pipe');
    // Per-command init results are part of the report; worker-only gaps do not lower a verified entry
    expect(r.init?.find((x) => x.targetId === 'WT1' && x.method === 'Emulation.setTimezoneOverride')).toMatchObject({
      status: 'unsupported',
      fields: ['timezone'],
    });
    expect(r.init?.filter((x) => x.targetId === 'browser').map((x) => x.status)).toEqual(['ok', 'ok']);
    // The legacy CdpClient view saw every command
    expect(session.cdp.sent.map((x) => x.method)).toContain('Runtime.runIfWaitingForDebugger');

    // Teardown
    const final = await session.close();
    expect(browser.received.at(-1)?.method).toBe('Browser.close');
    expect(browser.killed).toBe(false);
    expect(await exists(session.sessionRoot)).toBe(false);
    expect(final.session.endedAt).toBeDefined();
    expect(await session.close()).toBe(final); // idempotent
  });

  it('marks fields whose read-back differs, and honours delegates and policy writers that do apply', async () => {
    const launcher = new FakeLauncher({ probeOverride: { hardwareConcurrency: 4 } });
    const writes: string[] = [];
    const policyWriter: PolicyWriter = {
      async write(policies) {
        writes.push(...policies.map((x) => x.name));
        return { applied: true, location: 'test-user-hive', detail: 'written for the session user' };
      },
    };
    const session = await startSession(plan(), {
      executablePath: 'msedge',
      launcher,
      sessionsDir: dir,
      policyWriter,
      delegates: ['@devicelab/instrumentation', '@devicelab/grid'],
      timeoutMs: 2000,
    });
    const r = session.report();
    expect(r.entries['cpu.hardwareConcurrency']).toMatchObject({ status: 'approximate', observed: 4 });
    expect(r.entries['cpu.hardwareConcurrency']?.deviation).toMatch(/read back 4, expected 16/);
    expect(writes).toContain('TrackingPrevention');
    // Applied, but the probe does not read it back: still no evidence
    expect(r.entries['browser.settings.trackingPrevention']).toMatchObject({
      expected: 'exact',
      status: 'approximate',
      reason: { code: 'no-evidence' },
    });
    expect(r.entries['cpu.hardwareConcurrency']?.reason).toEqual({ code: 'readback-mismatch' });
    expect(r.entries['gpu.webgl.unmaskedRenderer']?.status).toBe('reported');
    await session.close();
  });

  it('flags a browser that is not the pinned version', async () => {
    const launcher = new FakeLauncher({ product: 'Edg/158.0.4300.1' });
    const session = await startSession(plan(), {
      executablePath: 'msedge',
      launcher,
      sessionsDir: dir,
      timeoutMs: 2000,
    });
    expect(session.report().entries['browser.version']).toMatchObject({
      status: 'approximate',
      observed: 'Edg/158.0.4300.1',
      reason: { code: 'version-mismatch' },
      evidence: ['ev_session_1'],
    });
    await session.close();
  });

  it('reports init commands the browser lacks or fails as unsupported or approximate (not-applied)', async () => {
    const launcher = new FakeLauncher({
      unsupportedMethods: ['Emulation.setHardwareConcurrencyOverride'],
      failMethods: ['Emulation.setTimezoneOverride'],
    });
    const session = await startSession(plan(), {
      executablePath: 'msedge',
      launcher,
      sessionsDir: dir,
      timeoutMs: 2000,
    });
    const r = session.report();
    expect(r.entries['cpu.hardwareConcurrency']).toMatchObject({
      status: 'unsupported',
      mechanism: 'none',
      reason: { code: 'not-applied', detail: expect.stringMatching(/setHardwareConcurrencyOverride unsupported/) },
    });
    expect(r.entries.timezone).toMatchObject({
      status: 'approximate',
      reason: { code: 'not-applied', detail: expect.stringMatching(/setTimezoneOverride failed/) },
    });
    // A command that applied and read back still counts
    expect(r.entries.locale?.status).toBe('exact');
    const parsed = AppliedReport.safeParse(r);
    expect(parsed.success, JSON.stringify(parsed.error?.issues.slice(0, 3))).toBe(true);
    // The pages were still resumed
    const b = launcher.launched[0];
    expect(b?.received.some((m) => m.sessionId === 'S1' && m.method === 'Runtime.runIfWaitingForDebugger')).toBe(true);
    await session.close();
  });

  it('kills a browser that does not exit after Browser.close', async () => {
    const launcher = new FakeLauncher({ ignoreClose: true });
    const session = await startSession(plan(), {
      executablePath: 'msedge',
      launcher,
      sessionsDir: dir,
      timeoutMs: 50,
      probe: false,
    });
    await session.close();
    expect(launcher.launched[0]?.killed).toBe(true);
  });

  it('cleans up when the launch fails', async () => {
    await expect(
      startSession(plan(), {
        executablePath: 'missing.exe',
        launcher: new FakeLauncher({ fail: true }),
        sessionsDir: dir,
      }),
    ).rejects.toMatchObject({ code: 'EB_BROWSER_LAUNCH' });
    expect(await readdir(dir)).toEqual([]);
  });

  it("a resource container's launcher starts the browser unless a launcher is given; assign still runs", async () => {
    const events: string[] = [];
    const contained = new FakeLauncher();
    const container = {
      launcher: contained,
      assign: async (pid: number) => {
        events.push(`assign ${pid}`);
      },
      dispose: async () => {
        events.push('dispose');
      },
    };
    const session = await startSession(plan(), {
      executablePath: 'msedge',
      container,
      sessionsDir: dir,
      timeoutMs: 2000,
      probe: false,
    });
    await session.close();
    expect(contained.launched).toHaveLength(1);
    expect(contained.launched[0]?.spec.transport).toBe('pipe');
    expect(events).toEqual(['assign 4242', 'dispose']);

    const given = new FakeLauncher();
    const other = new FakeLauncher();
    const s2 = await startSession(plan(), {
      executablePath: 'msedge',
      launcher: given,
      container: { ...container, launcher: other },
      sessionsDir: dir,
      timeoutMs: 2000,
      probe: false,
    });
    await s2.close();
    expect(given.launched).toHaveLength(1);
    expect(other.launched).toHaveLength(0);
  });

  it('surfaces protocol errors and kills the process', async () => {
    const launcher = new FakeLauncher({ failMethods: ['Target.setAutoAttach'] });
    await expect(
      startSession(plan(), { executablePath: 'msedge', launcher, sessionsDir: dir, timeoutMs: 2000 }),
    ).rejects.toMatchObject({
      code: 'EB_PROTOCOL',
    });
    expect(launcher.launched[0]?.killed).toBe(true);
  });

  it('opens further pages with the overrides applied', async () => {
    const launcher = new FakeLauncher();
    const session = await startSession(plan(), {
      executablePath: 'msedge',
      launcher,
      sessionsDir: dir,
      timeoutMs: 2000,
      probe: false,
    });
    const page = await session.newPage('https://app.test/');
    expect(page.sessionId).toBe('S1');
    const b = launcher.launched[0];
    const s1 = b?.received.filter((m) => m.sessionId === 'S1').map((m) => m.method) ?? [];
    expect(s1).toContain('Emulation.setTimezoneOverride');
    expect(s1.at(-1)).toBe('Page.navigate');
    await session.close();
  });
});

describe('session read-back: devicelab build, client hints, media features', () => {
  const rtx5080 = readResearch<GpuPart>('gpu-dataset/parts/gpu/nvidia-rtx-5080.json');
  const nativePlan = () =>
    planLaunch(
      win11EdgeProfile({
        browser: { name: 'chromium', version: '159.0.8154.112' },
        gpu: { ref: 'gpu/nvidia-rtx-5080', backend: 'd3d11', part: rtx5080 },
      }),
      { host: windowsHostOther, build: 'devicelab-chromium' },
    );

  it('devicelab build: the WebGL identity read back makes the native-tier entries exact with evidence', async () => {
    const launcher = new FakeLauncher({ product: 'Chrome/159.0.8154.112' });
    const session = await startSession(nativePlan(), {
      executablePath: 'chrome',
      launcher,
      sessionsDir: dir,
      timeoutMs: 2000,
    });
    const r = session.report();
    expect(r.engine).toMatchObject({ browser: { build: 'devicelab-chromium' }, gpu: { tier: 'native' } });
    const e = r.entries['gpu.webgl.unmaskedRenderer'];
    expect(e).toMatchObject({ status: 'exact', mechanism: 'native-hook', verifiedBy: ['probe'], basis: 'inferred' });
    expect(e?.observed).toContain('RTX 5080 (0x00002C02)');
    expect(e?.fidelity).toBe('predicted');
    const ev = r.evidence.find((x) => x.id === e?.evidence?.[0]);
    expect(ev).toMatchObject({ subject: 'gpu.webgl.unmaskedRenderer', match: true, kind: 'probe' });
    expect(r.entries['gpu.webgl.unmaskedVendor']?.status).toBe('exact');
    // Capability groups are not read back field by field: planned exact, no evidence.
    expect(r.entries['gpu.webgl2']).toMatchObject({
      expected: 'exact',
      status: 'approximate',
      reason: { code: 'no-evidence' },
    });
    await session.close();
  });

  it('devicelab build: a browser that ignores the GPU profile switch gets readback-mismatch', async () => {
    const launcher = new FakeLauncher({ product: 'Chrome/159.0.8154.112', ignoreGpuProfile: true });
    const session = await startSession(nativePlan(), {
      executablePath: 'chrome',
      launcher,
      sessionsDir: dir,
      timeoutMs: 2000,
    });
    const e = session.report().entries['gpu.webgl.unmaskedRenderer'];
    expect(e).toMatchObject({ status: 'approximate', reason: { code: 'readback-mismatch' } });
    expect(e?.deviation).toMatch(/Iris/);
    await session.close();
  });

  it('stock identity tier: script-overlay identity entries are not compared with the host WebGL strings', async () => {
    const launcher = new FakeLauncher();
    const session = await startSession(plan(), {
      executablePath: 'msedge',
      launcher,
      sessionsDir: dir,
      timeoutMs: 2000,
    });
    // The unmasked strings differ from the host's: overlay entries, not read back here. The masked ones ("WebKit",
    // "WebKit WebGL") are the host's own, so the browser default is compared.
    expect(session.probe.filter((c) => c.field.startsWith('gpu.webgl')).map((c) => c.field)).toEqual([
      'gpu.webgl.vendor',
      'gpu.webgl.renderer',
    ]);
    const r = session.report();
    expect(r.entries['gpu.webgl.unmaskedRenderer']?.evidence).toBeUndefined();
    expect(r.entries['gpu.webgl.renderer']).toMatchObject({ status: 'exact', observed: 'WebKit WebGL' });
    await session.close();
  });

  it('compares the generated client hints, not only the UA string', async () => {
    const p = planLaunch(win11EdgeProfile(), {
      host: windowsHostOther,
      hostBrowser: { name: 'edge', version: '158.0.4300.1' },
    });
    const ok = await startSession(p, {
      executablePath: 'msedge',
      launcher: new FakeLauncher(),
      sessionsDir: dir,
      timeoutMs: 2000,
    });
    const check = ok.probe.find((c) => c.field === 'browser.userAgent');
    expect(check?.match).toBe(true);
    expect(check?.expected).toMatchObject({ string: expect.stringContaining('Edg/159'), platform: 'Windows' });
    await ok.close();
    const bad = await startSession(p, {
      executablePath: 'msedge',
      launcher: new FakeLauncher({ probeOverride: { clientHints: { platform: 'Linux' } } }),
      sessionsDir: dir,
      timeoutMs: 2000,
    });
    const e = bad.report().entries['browser.userAgent'];
    expect(e).toMatchObject({ status: 'approximate', reason: { code: 'readback-mismatch' } });
    await bad.close();
  });

  it('reads back orientation, contrast, transparency, forced colours, pointer and hover', async () => {
    const p = planLaunch(
      win11EdgeProfile({
        theme: { colorScheme: 'dark', reducedMotion: false, contrast: 'more', reducedTransparency: true },
        display: { ...win11EdgeProfile().display, orientation: 'landscape-primary' },
      }),
      { host: windowsHostOther },
    );
    const session = await startSession(p, {
      executablePath: 'msedge',
      launcher: new FakeLauncher(),
      sessionsDir: dir,
      timeoutMs: 2000,
    });
    const r = session.report();
    for (const f of [
      'theme.contrast',
      'theme.reducedTransparency',
      'input.pointer',
      'input.hover',
      'display.orientation',
    ])
      expect(r.entries[f], f).toMatchObject({ status: 'exact', verifiedBy: ['probe'] });
    expect(r.entries['theme.contrast']?.observed).toBe('more');
    await session.close();
  });
});

describe('CDP connection', () => {
  it('frames messages over the pipe and correlates responses and events', async () => {
    const toBrowser = new PassThrough();
    const fromBrowser = new PassThrough();
    const conn = new CdpConnection(new PipeTransport(toBrowser, fromBrowser), 1000);
    toBrowser.setEncoding('utf8');
    let wire = '';
    toBrowser.on('data', (c: string) => {
      wire += c;
    });
    const events: unknown[] = [];
    conn.on('Page.loadEventFired', (p, s) => events.push([p, s]));
    const pending = conn.send('Browser.getVersion');
    await new Promise((r) => setImmediate(r));
    expect(wire).toBe('{"id":1,"method":"Browser.getVersion","params":{}}\0');
    // Split frames across chunks
    fromBrowser.write('{"method":"Page.loadEventFired","params":{"timestamp":1},"sessionId":"S"}\0{"id":1,"res');
    fromBrowser.write('ult":{"product":"X/1"}}\0');
    expect(await pending).toEqual({ product: 'X/1' });
    expect(events).toEqual([[{ timestamp: 1 }, 'S']]);
    const failing = conn.send('Nope.method');
    fromBrowser.write('{"id":2,"error":{"code":-32601,"message":"not found"}}\0');
    await expect(failing).rejects.toMatchObject({ code: 'EB_PROTOCOL' });
    const timeout = new CdpConnection(new PipeTransport(new PassThrough(), new PassThrough()), 10).send('Slow.method');
    await expect(timeout).rejects.toMatchObject({ code: 'EB_TIMEOUT' });
    const closing = conn.send('Browser.close');
    fromBrowser.end();
    await expect(closing).rejects.toMatchObject({ code: 'EB_PROTOCOL' });
  });

  it('parses the DevTools URL from stderr', () => {
    expect(parseDevToolsUrl('DevTools listening on ws://127.0.0.1:9222/devtools/browser/abc')).toBe(
      'ws://127.0.0.1:9222/devtools/browser/abc',
    );
    expect(parseDevToolsUrl('[1225/040000.000:INFO] other')).toBeUndefined();
  });
});
