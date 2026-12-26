import { describe, expect, it } from 'vitest';
import { ChromeForTesting, cftEndpoints } from '../src/acquisition/cft.js';
import {
  type DetectFs,
  detectInstalledBrowsers,
  executableVersion,
  type InstalledBrowser,
  parseIni,
  releaseLineOf,
  selectInstalledBrowser,
  splitBraveVersion,
} from '../src/acquisition/detect.js';
import type { FetchLike } from '../src/acquisition/http.js';
import { makeFixedFileInfo, readPeFileVersion } from '../src/acquisition/pe-version.js';
import { cachePlatform, cftPlatform, hostPlatform } from '../src/acquisition/platform.js';
import {
  firefoxArchive,
  normaliseDigest,
  parseChecksums,
  resolveBrave,
  resolveEdge,
} from '../src/acquisition/vendors.js';
import { PINNED } from '../src/data/index.js';
import { DeviceLabError } from '../src/errors.js';

const enc = new TextEncoder();

/** In-memory filesystem keyed by lower-cased path. Directories are implied by file paths. */
function memFs(files: Record<string, string | Uint8Array>): DetectFs {
  const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase();
  const map = new Map(Object.entries(files).map(([k, v]) => [norm(k), typeof v === 'string' ? enc.encode(v) : v]));
  return {
    async exists(p) {
      const n = norm(p);
      return map.has(n) || [...map.keys()].some((k) => k.startsWith(`${n}/`));
    },
    async readFile(p) {
      const v = map.get(norm(p));
      if (!v) throw Object.assign(new Error(`ENOENT ${p}`), { code: 'ENOENT' });
      return v;
    },
    async readdir(p) {
      const n = `${norm(p)}/`;
      const names = new Set<string>();
      for (const k of map.keys()) if (k.startsWith(n)) names.add(k.slice(n.length).split('/')[0] as string);
      return [...names];
    },
  };
}

/** A fake PE: arbitrary bytes with a VS_FIXEDFILEINFO block in the middle. */
function fakeExe(version?: string): Uint8Array {
  const pad = new Uint8Array(4096).fill(0x90);
  if (!version) return pad;
  const info = makeFixedFileInfo(version);
  const out = new Uint8Array(pad.length * 2 + info.length);
  out.set(pad, 0);
  out.set(info, pad.length);
  out.set(pad, pad.length + info.length);
  return out;
}

const winEnv = {
  ProgramFiles: 'C:\\Program Files',
  'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
};

describe('PE version resource', () => {
  it('round-trips a version through VS_FIXEDFILEINFO', () => {
    expect(readPeFileVersion(fakeExe('159.0.4402.78'))).toBe('159.0.4402.78');
    expect(readPeFileVersion(fakeExe())).toBeUndefined();
  });

  it('ignores the signature bytes when they occur in code before the version resource', () => {
    // 0xFEEF04BD as an immediate operand, followed by junk that would decode as a bogus version.
    const decoy = Uint8Array.from([
      0xbd, 0x04, 0xef, 0xfe, 0x55, 0x8b, 0xec, 0x83, 0xec, 0x10, 0xff, 0x75, 0x08, 0xe8, 0, 0,
    ]);
    const real = fakeExe('158.0.8127.110');
    const bytes = new Uint8Array(decoy.length + real.length);
    bytes.set(decoy, 0);
    bytes.set(real, decoy.length);
    expect(readPeFileVersion(bytes)).toBe('158.0.8127.110');
  });
});

describe('local browser detection', () => {
  it('finds Edge, Brave, Chrome and Firefox on Windows without starting them', async () => {
    const fs = memFs({
      // Edge with a pending update directory: the executable's own version wins.
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe': fakeExe('159.0.4402.72'),
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\159.0.4402.72\\159.0.4402.72.manifest': 'x',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\159.0.4402.78\\159.0.4402.78.manifest': 'x',
      // Brave executable without a readable version block: falls back to the version directory.
      'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe': fakeExe(),
      'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\159.1.101.68\\chrome.dll': 'x',
      // Per-user Chrome Canary
      'C:\\Users\\u\\AppData\\Local\\Google\\Chrome SxS\\Application\\chrome.exe': fakeExe('161.0.8230.0'),
      'C:\\Program Files\\Mozilla Firefox\\firefox.exe': fakeExe('162.0.1.9300'),
      'C:\\Program Files\\Mozilla Firefox\\application.ini':
        '[App]\r\nVendor=Mozilla\r\nName=Firefox\r\nVersion=162.0.1\r\n',
    });
    const found = await detectInstalledBrowsers({ os: 'windows', env: winEnv, fs });
    const by = (name: string, channel = 'stable') => found.find((b) => b.name === name && b.channel === channel);
    expect(by('edge')).toMatchObject({
      version: '159.0.4402.72',
      chromiumMajor: 159,
      versionSource: 'pe-version-resource',
      scope: 'machine',
    });
    expect(by('brave')).toMatchObject({
      version: '1.101.68',
      engineVersion: '159.1.101.68',
      chromiumMajor: 159,
      versionSource: 'version-directory',
    });
    expect(by('chrome', 'canary')).toMatchObject({ version: '161.0.8230.0', scope: 'user' });
    expect(by('firefox')).toMatchObject({ version: '162.0.1', versionSource: 'application-ini' });
    expect(found).toHaveLength(4);
  });

  it('reads macOS bundles from Info.plist and application.ini', async () => {
    const plist = (v: string) =>
      `<?xml version="1.0"?><plist><dict><key>CFBundleName</key><string>x</string><key>CFBundleShortVersionString</key><string>${v}</string></dict></plist>`;
    const fs = memFs({
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome': 'bin',
      '/Applications/Google Chrome.app/Contents/Info.plist': plist('159.0.8154.112'),
      '/Applications/Firefox.app/Contents/MacOS/firefox': 'bin',
      '/Applications/Firefox.app/Contents/Resources/application.ini': '[App]\nVersion=162.0.1\n',
    });
    const found = await detectInstalledBrowsers({ os: 'macos', env: { HOME: '/Users/u' }, fs });
    expect(found.map((b) => [b.name, b.version, b.versionSource])).toEqual([
      ['chrome', '159.0.8154.112', 'info-plist'],
      ['firefox', '162.0.1', 'application-ini'],
    ]);
  });

  it('uses the injected --version probe on Linux, and reports unknown without it', async () => {
    const fs = memFs({ '/opt/microsoft/msedge/msedge': 'bin', '/opt/brave.com/brave/brave': 'bin' });
    const calls: string[] = [];
    const versionCommand = async (exe: string) => {
      calls.push(exe);
      return exe.includes('msedge') ? 'Microsoft Edge 159.0.4402.72 \n' : 'Brave Browser 159.1.101.67\n';
    };
    const found = await detectInstalledBrowsers({ os: 'linux', fs, versionCommand });
    expect(found.find((b) => b.name === 'edge')?.version).toBe('159.0.4402.72');
    expect(found.find((b) => b.name === 'brave')).toMatchObject({ version: '1.101.67', chromiumMajor: 159 });
    expect(calls).toHaveLength(2);
    const silent = await detectInstalledBrowsers({ os: 'linux', fs });
    expect(silent.every((b) => b.versionSource === 'unknown' && b.version === undefined)).toBe(true);
  });

  it('reads the version of an executable at any path (executablePath), without starting it', async () => {
    const fs = memFs({
      'C:\\src\\chromium\\out\\Release\\chrome.exe': fakeExe('159.0.8154.112'),
      'D:\\b\\chrome.exe': fakeExe(),
      'D:\\b\\159.0.8154.99\\chrome.dll': 'x',
      '/Applications/My Chromium.app/Contents/Info.plist':
        '<plist><dict><key>CFBundleShortVersionString</key><string>159.0.8154.7</string></dict></plist>',
      '/Applications/My Chromium.app/Contents/MacOS/Chromium': 'bin',
    });
    expect(await executableVersion('C:\\src\\chromium\\out\\Release\\chrome.exe', { os: 'windows', fs })).toEqual({
      version: '159.0.8154.112',
      source: 'pe-version-resource',
    });
    expect(await executableVersion('D:\\b\\chrome.exe', { os: 'windows', fs })).toEqual({
      version: '159.0.8154.99',
      source: 'version-directory',
    });
    expect(
      (await executableVersion('/Applications/My Chromium.app/Contents/MacOS/Chromium', { os: 'macos', fs }))?.version,
    ).toBe('159.0.8154.7');
    expect(await executableVersion('C:\\missing\\chrome.exe', { os: 'windows', fs })).toBeUndefined();
    expect(await executableVersion('/usr/bin/chromium', { os: 'linux', fs })).toBeUndefined();
    expect(
      await executableVersion('/usr/bin/chromium', {
        os: 'linux',
        fs,
        versionCommand: async () => 'Chromium 159.0.8154.1 ',
      }),
    ).toEqual({ version: '159.0.8154.1', source: 'version-command' });
  });

  it('parses helpers', () => {
    expect(parseIni('[App]\nVersion=1\n[Gecko]\nMinVersion=2').Gecko?.MinVersion).toBe('2');
    expect(splitBraveVersion('1.101.67')).toEqual({ braveVersion: '1.101.67' });
  });
});

describe('choosing a local install for a pinned version (ADR 0003, local install)', () => {
  const at = (
    name: InstalledBrowser['name'],
    version: string | undefined,
    channel: InstalledBrowser['channel'] = 'stable',
  ): InstalledBrowser => ({
    name,
    channel,
    executablePath: `/fake/${name}-${channel}-${version ?? 'unknown'}`,
    ...(version === undefined ? {} : { version }),
    versionSource: version === undefined ? 'unknown' : 'pe-version-resource',
  });

  it('names the release line per family', () => {
    expect(releaseLineOf('edge', '159.0.4402.72')).toBe('159');
    expect(releaseLineOf('chrome', '159.0.8154.112')).toBe('159');
    expect(releaseLineOf('brave', '1.101.67')).toBe('1.101');
    expect(releaseLineOf('brave', '159.1.101.68')).toBe('1.101');
    expect(releaseLineOf('firefox', '162.0.1')).toBeUndefined();
    expect(releaseLineOf('chrome', '159')).toBeUndefined();
  });

  it('prefers the exact version, matched by product or engine version', () => {
    const exact = { ...at('brave', '1.101.67'), engineVersion: '159.1.101.67' };
    expect(selectInstalledBrowser([at('brave', '1.101.68'), exact], { name: 'brave', version: '1.101.67' })).toEqual({
      browser: exact,
      match: 'exact',
    });
    const edge = at('edge', '159.0.4402.72');
    expect(selectInstalledBrowser([edge], { name: 'edge', version: '159.0.4402.72' })?.match).toBe('exact');
  });

  it('falls back to the same browser and release line: the wanted channel first, then the newest', () => {
    const installed = [
      at('edge', '159.0.4402.60'),
      at('edge', '159.0.4402.78'),
      at('edge', '159.0.4410.2', 'beta'),
      at('edge', '160.0.1.1'),
      at('chrome', '159.0.4402.72'),
    ];
    expect(selectInstalledBrowser(installed, { name: 'edge', version: '159.0.4402.72', channel: 'stable' })).toEqual({
      browser: installed[1],
      match: 'release-line',
    });
    expect(
      selectInstalledBrowser(installed, { name: 'edge', version: '159.0.4402.72', channel: 'beta' })?.browser,
    ).toBe(installed[2]);
    expect(selectInstalledBrowser([at('brave', '1.101.68')], { name: 'brave', version: '1.101.67' })).toMatchObject({
      match: 'release-line',
      browser: { version: '1.101.68' },
    });
  });

  it('never falls back across majors, Brave minors, unknown versions or for Firefox', () => {
    expect(selectInstalledBrowser([at('edge', '158.0.4300.1')], { name: 'edge', version: '159.0.4402.72' })).toBe(
      undefined,
    );
    expect(selectInstalledBrowser([at('brave', '1.102.3')], { name: 'brave', version: '1.101.67' })).toBeUndefined();
    expect(selectInstalledBrowser([at('edge', undefined)], { name: 'edge', version: '159.0.4402.72' })).toBeUndefined();
    expect(selectInstalledBrowser([at('firefox', '162.0.2')], { name: 'firefox', version: '162.0.1' })).toBeUndefined();
    expect(selectInstalledBrowser([], { name: 'chrome', version: '159.0.8154.112' })).toBeUndefined();
  });
});

describe('platforms', () => {
  it('maps hosts to cache and Chrome for Testing platforms', () => {
    expect(hostPlatform('win32', 'x64')).toEqual({ os: 'windows', arch: 'x64' });
    expect(cachePlatform({ os: 'windows', arch: 'x64' })).toBe('win64');
    expect(cftPlatform({ os: 'macos', arch: 'arm64' })).toBe('mac-arm64');
    expect(cftPlatform({ os: 'linux', arch: 'arm64' })).toBeUndefined();
  });
});

// --- Chrome for Testing ----------------------------------------------------------------------------------------

function cftFixture() {
  const dl = (v: string, artifact: string) =>
    ['linux64', 'mac-arm64', 'mac-x64', 'win32', 'win64'].map((platform) => ({
      platform,
      url: `https://storage.googleapis.com/chrome-for-testing-public/${v}/${platform}/${artifact}-${platform}.zip`,
    }));
  const versions = ['158.0.8127.109', '159.0.8154.98', '159.0.8154.112', '161.0.8219.4'].map((version, i) => ({
    version,
    revision: String(1_700_000 + i),
    downloads: { chrome: dl(version, 'chrome'), chromedriver: dl(version, 'chromedriver') },
  }));
  return {
    lastKnownGood: {
      timestamp: '2026-12-20T00:00:00Z',
      channels: {
        Stable: { channel: 'Stable', version: '159.0.8154.112', revision: '1700002' },
        Beta: { channel: 'Beta', version: '161.0.8219.4', revision: '1700003' },
      },
    },
    knownGood: { timestamp: '2026-12-20T00:00:00Z', versions },
  };
}

function fakeFetch(routes: Record<string, unknown>, log: string[] = []): FetchLike {
  return async (url) => {
    log.push(url);
    if (!(url in routes))
      return {
        ok: false,
        status: 404,
        json: async () => ({}),
        text: async () => '',
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    const body = routes[url];
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
      arrayBuffer: async () => new ArrayBuffer(0),
    };
  };
}

describe('Chrome for Testing resolver (network mocked)', () => {
  const f = cftFixture();
  const urls = cftEndpoints();
  const routes = { [urls.lastKnownGood]: f.lastKnownGood, [urls.knownGoodWithDownloads]: f.knownGood };

  it('uses the endpoint pinned in research/pins.json', () => {
    expect(urls.lastKnownGood).toBe(PINNED.browsers.chrome.endpoint);
    expect(urls.knownGoodWithDownloads).toBe(
      'https://googlechromelabs.github.io/chrome-for-testing/known-good-versions-with-downloads.json',
    );
  });

  it('resolves channels, majors, exact versions and the pin', async () => {
    const log: string[] = [];
    const cft = new ChromeForTesting({ fetch: fakeFetch(routes, log) });
    expect(await cft.resolve('stable', 'win64')).toMatchObject({
      version: '159.0.8154.112',
      resolvedFrom: 'channel',
      url: 'https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.112/win64/chrome-win64.zip',
    });
    expect((await cft.resolve('159', 'linux64')).version).toBe('159.0.8154.112');
    expect((await cft.resolve('158.0.8127.109', 'mac-arm64', 'chromedriver')).url).toContain(
      'chromedriver-mac-arm64.zip',
    );
    expect(await cft.resolve('pinned', 'win64')).toMatchObject({
      version: PINNED.browsers.chrome.stable,
      resolvedFrom: 'pin',
    });
    expect(log.filter((u) => u === urls.knownGoodWithDownloads)).toHaveLength(1); // cached per resolver
  });

  it('fails with typed errors', async () => {
    const cft = new ChromeForTesting({ fetch: fakeFetch(routes) });
    await expect(cft.resolve('150.0.1.2', 'win64')).rejects.toMatchObject({ code: 'EB_COMPONENT_MISSING' });
    await expect(cft.resolve('stable-1', 'win64')).rejects.toMatchObject({ code: 'EB_PROFILE_INVALID' });
    const offline = new ChromeForTesting({
      fetch: async () => {
        throw new Error('offline');
      },
    });
    await expect(offline.resolve('stable', 'win64')).rejects.toBeInstanceOf(DeviceLabError);
    await expect(offline.resolve('stable', 'win64')).rejects.toMatchObject({ code: 'EB_NETWORK' });
  });
});

describe('vendor resolvers (network mocked)', () => {
  it('resolves Edge MSI with the API digest', async () => {
    const hex = 'ab'.repeat(32);
    const products = [
      {
        Product: 'Stable',
        Releases: [
          {
            Platform: 'Windows',
            Architecture: 'x64',
            ProductVersion: '159.0.4402.72',
            Artifacts: [
              {
                ArtifactName: 'msi',
                Location: 'https://msedge.example/159.0.4402.72/MicrosoftEdgeEnterpriseX64.msi',
                Hash: Buffer.from(hex, 'hex').toString('base64'),
                HashAlgorithm: 'SHA256',
              },
            ],
          },
          { Platform: 'Windows', Architecture: 'x64', ProductVersion: '159.0.4402.55', Artifacts: [] },
          { Platform: 'Linux', Architecture: 'x64', ProductVersion: '159.0.4402.72', Artifacts: [] },
        ],
      },
    ];
    const fetch = fakeFetch({ [PINNED.browsers.edge.endpoint]: products });
    const r = await resolveEdge({ channel: 'stable' }, { os: 'windows', arch: 'x64' }, { fetch });
    expect(r).toMatchObject({
      version: '159.0.4402.72',
      format: 'msi',
      digestSource: 'vendor-api',
      digest: { algorithm: 'sha256', value: hex },
    });
    await expect(
      resolveEdge({ channel: 'stable', version: '158.0.1.1' }, { os: 'windows', arch: 'x64' }, { fetch }),
    ).rejects.toMatchObject({
      code: 'EB_COMPONENT_MISSING',
    });
    expect(normaliseDigest('ABCDEF')).toBe('abcdef');
  });

  it('builds Firefox archive URLs and parses SHA512SUMS', () => {
    const a = firefoxArchive('162.0.1', { os: 'linux', arch: 'x64' });
    expect(a.url).toBe(
      'https://archive.mozilla.org/pub/firefox/releases/162.0.1/linux-x86_64/en-US/firefox-162.0.1.tar.xz',
    );
    expect(firefoxArchive('162.0.1', { os: 'windows', arch: 'x64' }).url).toContain(
      'win64/en-US/Firefox%20Setup%20162.0.1.exe',
    );
    const sums = parseChecksums(
      `${'a'.repeat(128)}  linux-x86_64/en-US/firefox-162.0.1.tar.xz\n${'b'.repeat(128)}  win64/en-US/Firefox Setup 162.0.1.exe\n`,
    );
    expect(sums.get(a.path)).toBe('a'.repeat(128));
    expect(sums.get('win64/en-US/Firefox Setup 162.0.1.exe')).toBe('b'.repeat(128));
  });

  it('resolves Brave release assets with GitHub digests', async () => {
    const api = 'https://api.github.com/repos/brave/brave-browser/releases/tags/v1.101.67';
    const fetch = fakeFetch({
      [api]: {
        tag_name: 'v1.101.67',
        assets: [
          {
            name: 'brave-v1.101.67-win32-x64.zip',
            browser_download_url: 'https://gh.example/w.zip',
            digest: `sha256:${'c'.repeat(64)}`,
          },
          { name: 'brave-browser_1.101.67_amd64.deb', browser_download_url: 'https://gh.example/l.deb', digest: null },
        ],
      },
    });
    expect(await resolveBrave('1.101.67', { os: 'windows', arch: 'x64' }, { fetch })).toMatchObject({
      url: 'https://gh.example/w.zip',
      format: 'zip',
      digestSource: 'vendor-api',
    });
    expect(await resolveBrave('1.101.67', { os: 'linux', arch: 'x64' }, { fetch })).toMatchObject({
      digestSource: 'trust-on-first-download',
    });
  });
});
