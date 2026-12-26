/**
 * Parity between the engines behind one `launch()`: the same profile launched with `engine: 'lite'` and in full mode
 * (on the fake browser process of fake-browser.ts) gives one report format with the same shared fields, and the values
 * both engines read back agree, because both derive them with the same @devicelab/surface code.
 *
 * Also full mode's own read-back probe run in a lite page against full mode's launch plan (moved here from
 * packages/lite/test/parity.test.ts: lite and full are siblings and import nothing from each other).
 */
import path from 'node:path';
import { compareProbe, PINNED, PROBE_EXPRESSION, type ProbeValues, planLaunch } from '@devicelab/full';
import { PINNED_BROWSERS } from '@devicelab/surface';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type AppliedReportDocument, type Environment, type LiteEnvironment, launch } from '../src/index.js';
import { FakeLauncher } from './fake-browser.js';
import { cleanEnv, PROFILE, repoRoot, rtxHost, tempDir } from './helpers.js';

let cleanup: () => Promise<void>;
let full: Environment;
let lite: LiteEnvironment;
let f: AppliedReportDocument;
let l: AppliedReportDocument;

beforeAll(async () => {
  const tmp = await tempDir();
  cleanup = tmp.cleanup;
  const isolated = { cwd: repoRoot, env: cleanEnv(), config: false as const };
  // The fake executable reports another Edge build, so full mode plans the profile's generated user agent and client
  // hints (as it does on any host whose browser differs from the profile's); headed, so no HeadlessChrome token.
  full = await launch(PROFILE, {
    ...isolated,
    host: rtxHost,
    timeout: 2000,
    headless: false,
    executablePath: 'C:\\fake\\msedge.exe',
    full: { sessionsDir: path.join(tmp.dir, 'sessions'), browsersPath: path.join(tmp.dir, 'cache') },
    hooks: {
      launcher: new FakeLauncher({ product: 'Edg/140.0.3485.54' }),
      detect: async () => [],
      executableVersion: async () => '140.0.3485.54',
    },
  });
  lite = await launch(PROFILE, { ...isolated, engine: 'lite' });
  f = full.report().toJSON();
  l = lite.report().toJSON();
});

afterAll(async () => {
  await full?.close();
  await lite?.close();
  await cleanup?.();
});

/** Report fields whose `requested` is a description of what the engine plans, not a profile value. */
const DESCRIPTIVE_REQUESTED = new Set([
  'automation.protocol',
  'browser.userAgent',
  'gpu.webgpu',
  'gpu.decisions',
  'gpu.video',
]);

const shared = () => Object.keys(f.entries).filter((k) => k in l.entries);

describe("launch(profile) and launch(profile, { engine: 'lite' }) on the same profile", () => {
  it('give the same environment members and report document format', async () => {
    for (const env of [full, lite] as const) {
      expect(env.id).toBeTypeOf('string');
      expect(env.dryRun).toBe(false);
      expect(env.profile.id).toBe(PROFILE);
      for (const m of ['newPage', 'report', 'close'] as const) expect(env[m]).toBeTypeOf('function');
      expect(env.report().phase).toBe('session');
    }
    expect(full.engine).toBe('full');
    expect(lite.engine).toBe('lite');
    // Document-level fields: same format, same profile block (id, hash, parts, layers, findings), same browser.
    for (const k of ['schemaVersion', 'kind', 'phase', 'devicelabVersion'] as const) expect(l[k]).toEqual(f[k]);
    expect(l.profile).toEqual(f.profile);
    expect(Object.keys(l.summary).sort()).toEqual(Object.keys(f.summary).sort());
    expect({ name: l.engine.browser.name, version: l.engine.browser.version }).toEqual({
      name: f.engine.browser.name,
      version: f.engine.browser.version,
    });
    expect([f.engine.kind, l.engine.kind]).toEqual(['full', 'lite']);
    expect(Object.keys(l).filter((k) => !(k in f))).toEqual(['surface']);
    expect(Object.keys(f).filter((k) => !(k in l))).toEqual(['performance']);
  });

  it('share the profile fields both engines report, with the same requested value, basis and source', () => {
    const keys = shared();
    expect(keys).toEqual(
      expect.arrayContaining([
        'browser.userAgent',
        'browser.settings.languages',
        'cpu.hardwareConcurrency',
        'memory.deviceMemoryGB',
        'display.screen',
        'display.scaleFactor',
        'display.availableArea',
        'locale',
        'timezone',
        'theme.colorScheme',
        'theme.reducedMotion',
        'input.touch',
        'input.pointer',
        'os.name',
      ]),
    );
    expect(keys.length).toBeGreaterThanOrEqual(40);
    for (const k of keys) {
      const [a, b] = [f.entries[k], l.entries[k]];
      if (!a || !b) throw new Error(k);
      if (!DESCRIPTIVE_REQUESTED.has(k)) expect(b.requested, `${k} requested`).toEqual(a.requested);
      if (k.startsWith('automation.')) continue;
      expect(b.basis, `${k} basis`).toBe(a.basis);
      expect(b.source, `${k} source`).toBe(a.source);
      expect(b.fidelity, `${k} fidelity is derived the same way`).toBeTypeOf('string');
    }
  });

  it('read back the same values where both engines verify a field with their probe', () => {
    // Statuses follow each engine's own rules (lite reports media-query answers as `reported`; full mode marks a
    // generated UA with placeholder client hints `approximate`), so this compares what the pages observed. Fields the
    // fake browser does not compute from the overrides it received (languages) are read-back mismatches in full mode
    // and left out.
    const verified = (e: AppliedReportDocument['entries'][string] | undefined) =>
      e?.verifiedBy?.includes('probe') === true && e.reason?.code !== 'readback-mismatch';
    const both = shared().filter((k) => verified(f.entries[k]) && verified(l.entries[k]));
    expect(both).toEqual(
      expect.arrayContaining([
        'browser.userAgent',
        'cpu.hardwareConcurrency',
        'display.screen',
        'display.scaleFactor',
        'locale',
        'timezone',
        'theme.colorScheme',
        'theme.reducedMotion',
        'input.touch',
      ]),
    );
    for (const k of both) {
      const lo = l.entries[k]?.observed;
      // Lite observes the string with navigator.userAgentData; full mode's probe reads the string.
      const liteValue = k === 'browser.userAgent' ? (lo as { string: string }).string : lo;
      // Full mode pairs the page's layout map with the browser's own (its isolated world); lite has only the page's.
      const fo = f.entries[k]?.observed;
      const fullValue = k === 'input.keyboardLayout' ? { layoutMap: (fo as { layoutMap: unknown }).layoutMap } : fo;
      expect(liteValue, k).toEqual(fullValue);
    }
  });

  it('present the same User-Agent string and client-hint brands (one generator in @devicelab/surface)', async () => {
    const ua = full.plan.cdp.find((c) => c.method === 'Emulation.setUserAgentOverride')?.params as {
      userAgent: string;
      userAgentMetadata: { brands: unknown[]; platform: string };
    };
    expect(ua.userAgent).toBe(lite.plan.navigator.userAgent);
    expect(ua.userAgentMetadata.brands).toEqual(lite.plan.navigator.userAgentData?.brands);
    expect(ua.userAgentMetadata.platform).toBe(lite.plan.navigator.userAgentData?.platform);
    const { page } = await lite.newPage();
    expect(await page.evaluate(() => navigator.userAgent)).toBe(ua.userAgent);
  });

  it('resolve channel aliases to the same pinned versions', () => {
    expect(PINNED_BROWSERS.browsers).toEqual(PINNED.browsers);
    expect(PINNED_BROWSERS.checked).toBe(PINNED.checked);
    expect(lite.plan.browser.version).toBe(full.plan.browser.version);
  });
});

describe("full mode's read-back probe in a lite page", () => {
  it("passes against full mode's launch plan", async () => {
    // A host browser that differs from the profile makes full mode plan the generated UA (cdp override).
    const plan = planLaunch(lite.profile.resolved, {
      host: { os: 'windows', arch: 'x64', osVersion: '10.0.26100' },
      hostBrowser: { name: 'chrome', version: '140.0.7339.0' },
    });
    const { page } = await lite.newPage();
    const values = await page.evaluate<ProbeValues>(`() => ${PROBE_EXPRESSION}`);
    const checks = compareProbe(plan, values);
    expect(checks.map((c) => c.field).sort()).toEqual(
      expect.arrayContaining([
        'browser.userAgent',
        'browser.settings.languages',
        'cpu.hardwareConcurrency',
        'display.scaleFactor',
        'display.screen',
        'locale',
        'theme.colorScheme',
        'theme.reducedMotion',
        'timezone',
        'input.touch',
      ]),
    );
    expect(checks.filter((c) => !c.match)).toEqual([]);
    // Full mode's planned values for fields its probe does not cover.
    const planned = (field: string) => plan.entries.find((e) => e.field === field && e.mechanism !== 'none');
    const r = lite.report();
    expect(r.entry('display.availableArea')?.observed).toEqual(planned('display.availableArea')?.requested);
    expect(r.entry('memory.deviceMemoryGB')?.observed).toBe(planned('memory.deviceMemoryGB')?.requested);
    expect(r.entry('display.orientation')?.requested).toBe(planned('display.orientation')?.requested);
    for (const field of [
      'gpu.webgl.unmaskedVendor',
      'gpu.webgl.unmaskedRenderer',
      'gpu.webgl.params.MAX_TEXTURE_SIZE',
      'gpu.webgl2.params.MAX_SAMPLES',
    ]) {
      expect(r.entry(field)?.observed, field).toEqual(planned(field)?.requested);
      // Both engines report these values without a GPU that enforces them.
      expect(r.entry(field)?.status, field).toBe(planned(field)?.expected);
    }
  });
});
