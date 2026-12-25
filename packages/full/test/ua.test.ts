import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { UaBrand } from '../src/types.js';
import {
  BRAND_LIST_RECORDS,
  type GeneratedUserAgent,
  GREASED_VERSIONS,
  GREASEY_CHARS,
  generateBrandVersionList,
  generateUserAgent,
  greasedBrandVersion,
  PLATFORM_TOKEN,
  serializeBrandList,
  toUserAgentOverride,
  type UaGeneratorInput,
  type UaValue,
} from '../src/ua/index.js';
import { readResearch, repoRoot } from './fixtures.js';

// ---------------------------------------------------------------------------------------------------------------
// Research inputs
// ---------------------------------------------------------------------------------------------------------------

interface UaChRecord {
  id: string;
  kind: 'algorithm' | 'brand-list';
  product?: string;
  browserVersion?: string;
  chromiumMajor?: number;
  brands?: UaBrand[];
  fullVersionList?: UaBrand[] | null;
  secChUa?: string;
  secChUaFullVersionList?: string | null;
  status?: string;
  probe?: string;
  constants?: { greaseyChars: string[]; greasedVersions: string[] };
  edgeVendorDocSamples?: { major: number; sample: string }[];
  verification?: { tag: string }[];
}
const uaCh = readResearch<{ records: UaChRecord[] }>('browsers/ua-ch.json');
const algorithm = uaCh.records.find((r) => r.id === 'ua-ch-algorithm') as UaChRecord;
const brandRecords = uaCh.records.filter((r) => r.kind === 'brand-list');
const recordById = (id: string) => brandRecords.find((r) => r.id === id) as UaChRecord;

interface DiffRecord {
  id: string;
  values?: Record<string, Record<string, unknown>>;
}
const differences = readResearch<{ records: DiffRecord[] }>('browsers/differences.json');
const uaFormat = differences.records.find((r) => r.id === 'diff-ua-string-format') as DiffRecord;

const capture = (file: string) =>
  readResearch<{ metadata: { browser: { userAgent: string; version: string } } }>(`gpu-dataset/pilot/captures/${file}`)
    .metadata.browser;
const edgeCapture = capture('cap-2026-12-20-nvidia-2c05-edge159-d3d11-011859.json');
const braveCapture = capture('cap-2026-12-20-nvidia-2c05-brave159-d3d11-011929.json');
const chromeCapture = capture('cap-2026-12-20-nvidia-2c05-chrome158-d3d11-011921.json');
const realmReach = readResearch<{ results: { userAgent: string; browser: string }[] }>(
  'emulation/probes/realm-reach-edge-159-win11.json',
);

const WIN11 = { name: 'windows', version: '11', build: '26100' } as const;
const UBUNTU = { name: 'linux', version: '24.04' } as const;

const gen = (browser: UaGeneratorInput['browser'], os: UaGeneratorInput['os'], extra: Partial<UaGeneratorInput> = {}) =>
  generateUserAgent({ browser, os, arch: 'x64', ...extra });

const edge = gen({ name: 'edge', version: '159.0.4402.72' }, WIN11);
const chrome = gen({ name: 'chrome', version: '159.0.8154.112' }, WIN11);
const brave = gen({ name: 'brave', version: '1.101.67' }, WIN11);
const chromeLinux = gen({ name: 'chrome', version: '159.0.8154.112' }, UBUNTU);

const WIN_UA_159 =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

function values(g: GeneratedUserAgent): [string, UaValue<unknown>][] {
  return [
    ['userAgent', g.userAgent],
    ...Object.entries(g.lowEntropy).map(([k, v]): [string, UaValue<unknown>] => [`lowEntropy.${k}`, v]),
    ...Object.entries(g.highEntropy).map(([k, v]): [string, UaValue<unknown>] => [`highEntropy.${k}`, v]),
    ...Object.entries(g.headers).map(([k, v]): [string, UaValue<unknown>] => [`headers.${k}`, v]),
  ];
}

// ---------------------------------------------------------------------------------------------------------------

describe('ua data: transcription matches research', () => {
  it('brand-list records equal research/browsers/ua-ch.json', () => {
    expect(BRAND_LIST_RECORDS.map((r) => r.id).sort()).toEqual(brandRecords.map((r) => r.id).sort());
    for (const r of BRAND_LIST_RECORDS) {
      const src = recordById(r.id);
      expect(
        {
          product: r.product,
          browserVersion: r.browserVersion,
          chromiumMajor: r.chromiumMajor,
          brands: r.brands,
          fullVersionList: r.fullVersionList,
          status: r.status,
          probe: r.probe,
        },
        r.id,
      ).toEqual({
        product: src.product,
        browserVersion: src.browserVersion,
        chromiumMajor: src.chromiumMajor,
        brands: src.brands,
        fullVersionList: src.fullVersionList,
        status: src.status,
        probe: src.probe,
      });
    }
  });

  it('GREASE constants equal ua-ch-algorithm constants', () => {
    expect([...GREASEY_CHARS]).toEqual(algorithm.constants?.greaseyChars);
    expect([...GREASED_VERSIONS]).toEqual(algorithm.constants?.greasedVersions);
    expect(algorithm.verification?.map((v) => v.tag)).toEqual(['159.0.8154.112', '161.0.8219.4']);
  });

  it('UA tokens equal diff-ua-string-format', () => {
    expect(PLATFORM_TOKEN.windows).toBe(uaFormat.values?.chromium?.windowsPlatformToken);
    expect(PLATFORM_TOKEN.macos).toBe(uaFormat.values?.chromium?.macPlatformToken);
    expect(uaFormat.values?.chromium?.version).toMatch(/^<major>\.0\.0\.0/);
    expect(uaFormat.values?.edge?.suffix).toBe('Edg/<major>.0.0.0');
  });

  it('version gates equal bcd-ranges.json (Chrome)', () => {
    const bcd = readResearch<{ records: { id: string; ranges: { chrome: string[] } }[] }>('browsers/bcd-ranges.json');
    const since = (f: string) => bcd.records.find((r) => r.id === f)?.ranges.chrome[0];
    expect(since('http.headers.Sec-CH-UA-Form-Factors')).toBe('124-');
    expect(since('http.headers.Sec-CH-UA-Full-Version-List')).toBe('98-');
    expect(since('http.headers.Sec-CH-UA-WoW64')).toBe('100-');
    expect(since('http.headers.Sec-CH-UA-Bitness')).toBe('93-');
    expect(since('api.Navigator.userAgentData')).toBe('90-');
  });
});

describe('ua brand list: Chromium GREASE algorithm', () => {
  it('reproduces every research brand list and serialized header', () => {
    const brand: Record<string, string | null> = {
      chromium: null,
      chrome: 'Google Chrome',
      edge: 'Microsoft Edge',
      brave: 'Brave',
    };
    for (const r of brandRecords) {
      const major = r.chromiumMajor as number;
      const b = brand[r.product as string] ?? null;
      const list = generateBrandVersionList(major, b, String(major), 'major');
      expect(list, r.id).toEqual(r.brands);
      expect(serializeBrandList(list), r.id).toBe(r.secChUa);
      if (r.fullVersionList) {
        const fv = r.product === 'brave' ? `${major}.0.0.0` : (r.browserVersion as string);
        const full = generateBrandVersionList(major, b, fv, 'full');
        expect(full, r.id).toEqual(r.fullVersionList);
        expect(serializeBrandList(full), r.id).toBe(r.secChUaFullVersionList);
      }
    }
  });

  it('GREASE brand for milestone 159 is Not/A)Brand v8 (chars[159%11], chars[160%11], versions[159%3])', () => {
    expect(159 % 11).toBe(5);
    expect(GREASEY_CHARS[5]).toBe('/');
    expect(GREASEY_CHARS[160 % 11]).toBe(')');
    expect(GREASED_VERSIONS[159 % 3]).toBe('8');
    expect(greasedBrandVersion(159, 'major')).toEqual({ brand: 'Not/A)Brand', version: '8' });
    expect(greasedBrandVersion(159, 'full')).toEqual({ brand: 'Not/A)Brand', version: '8.0.0.0' });
    // 3 brands: permutation table index 159 % 3! = 3 → order [1, 2, 0]: GREASE→1, Chromium→2, product→0.
    expect(chrome.lowEntropy.brands.value?.map((b) => b.brand)).toEqual(['Google Chrome', 'Not/A)Brand', 'Chromium']);
  });

  it("reproduces Microsoft's Edge 120 sample (ua-ch-algorithm edgeVendorDocSamples)", () => {
    for (const s of algorithm.edgeVendorDocSamples ?? []) {
      expect(serializeBrandList(generateBrandVersionList(s.major, 'Microsoft Edge', String(s.major), 'major'))).toBe(
        s.sample,
      );
    }
  });

  it('matches the research collector port (tools/collectors/ua-ch/brand-list.mjs) for majors 0-400', async () => {
    const url = pathToFileURL(path.join(repoRoot, 'tools', 'collectors', 'ua-ch', 'brand-list.mjs')).href;
    const port = (await import(url)) as {
      generateBrandVersionList(seed: number, brand: string | null, v: string, t: 'major' | 'full'): UaBrand[];
    };
    for (let major = 0; major <= 400; major++) {
      for (const b of [null, 'Google Chrome', 'Microsoft Edge', 'Brave']) {
        expect(generateBrandVersionList(major, b, String(major), 'major')).toEqual(
          port.generateBrandVersionList(major, b, String(major), 'major'),
        );
        expect(generateBrandVersionList(major, b, `${major}.0.1.2`, 'full')).toEqual(
          port.generateBrandVersionList(major, b, `${major}.0.1.2`, 'full'),
        );
      }
    }
  });
});

describe('generateUserAgent: Windows 11 x64', () => {
  it('Edge 159: reduced UA with Edg token, modelled brands, missing full-version list', () => {
    expect(edge.userAgent).toMatchObject({ value: `${WIN_UA_159} Edg/159.0.0.0`, status: 'sourced' });
    expect(edge.lowEntropy.brands).toMatchObject({
      value: recordById('ua-ch-edge-stable').brands,
      status: 'modelled',
    });
    expect(edge.headers['Sec-CH-UA'].value).toBe(recordById('ua-ch-edge-stable').secChUa);
    expect(edge.headers['Sec-CH-UA'].value).toBe('"Microsoft Edge";v="159", "Not/A)Brand";v="8", "Chromium";v="159"');
    expect(edge.highEntropy.fullVersionList).toMatchObject({ status: 'needs-probe' });
    expect(edge.highEntropy.fullVersionList.value).toBeUndefined();
    expect(edge.highEntropy.fullVersionList.probe).toBe(recordById('ua-ch-edge-stable').probe);
    expect(edge.headers['Sec-CH-UA-Full-Version-List'].value).toBeUndefined();
    expect(edge.highEntropy.uaFullVersion).toMatchObject({ value: '159.0.4402.72', status: 'modelled' });
    expect(edge.missing.map((m) => m.path).sort()).toEqual([
      'highEntropy.fullVersionList',
      'highEntropy.platformVersion',
    ]);
    expect(edge.modelled.sort()).toEqual(['highEntropy.uaFullVersion', 'lowEntropy.brands']);
    expect(edge.complete).toBe(false);
  });

  it('Chrome 159: the recorded brand and full-version lists', () => {
    const rec = recordById('ua-ch-chrome-stable');
    expect(chrome.userAgent).toMatchObject({ value: WIN_UA_159, status: 'sourced', basis: 'research-record' });
    expect(chrome.lowEntropy.brands).toMatchObject({ value: rec.brands, status: 'sourced' });
    expect(chrome.highEntropy.fullVersionList).toMatchObject({ value: rec.fullVersionList, status: 'sourced' });
    expect(chrome.headers['Sec-CH-UA'].value).toBe(rec.secChUa);
    expect(chrome.headers['Sec-CH-UA-Full-Version-List'].value).toBe(rec.secChUaFullVersionList);
    expect(chrome.highEntropy.uaFullVersion).toMatchObject({ value: '159.0.8154.112', status: 'sourced' });
    expect(chrome.headers['Sec-CH-UA-Full-Version'].value).toBe('"159.0.8154.112"');
    expect(chrome.missing.map((m) => m.path)).toEqual(['highEntropy.platformVersion']);
    expect(chrome.modelled).toEqual([]);
  });

  it('Brave 1.101.67: Chromium UA without a Brave token, "Brave" brand, <major>.0.0.0 full versions', () => {
    const rec = recordById('ua-ch-brave-stable');
    expect(brave.chromiumMajor).toBe(159);
    expect(brave.userAgent).toMatchObject({ value: WIN_UA_159, status: 'sourced', basis: 'observation' });
    expect(brave.headers['Sec-CH-UA'].value).toBe(rec.secChUa);
    expect(brave.headers['Sec-CH-UA-Full-Version-List'].value).toBe(rec.secChUaFullVersionList);
    expect(brave.highEntropy.model).toMatchObject({ value: '', status: 'sourced' });
    expect(brave.highEntropy.uaFullVersion).toMatchObject({ status: 'needs-probe' });
    expect(brave.highEntropy.uaFullVersion.value).toBeUndefined();
    expect(brave.missing.map((m) => m.path).sort()).toEqual([
      'highEntropy.platformVersion',
      'highEntropy.uaFullVersion',
    ]);
  });

  it('common desktop values: platform, mobile, architecture, bitness, model, wow64, formFactors', () => {
    for (const g of [edge, chrome, brave]) {
      expect(g.lowEntropy.platform.value).toBe('Windows');
      expect(g.lowEntropy.mobile.value).toBe(false);
      expect(g.highEntropy.architecture.value).toBe('x86');
      expect(g.highEntropy.bitness.value).toBe('64');
      expect(g.highEntropy.model.value).toBe('');
      expect(g.highEntropy.wow64.value).toBe(false);
      expect(g.highEntropy.formFactors.value).toEqual(['Desktop']);
      expect(g.headers['Sec-CH-UA-Mobile']).toMatchObject({ value: '?0', sentByDefault: true });
      expect(g.headers['Sec-CH-UA-Platform']).toMatchObject({ value: '"Windows"', sentByDefault: true });
      expect(g.headers['Sec-CH-UA-Arch']).toMatchObject({ value: '"x86"', sentByDefault: false });
      expect(g.headers['Sec-CH-UA-Bitness'].value).toBe('"64"');
      expect(g.headers['Sec-CH-UA-Model'].value).toBe('""');
      expect(g.headers['Sec-CH-UA-WoW64'].value).toBe('?0');
      expect(g.headers['Sec-CH-UA-Form-Factors'].value).toBe('"Desktop"');
    }
  });

  it('a missing Windows platformVersion stays missing with needs-probe', () => {
    for (const g of [edge, chrome, brave]) {
      const pv = g.highEntropy.platformVersion;
      expect(pv.status).toBe('needs-probe');
      expect(pv.value).toBeUndefined();
      expect(pv.probe).toMatch(/getHighEntropyValues\(\['platformVersion'\]\).*build 26100/);
      expect(g.headers['Sec-CH-UA-Platform-Version']).toMatchObject({ status: 'needs-probe' });
      expect(g.headers['Sec-CH-UA-Platform-Version'].value).toBeUndefined();
      expect(g.missing).toContainEqual(
        expect.objectContaining({ path: 'highEntropy.platformVersion', status: 'needs-probe' }),
      );
    }
    // The override sends a stated placeholder (CDP requires the member) and lists it.
    const o = toUserAgentOverride(chrome);
    expect(o?.userAgentMetadata.platformVersion).toBe('');
    expect(o?.placeholders).toEqual([expect.objectContaining({ path: 'userAgentMetadata.platformVersion', sent: '' })]);
    // A recorded value (an OS part's uaPlatformVersion) is used as given.
    const known = gen(
      { name: 'chrome', version: '159.0.8154.112' },
      { ...WIN11, platformVersion: '19.0.0', platformVersionSource: 'test' },
    );
    expect(known.highEntropy.platformVersion).toMatchObject({ value: '19.0.0', status: 'sourced', basis: 'profile' });
    expect(known.complete).toBe(true);
  });
});

describe('generateUserAgent: Chrome on Ubuntu 24.04 x64', () => {
  it('Linux unified platform, empty platformVersion, every value sourced', () => {
    expect(chromeLinux.userAgent.value).toBe(
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
    );
    expect(chromeLinux.userAgent.basis).toBe('pinned-source');
    expect(chromeLinux.headers['Sec-CH-UA'].value).toBe(recordById('ua-ch-chrome-stable').secChUa);
    expect(chromeLinux.lowEntropy.platform.value).toBe('Linux');
    expect(chromeLinux.highEntropy.platformVersion).toMatchObject({ value: '', status: 'sourced' });
    expect(chromeLinux.headers['Sec-CH-UA-Platform'].value).toBe('"Linux"');
    expect(chromeLinux.headers['Sec-CH-UA-Platform-Version'].value).toBe('""');
    expect(chromeLinux.highEntropy.architecture.value).toBe('x86');
    expect(chromeLinux.highEntropy.bitness.value).toBe('64');
    expect(chromeLinux.missing).toEqual([]);
    expect(chromeLinux.complete).toBe(true);
    expect(toUserAgentOverride(chromeLinux)).toEqual({
      userAgent: chromeLinux.userAgent.value,
      userAgentMetadata: {
        platform: 'Linux',
        platformVersion: '',
        architecture: 'x86',
        model: '',
        mobile: false,
        brands: recordById('ua-ch-chrome-stable').brands,
        fullVersionList: recordById('ua-ch-chrome-stable').fullVersionList,
        fullVersion: '159.0.8154.112',
        bitness: '64',
        wow64: false,
        formFactors: ['Desktop'],
      },
      placeholders: [],
    });
  });

  it('arm64 Linux keeps the unified x86_64 token but reports arm', () => {
    const g = gen({ name: 'chrome', version: '159.0.8154.112' }, UBUNTU, { arch: 'arm64' });
    expect(g.userAgent.value).toContain('(X11; Linux x86_64)');
    expect(g.highEntropy.architecture.value).toBe('arm');
    expect(g.highEntropy.bitness.value).toBe('64');
  });
});

describe('generateUserAgent: dev-host observations (headless)', () => {
  it('headless output equals the observed headless UA; the headed UA differs only by the Headless prefix', () => {
    const cases = [
      { observed: edgeCapture.userAgent, browser: { name: 'edge', version: edgeCapture.version } },
      { observed: braveCapture.userAgent, browser: { name: 'brave', version: '1.101.67' } },
      { observed: chromeCapture.userAgent, browser: { name: 'chrome', version: chromeCapture.version } },
      ...realmReach.results.map((r) => ({
        observed: r.userAgent,
        browser: { name: 'edge', version: r.browser.replace('Edg/', '') },
      })),
    ] as const;
    for (const c of cases) {
      const browser = { ...c.browser } as UaGeneratorInput['browser'];
      const headless = gen(browser, WIN11, { headless: true });
      const headed = gen(browser, WIN11);
      expect(headless.userAgent.value, c.observed).toBe(c.observed);
      expect(headed.userAgent.value).toBe(c.observed.replace('HeadlessChrome/', 'Chrome/'));
      expect(headed.userAgent.value).not.toContain('Headless');
    }
    // Chrome 158 is outside the recorded reduction data (159): computed the same way, marked modelled.
    const chrome158 = gen({ name: 'chrome', version: chromeCapture.version }, WIN11);
    expect(chrome158.userAgent.status).toBe('modelled');
  });
});

describe('generateUserAgent: versions and inputs', () => {
  it('values a version does not expose are not-applicable', () => {
    const g120 = gen({ name: 'chrome', version: '120.0.6099.109' }, WIN11);
    expect(g120.highEntropy.formFactors.status).toBe('not-applicable');
    expect(g120.highEntropy.fullVersionList.status).toBe('modelled');
    const g95 = gen({ name: 'chrome', version: '95.0.4638.69' }, WIN11);
    expect(g95.highEntropy.fullVersionList.status).toBe('not-applicable');
    expect(g95.highEntropy.wow64.status).toBe('not-applicable');
  });

  it('a major-only version leaves the full versions open', () => {
    const g = gen({ name: 'chrome', version: '159' }, UBUNTU);
    expect(g.userAgent.value).toContain('Chrome/159.0.0.0');
    expect(g.highEntropy.uaFullVersion.status).toBe('needs-exact-version');
    expect(g.highEntropy.fullVersionList.status).toBe('needs-exact-version');
  });

  it('WOW64: a 32-bit build on 64-bit Windows reports wow64 and leaves bitness to a probe', () => {
    const g = gen({ name: 'chrome', version: '159.0.8154.112' }, WIN11, { browserArch: 'x86' });
    expect(g.highEntropy.wow64.value).toBe(true);
    expect(g.highEntropy.bitness.status).toBe('needs-probe');
  });

  it('rejects unresolved versions and unmapped Brave versions', () => {
    expect(() => gen({ name: 'chrome', version: 'stable' }, WIN11)).toThrow(/resolved version/);
    expect(() => gen({ name: 'brave', version: '1.102.1' }, WIN11)).toThrow(/chromiumMajor/);
    expect(gen({ name: 'brave', version: '1.102.1', chromiumMajor: 160 }, WIN11).chromiumMajor).toBe(160);
  });

  it('OSes without data come back not-covered', () => {
    const g = gen({ name: 'chrome', version: '159.0.8154.112' }, { name: 'android', version: '15' });
    expect(g.userAgent.status).toBe('not-covered');
    expect(toUserAgentOverride(g)).toBeUndefined();
  });
});

describe('generateUserAgent: citations', () => {
  it('every present value cites research, and every research citation resolves', () => {
    const jsonCache = new Map<string, unknown>();
    for (const g of [edge, chrome, brave, chromeLinux]) {
      for (const [p, v] of values(g)) {
        if (v.status === 'sourced' || v.status === 'modelled') {
          expect(v.sources.length, p).toBeGreaterThan(0);
          expect(
            v.sources.some((s) => s.startsWith('research/')),
            p,
          ).toBe(true);
        }
        for (const s of v.sources.filter((x) => x.startsWith('research/'))) {
          const [file = '', anchor] = s.split(/[# ]/, 2) as [string, string | undefined];
          expect(existsSync(path.join(repoRoot, file)), s).toBe(true);
          if (!file.endsWith('.json') || !anchor) continue;
          if (!jsonCache.has(file)) jsonCache.set(file, readResearch(file.replace(/^research\//, '')));
          const data = jsonCache.get(file) as { records?: unknown };
          if (anchor.startsWith('metadata.') || anchor === 'spec') continue;
          if (anchor.startsWith('records.')) {
            expect((data.records as Record<string, unknown>)[anchor.slice('records.'.length)], s).toBeDefined();
            continue;
          }
          const ids = ((data.records ?? []) as { id?: string; feature?: string }[]).map((r) => r.id ?? r.feature);
          expect(ids, s).toContain(anchor);
        }
      }
    }
  });
});
