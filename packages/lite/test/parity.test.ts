/**
 * Parity for example-win11-edge-rtx5070ti-1440p: the probe-style values a page reads in lite mode equal the resolved
 * profile, full mode's launch plan (its own read-back probe runs unchanged in a lite page), a real Edge 159 capture
 * on the profile's GPU, and the UA-CH observation of Edge 159. Also measures session start time.
 */
import { compareProbe, PROBE_EXPRESSION, type ProbeValues, planLaunch } from '@devicelab/full';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLiteSession, type LiteSession } from '../src/index.js';
import { readRepoJson, targetProfile } from './fixtures.js';

let session: LiteSession;
type Value = Awaited<ReturnType<typeof targetProfile>>['value'];
let value: Value;

beforeAll(async () => {
  const p = await targetProfile();
  value = p.value;
  session = await createLiteSession(p);
});
afterAll(async () => {
  await session.close();
});

const NON_PARAMS = new Set(['extensions', 'precision', 'contextAttributes', 'version', 'renderbufferSampleCounts']);

describe('lite probe values equal the resolved profile', () => {
  it('navigator, screen, DPR and matchMedia answers', async () => {
    const r = session.report();
    const obs = (f: string) => r.entries[f]?.observed;
    const d = value.display as NonNullable<Value['display']>;
    const scale = d.scaleFactor as number;
    expect(obs('cpu.hardwareConcurrency')).toBe(value.cpu?.hardwareConcurrency);
    expect(obs('memory.deviceMemoryGB')).toBe(value.memory?.deviceMemoryGB);
    expect(obs('browser.settings.languages')).toEqual(value.browser.settings?.languages);
    expect(obs('locale')).toBe(value.locale);
    expect(obs('timezone')).toBe(value.timezone);
    expect(obs('input.touch')).toBe(0);
    expect(obs('display.screen')).toEqual({
      width: Math.ceil((d.width as number) / scale),
      height: Math.ceil((d.height as number) / scale),
    });
    expect(obs('display.availableArea')).toEqual({
      availWidth: d.avail?.width,
      availHeight: d.avail?.height,
      availLeft: d.avail?.left,
      availTop: d.avail?.top,
    });
    expect(obs('display.colorDepth')).toEqual({ colorDepth: d.colorDepth, pixelDepth: d.colorDepth });
    expect(obs('display.scaleFactor')).toBe(scale);
    expect(obs('display.orientation')).toEqual({ type: d.orientation, angle: 0 });
    expect(obs('display.gamut')).toBe(d.gamut);
    expect(obs('theme.colorScheme')).toBe(value.theme?.colorScheme);
    expect(obs('theme.reducedMotion')).toBe(value.theme?.reducedMotion);
    expect(obs('theme.contrast')).toBe(value.theme?.contrast);
    expect(obs('theme.forcedColors')).toBe(value.theme?.forcedColors);
    expect(obs('input.pointer')).toBe(value.input?.pointer);
    expect(obs('input.hover')).toBe(value.input?.hover);
    expect(await session.page.evaluate(() => navigator.platform)).toBe('Win32');
    // Every probed entry matched.
    expect(r.evidence.filter((e) => !e.match).map((e) => e.subject)).toEqual([]);
  });

  it('WebGL parameters, extensions and identity', () => {
    const r = session.report();
    const gpu = value.gpu as unknown as Record<string, Record<string, Record<string, unknown>>>;
    for (const ver of ['webgl', 'webgl2'] as const) {
      const data = gpu[ver]?.d3d11 as Record<string, unknown>;
      for (const [k, v] of Object.entries(data)) {
        if (NON_PARAMS.has(k)) continue;
        expect(r.entries[`gpu.${ver}.params.${k}`]?.observed, `${ver} ${k}`).toEqual(v);
      }
      expect(r.entries[`gpu.${ver}.extensions`]?.observed).toEqual(data.extensions);
      expect(r.entries[`gpu.${ver}.precision`]?.observed).toEqual(data.precision);
      expect(r.entries[`gpu.${ver}.contextAttributes`]?.observed).toEqual(data.contextAttributes);
    }
    const id = (gpu.identity as unknown as { webgl: { chromium: { d3d11: Record<string, string> } } }).webgl.chromium
      .d3d11;
    expect(r.entries['gpu.webgl.unmaskedVendor']?.observed).toBe(id.unmaskedVendor);
    expect(r.entries['gpu.webgl.unmaskedRenderer']?.observed).toBe(id.unmaskedRenderer);
  });
});

describe('lite against full mode', () => {
  it("passes full mode's own read-back probe against full mode's launch plan", async () => {
    const p = await targetProfile();
    // A host browser that differs from the profile makes full mode plan the generated UA (cdp override).
    const plan = planLaunch(p.resolved, {
      host: { os: 'windows', arch: 'x64', osVersion: '10.0.26100' } as never,
      hostBrowser: { name: 'chrome', version: '140.0.7339.0' },
    });
    const values = await session.page.evaluate<ProbeValues>(`() => ${PROBE_EXPRESSION}`);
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
    const r = session.report();
    expect(r.entries['display.availableArea']?.observed).toEqual(planned('display.availableArea')?.requested);
    expect(r.entries['memory.deviceMemoryGB']?.observed).toBe(planned('memory.deviceMemoryGB')?.requested);
    expect(r.entries['display.orientation']?.requested).toBe(planned('display.orientation')?.requested);
    for (const f of [
      'gpu.webgl.unmaskedVendor',
      'gpu.webgl.unmaskedRenderer',
      'gpu.webgl.params.MAX_TEXTURE_SIZE',
      'gpu.webgl2.params.MAX_SAMPLES',
    ]) {
      expect(r.entries[f]?.observed, f).toEqual(planned(f)?.requested);
      // Both engines report these values without a GPU that enforces them.
      expect(r.entries[f]?.status, f).toBe(planned(f)?.expected);
    }
  });

  it('matches a stock Edge 159 capture on the RTX 5070 Ti (research/gpu-dataset/pilot/captures)', () => {
    type Layer = {
      unmaskedVendor: string;
      unmaskedRenderer: string;
      vendor: string;
      renderer: string;
      version: string;
      shadingLanguageVersion: string;
      extensions: string[];
      params: Record<string, unknown>;
      precision: Record<string, unknown>;
      contextAttributes: Record<string, unknown>;
      renderbufferSampleCounts?: Record<string, unknown>;
    };
    const cap = readRepoJson<{
      metadata: { browser: { version: string; userAgent: string }; gpu: { pciDevice: string } };
      browserCapture: { layers: { A: { webgl1: Layer; webgl2: Layer } } };
    }>('research/gpu-dataset/pilot/captures/cap-2026-12-20-nvidia-2c05-edge159-d3d11-011859.json');
    expect(cap.metadata.gpu.pciDevice).toBe(value.gpu?.pci?.device);
    const r = session.report();
    for (const [ver, layer] of [
      ['webgl', cap.browserCapture.layers.A.webgl1],
      ['webgl2', cap.browserCapture.layers.A.webgl2],
    ] as const) {
      for (const [k, v] of Object.entries(layer.params)) {
        expect(r.entries[`gpu.${ver}.params.${k}`]?.observed, `${ver} ${k}`).toEqual(v);
      }
      expect(r.entries[`gpu.${ver}.extensions`]?.observed).toEqual(layer.extensions);
      expect(r.entries[`gpu.${ver}.precision`]?.observed).toEqual(layer.precision);
      expect(r.entries[`gpu.${ver}.contextAttributes`]?.observed).toEqual(layer.contextAttributes);
      expect(r.entries[`gpu.${ver}.version`]?.observed).toEqual({
        version: layer.version,
        shadingLanguageVersion: layer.shadingLanguageVersion,
      });
      if (layer.renderbufferSampleCounts) {
        expect(r.entries['gpu.webgl2.renderbufferSampleCounts']?.observed).toEqual(layer.renderbufferSampleCounts);
      }
    }
    const l1 = cap.browserCapture.layers.A.webgl1;
    expect(r.entries['gpu.webgl.unmaskedVendor']?.observed).toBe(l1.unmaskedVendor);
    expect(r.entries['gpu.webgl.unmaskedRenderer']?.observed).toBe(l1.unmaskedRenderer);
    expect(r.entries['gpu.webgl.vendor']?.observed).toBe(l1.vendor);
    expect(r.entries['gpu.webgl.renderer']?.observed).toBe(l1.renderer);
    // The capture ran headless; a headed Edge drops the Headless prefix and is otherwise identical.
    expect(session.platform.navigator.userAgent).toBe(
      cap.metadata.browser.userAgent.replace('HeadlessChrome/', 'Chrome/'),
    );
  });

  it('matches the Edge 159 UA-CH observation (research/gpu-dataset/pilot/ua-ch-dev-host-2026-12-25.json)', async () => {
    const obs = readRepoJson<{ observations: { browser: string; values?: Record<string, unknown> }[] }>(
      'research/gpu-dataset/pilot/ua-ch-dev-host-2026-12-25.json',
    ).observations.find((o) => o.browser === 'edge')?.values as Record<string, unknown>;
    const v = await session.page.evaluate(async () => {
      const d = (
        navigator as unknown as {
          userAgentData: {
            brands: unknown[];
            mobile: boolean;
            platform: string;
            getHighEntropyValues(h: string[]): Promise<Record<string, unknown>>;
          };
        }
      ).userAgentData;
      return {
        brands: d.brands,
        mobile: d.mobile,
        platform: d.platform,
        high: await d.getHighEntropyValues(['architecture', 'bitness', 'model', 'wow64', 'formFactors']),
      };
    });
    expect(v.brands).toEqual(obs.brands);
    expect(v.mobile).toBe(obs.mobile);
    expect(v.platform).toBe(obs.platform);
    for (const k of ['architecture', 'bitness', 'model', 'wow64', 'formFactors']) {
      if (k in v.high) expect(v.high[k], k).toEqual(obs[k]);
    }
  });
});

describe('session start time (L1 target: < 50 ms for component tests)', () => {
  it('measures createLiteSession with warm module caches', async () => {
    const p = await targetProfile();
    const times: number[] = [];
    for (let i = 0; i < 25; i++) {
      const t0 = performance.now();
      const s = await createLiteSession(p);
      times.push(performance.now() - t0);
      await s.close();
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)] as number;
    const p90 = times[Math.floor(times.length * 0.9)] as number;
    console.log(
      `lite session start (warm): median ${median.toFixed(1)} ms, p90 ${p90.toFixed(1)} ms, min ${(times[0] as number).toFixed(1)} ms`,
    );
    // Generous bound so CI noise does not fail the suite; the report quotes the measured numbers.
    expect(median).toBeLessThan(250);
  });
});
