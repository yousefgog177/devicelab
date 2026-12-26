import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';
import { PINNED } from '../src/data/index.js';
import { chromiumDeviceMemory } from '../src/plan/chromium.js';
import { planLaunch, renderPlanJson } from '../src/plan/index.js';
import type { FullProfile, GpuPart, GraphicsPlanner, LaunchPlan, PlanEntry } from '../src/types.js';
import { readResearch, rtx5070ti, win11EdgeProfile, windowsHostOther, windowsHostRtx5070ti } from './fixtures.js';

const switchesData = readResearch<{ records: { kind: string; switch?: string }[] }>('emulation/chromium-switches.json');
const switchNames = new Set(switchesData.records.filter((r) => r.kind === 'switch').map((r) => r.switch));
const cdpData = readResearch<{
  records: { domain: string; commands: { name: string; parameters?: { name: string }[] }[] }[];
}>('emulation/cdp-protocol.json');
const policyData = readResearch<{ index: { name: string }[] }>('emulation/chromium-policies.json');
const edgePolicyData = readResearch<{ records: { name: string; edgeOnly: boolean }[] }>('browsers/edge-policies.json');

const entry = (plan: LaunchPlan, field: string): PlanEntry => {
  const e = plan.entries.find((x) => x.field === field);
  if (!e) throw new Error(`no entry for ${field}`);
  return e;
};

/** Every mechanism in a plan must exist in the research data at the pinned version. */
function expectMechanismsInResearchData(plan: LaunchPlan) {
  for (const s of plan.switches) {
    if (s.kind === 'gpu-workaround') continue;
    expect(switchNames.has(s.name), `switch --${s.name}`).toBe(true);
  }
  for (const c of plan.cdp) {
    const [domain, name] = c.method.split('.');
    const cmd = cdpData.records.find((d) => d.domain === domain)?.commands.find((x) => x.name === name);
    expect(cmd, `CDP ${c.method}`).toBeDefined();
    const params = new Set((cmd?.parameters ?? []).map((p) => p.name));
    for (const k of Object.keys(c.params)) expect(params.has(k), `${c.method}.${k}`).toBe(true);
  }
  const policies = new Set([
    ...policyData.index.map((p) => p.name),
    ...(plan.browser.name === 'edge' ? edgePolicyData.records.filter((r) => r.edgeOnly).map((r) => r.name) : []),
  ]);
  for (const p of plan.policies) expect(policies.has(p.name), `policy ${p.name}`).toBe(true);
}

describe('planLaunch: Windows 11 Edge with the RTX 5070 Ti part', () => {
  const plan = planLaunch(win11EdgeProfile(), { host: windowsHostOther });

  it('pins the browser from research/pins.json and names its source', () => {
    expect(plan.browser).toMatchObject({
      name: 'edge',
      version: PINNED.browsers.edge.stable,
      chromiumMajor: 159,
      source: 'edge-update-api',
      mechanismDataMatchesVersion: true,
    });
    // GPU planner warnings (list conditions on inputs the profile does not give) are prefixed `gpu:`.
    expect(plan.warnings.filter((w) => !w.startsWith('gpu:'))).toEqual([]);
  });

  it('builds the command line', () => {
    expect(plan.args.slice(0, 5)).toEqual([
      '--user-data-dir=<session-root>/user-data',
      '--remote-debugging-pipe',
      '--enable-automation',
      '--no-first-run',
      '--no-default-browser-check',
    ]);
    expect(plan.args).toContain('--lang=en-GB');
    expect(plan.args).toContain('--force-color-profile=srgb');
    expect(plan.args).toContain('--autoplay-policy=document-user-activation-required');
    expect(plan.args).toContain('--host-resolver-rules=MAP app.test 127.0.0.1');
    expect(plan.args).toContain('--use-angle=d3d11');
  });

  it('uses only switches, CDP commands and policies present in the research data', () => {
    expectMechanismsInResearchData(plan);
    expect(plan.args.some((a) => a.startsWith('--gpu-testing-'))).toBe(false);
  });

  it('writes enterprise policies with Edge registry delivery', () => {
    expect(Object.fromEntries(plan.policies.map((p) => [p.name, p.value]))).toEqual({
      DefaultPopupsSetting: 2,
      BlockThirdPartyCookies: true,
      TrackingPrevention: 2,
      EncryptedClientHelloEnabled: true,
      DnsOverHttpsMode: 'off',
    });
    expect(plan.policyDelivery?.location).toBe('HKCU\\Software\\Policies\\Microsoft\\Edge');
    expect(plan.policyDelivery?.windowsRegistry).toContainEqual({
      key: 'HKCU\\Software\\Policies\\Microsoft\\Edge',
      name: 'TrackingPrevention',
      type: 'REG_DWORD',
      data: 2,
    });
    expect(entry(plan, 'browser.settings.trackingPrevention')).toMatchObject({
      via: 'policy:TrackingPrevention',
      expected: 'exact',
    });
  });

  it('writes Preferences', () => {
    expect(plan.preferences).toEqual({
      intl: { accept_languages: 'en-GB,en' },
      webkit: { webprefs: { default_font_size: 16 } },
      enable_do_not_track: false,
      partition: { default_zoom_level: { x: 0 } },
    });
    expect(plan.localState).toEqual({});
  });

  it('sends the CDP emulation commands for page targets', () => {
    const byMethod = (m: string) => plan.cdp.filter((c) => c.method === m);
    expect(byMethod('Emulation.setDeviceMetricsOverride')[0]).toMatchObject({
      target: 'page',
      params: {
        width: 2048,
        height: 1010,
        deviceScaleFactor: 1.25,
        mobile: false,
        screenWidth: 2048,
        screenHeight: 1152,
      },
      fields: ['display.viewport', 'display.screen', 'display.scaleFactor'],
    });
    expect(byMethod('Emulation.setTimezoneOverride')[0]?.params).toEqual({ timezoneId: 'Europe/London' });
    expect(byMethod('Emulation.setHardwareConcurrencyOverride')[0]?.params).toEqual({ hardwareConcurrency: 16 });
    expect(byMethod('Emulation.setEmulatedMedia')[0]?.params.features).toContainEqual({
      name: 'prefers-color-scheme',
      value: 'dark',
    });
    expect(byMethod('Browser.setPermission').map((c) => c.params)).toEqual([
      { permission: { name: 'geolocation' }, setting: 'granted' },
      { permission: { name: 'notifications' }, setting: 'denied' },
    ]);
    expect(plan.cdp.some((c) => c.method === 'Emulation.setAutomationOverride')).toBe(false);
  });

  it('takes GPU entries from @devicelab/graphics: identity tier on a different host GPU', () => {
    expect(plan.gpu.tier).toBe('identity');
    expect(plan.args).toContain('--use-angle=d3d11');
    expect(plan.args).toContain('--disable-gpu-driver-bug-workarounds');
    expect(plan.args).toContain('--exit_on_context_lost');
    expect(plan.args.some((a) => a.includes('disabled_extension_'))).toBe(false);
    const renderer = entry(plan, 'gpu.webgl.unmaskedRenderer');
    expect(renderer).toMatchObject({
      expected: 'reported',
      mechanism: 'script-override',
      requested: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    });
    expect(renderer.delegatedTo).toBeUndefined();
    expect(renderer.note).toMatch(/GPU values script/);
    expect(entry(plan, 'gpu.webgpu.limits').expected).toBe('reported');
    expect(entry(plan, 'gpu.render.pixels').expected).toBe('approximate');
    expect(entry(plan, 'gpu.ref')).toMatchObject({ expected: 'approximate', delegatedTo: '@devicelab/grid' });
    expect(plan.scriptOverlay.map((o) => o.field)).toContain('gpu.webgl.unmaskedVendor');
    // Without the host's part only the decision-level superset checks run.
    expect(plan.gpu.hostSuperset).toMatchObject({ ok: true, verified: false });
  });

  it('hardware tier on a host with the same GPU and driver: no workaround switches, every GPU surface exact', () => {
    const hw = planLaunch(win11EdgeProfile(), { host: windowsHostRtx5070ti });
    expect(hw.gpu.tier).toBe('hardware');
    expect(hw.args).toContain('--use-angle=d3d11');
    expect(hw.args).not.toContain('--disable-gpu-driver-bug-workarounds');
    const gpuEntries = hw.entries.filter((e) => e.field.startsWith('gpu.') && e.field !== 'gpu.powerPreference');
    expect(gpuEntries.every((e) => e.expected === 'exact')).toBe(true);
    expect(hw.scriptOverlay.some((o) => o.field.startsWith('gpu.'))).toBe(false);
  });

  it('the same GPU with another driver is the identity tier', () => {
    const gpu = windowsHostRtx5070ti.gpu;
    if (!gpu) throw new Error('fixture host has a GPU');
    const p = planLaunch(win11EdgeProfile(), {
      host: { ...windowsHostRtx5070ti, gpu: { ...gpu, driverVersion: '32.0.15.6094' } },
    });
    expect(p.gpu.tier).toBe('identity');
  });

  it('accepts a graphics planner from @devicelab/graphics through the interface', () => {
    const calls: unknown[] = [];
    const graphics: GraphicsPlanner = {
      planGpuMechanisms(input) {
        calls.push(input);
        const hostSuperset = { ok: true, verified: true, failures: [], unverified: [] };
        return {
          tier: 'native',
          switches: [{ name: 'enable-dawn-features', value: 'x', fields: ['gpu.decisions'] }],
          entries: [{ field: 'gpu.webgl', requested: 'gpu/x', mechanism: 'host', via: 'test', expected: 'exact' }],
          scriptOverlay: [],
          preferences: {},
          notes: ['from test'],
          warnings: [],
          args: ['--enable-dawn-features=x'],
          hostSuperset,
        };
      },
    };
    const p = planLaunch(win11EdgeProfile(), { host: windowsHostOther, graphics });
    expect(calls[0]).toMatchObject({
      hostGpu: windowsHostOther.gpu,
      browser: { family: 'chromium', name: 'edge', major: 159 },
      os: 'windows',
    });
    expect(p.gpu).toEqual({
      tier: 'native',
      notes: ['from test'],
      hostSuperset: { ok: true, verified: true, failures: [], unverified: [] },
    });
    expect(p.args).toContain('--enable-dawn-features=x');
  });

  it('dry-run JSON round-trips', () => {
    expect(JSON.parse(renderPlanJson(plan))).toEqual(JSON.parse(JSON.stringify(plan)));
  });
});

describe('unsupported fields are reported, never dropped', () => {
  const plan = planLaunch(win11EdgeProfile(), { host: windowsHostOther });

  it('TLS policies out of support at Chromium 159 come out unsupported with the reason (D-007)', () => {
    const min = entry(plan, 'network.tls.minVersion');
    expect(min).toMatchObject({
      expected: 'unsupported',
      mechanism: 'none',
      via: 'policy:SSLVersionMin',
      requested: '1.0',
    });
    expect(min.reason?.detail).toMatch(/SSLVersionMin is supported on Chromium 66–97 only, not 159/);
    expect(min.sources).toContain('research/decisions.md#d-007');
    const pq = entry(plan, 'network.tls.postQuantumKeyAgreement');
    expect(pq).toMatchObject({ expected: 'unsupported', via: 'policy:PostQuantumKeyAgreementEnabled' });
    expect(pq.reason?.detail).toMatch(/116–146/);
    expect(plan.policies.map((p) => p.name)).not.toContain('SSLVersionMin');
    // TLS 1.3 as the maximum is Chromium's own default: exact, with nothing written.
    expect(entry(plan, 'network.tls.maxVersion')).toMatchObject({ expected: 'exact', mechanism: 'browser-default' });
  });

  it('a maximum of TLS 1.1 is unsupported: //net refuses it and the switch takes tls1.2 or tls1.3 only', () => {
    const p = planLaunch(win11EdgeProfile({ network: { tls: { maxVersion: '1.1' } } }), { host: windowsHostOther });
    expect(entry(p, 'network.tls.maxVersion')).toMatchObject({ expected: 'unsupported', via: 'policy:SSLVersionMax' });
    expect(entry(p, 'network.tls.maxVersion').reason?.detail).toMatch(
      /SSLVersionMax is supported on Chromium 58–74 only.*--ssl-version-max accepts only tls1\.2 or tls1\.3/,
    );
    expect(p.switches.map((s) => s.name)).not.toContain('ssl-version-max');
  });

  it('the same policy applies at a version that still has it', () => {
    const p = planLaunch(win11EdgeProfile({ browser: { name: 'chrome', version: '90.0.4430.93' } }), {
      host: windowsHostOther,
    });
    expect(p.policies.find((x) => x.name === 'SSLVersionMin')).toMatchObject({ value: 'tls1' });
    expect(p.warnings.some((w) => w.includes('unverified'))).toBe(true);
  });

  it('reports other fields with no mechanism', () => {
    const p = planLaunch(
      win11EdgeProfile({
        browser: {
          name: 'chrome',
          version: 'stable',
          settings: { trackingPrevention: 'strict', shields: { level: 'aggressive' } },
        },
        theme: { invertedColors: true },
        network: { tls: { cipherSuites: { disable: ['TLS_RSA_WITH_AES_128_GCM_SHA256'] } } },
      }),
      { host: windowsHostOther },
    );
    for (const f of [
      'browser.settings.trackingPrevention',
      'browser.settings.shields',
      'theme.invertedColors',
      'network.tls.cipherSuites',
      'display.colorDepth',
    ]) {
      const e = entry(p, f);
      expect(e.expected, f).toBe('unsupported');
      expect(e.reason?.code, f).toBeTruthy();
    }
    expect(entry(p, 'browser.settings.trackingPrevention').reason?.detail).toMatch(/Edge-only/);
    expect(p.policies.map((x) => x.name)).not.toContain('TrackingPrevention');
  });

  it('gives every requested field an entry', () => {
    const requested = [
      'browser.name',
      'browser.version',
      'browser.userAgent',
      'browser.settings.thirdPartyCookies',
      'browser.settings.trackingPrevention',
      'browser.settings.languages',
      'browser.settings.zoom',
      'browser.settings.popups',
      'browser.settings.autoplay',
      'browser.settings.doNotTrack',
      'browser.settings.defaultFontSize',
      'os.name',
      'os.version',
      'os.build',
      'os.arch',
      'cpu.hardwareConcurrency',
      'gpu.ref',
      'gpu.backend',
      'gpu.powerPreference',
      'display.viewport',
      'display.screen',
      'display.scaleFactor',
      'display.availableArea',
      'display.colorDepth',
      'display.gamut',
      'memory.deviceMemoryGB',
      'locale',
      'timezone',
      'input.touch',
      'input.pointer',
      'input.hover',
      'theme.colorScheme',
      'theme.reducedMotion',
      'network.protocols.http2',
      'network.protocols.http3',
      'network.tls.minVersion',
      'network.tls.maxVersion',
      'network.tls.postQuantumKeyAgreement',
      'network.tls.encryptedClientHello',
      'network.dns.map',
      'network.dns.dnsOverHttps',
      'permissions.geolocation',
      'permissions.notifications',
      'devices.geolocation',
      'devices.battery',
    ];
    const fields = new Set(plan.entries.map((e) => e.field));
    for (const f of requested) expect(fields.has(f), f).toBe(true);
    expect(plan.summary.unsupported).toBe(plan.entries.filter((e) => e.expected === 'unsupported').length);
  });
});

describe('planLaunch: other browsers and options', () => {
  it('Chrome resolves to Chrome for Testing with its own policy location', () => {
    const p = planLaunch(
      win11EdgeProfile({ browser: { name: 'chrome', version: 'stable', settings: { popups: 'allow' } } }),
      {
        host: windowsHostOther,
      },
    );
    expect(p.browser).toMatchObject({ version: '159.0.8154.112', source: 'chrome-for-testing' });
    expect(p.policyDelivery?.location).toBe('HKCU\\Software\\Policies\\Google\\Chrome for Testing');
    expectMechanismsInResearchData(p);
  });

  it('Brave maps to its pinned Chromium major; Linux delivery is a policy file', () => {
    const p = planLaunch(
      win11EdgeProfile({
        browser: { name: 'brave', version: 'stable', settings: { popups: 'block' } },
        os: { name: 'linux', version: '24.04' },
      }),
      { host: { os: 'linux', arch: 'x64' } },
    );
    expect(p.browser).toMatchObject({ version: '1.101.67', chromiumMajor: 159 });
    expect(p.policyDelivery).toMatchObject({
      location: '/etc/brave/policies/managed/devicelab.json',
      linuxJson: { DefaultPopupsSetting: 2 },
    });
  });

  it('a profile user agent goes through Emulation.setUserAgentOverride with client hints', () => {
    const ua =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0';
    const clientHints = {
      platform: 'Windows',
      platformVersion: '19.0.0',
      architecture: 'x86',
      model: '',
      mobile: false,
      bitness: '64',
    };
    const p = planLaunch(
      win11EdgeProfile({ browser: { name: 'edge', version: 'stable', userAgent: { string: ua, clientHints } } }),
      {
        host: { os: 'linux', arch: 'x64' },
      },
    );
    expect(p.cdp.find((c) => c.method === 'Emulation.setUserAgentOverride')?.params).toEqual({
      userAgent: ua,
      platform: 'Win32',
      userAgentMetadata: clientHints,
    });
    expect(entry(p, 'os.name')).toMatchObject({ mechanism: 'grid', delegatedTo: '@devicelab/grid' });
  });

  it('without a profile UA on another OS, the generated UA and client hints go through the override', () => {
    const p = planLaunch(win11EdgeProfile(), { host: { os: 'linux', arch: 'x64' } });
    const cmd = p.cdp.find((c) => c.method === 'Emulation.setUserAgentOverride');
    expect(cmd?.params).toMatchObject({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0',
      platform: 'Win32',
      userAgentMetadata: {
        brands: [
          { brand: 'Microsoft Edge', version: '159' },
          { brand: 'Not/A)Brand', version: '8' },
          { brand: 'Chromium', version: '159' },
        ],
        platform: 'Windows',
        platformVersion: '',
        architecture: 'x86',
        bitness: '64',
        model: '',
        mobile: false,
        wow64: false,
        formFactors: ['Desktop'],
      },
    });
    expect((cmd?.params.userAgentMetadata as Record<string, unknown> | undefined)?.fullVersionList).toBeUndefined();
    const e = entry(p, 'browser.userAgent');
    expect(e).toMatchObject({ mechanism: 'cdp', expected: 'approximate', dataStatus: 'needs-probe' });
    expect(e.reason?.detail).toMatch(/highEntropy\.platformVersion \(needs-probe\)/);
    expect(e.reason?.detail).toMatch(/highEntropy\.fullVersionList \(needs-probe\)/);
    expect(e.reason?.detail).toMatch(/platformVersion sent as ""/);
    expect(e.sources).toContain('research/browsers/ua-ch.json#ua-ch-edge-stable');
    expect((e.requested as { string: string }).string).toBe(cmd?.params.userAgent);
    expect(entry(p, 'os.name')).toMatchObject({ mechanism: 'grid', delegatedTo: '@devicelab/grid' });
    expectMechanismsInResearchData(p);
  });

  it('a Chrome Ubuntu profile on a Windows host gets a fully sourced override (exact)', () => {
    const p = planLaunch(
      win11EdgeProfile({ browser: { name: 'chrome', version: 'stable' }, os: { name: 'linux', version: '24.04' } }),
      { host: windowsHostOther },
    );
    expect(p.cdp.find((c) => c.method === 'Emulation.setUserAgentOverride')?.params).toMatchObject({
      userAgent:
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
      platform: 'Linux x86_64',
      userAgentMetadata: { platform: 'Linux', platformVersion: '', fullVersion: '159.0.8154.112' },
    });
    expect(entry(p, 'browser.userAgent')).toMatchObject({ mechanism: 'cdp', expected: 'exact' });
  });

  it('profile browser and OS equal to the host: no override, the browser reports its own values', () => {
    const p = planLaunch(win11EdgeProfile(), { host: windowsHostOther });
    expect(p.cdp.some((c) => c.method === 'Emulation.setUserAgentOverride')).toBe(false);
    expect(entry(p, 'browser.userAgent')).toMatchObject({ mechanism: 'browser-default', expected: 'exact' });
  });

  it('only the Windows build differs: no override while the profile build has no platformVersion', () => {
    const p = planLaunch(win11EdgeProfile(), { host: windowsHostRtx5070ti });
    expect(p.cdp.some((c) => c.method === 'Emulation.setUserAgentOverride')).toBe(false);
    const e = entry(p, 'browser.userAgent');
    expect(e).toMatchObject({ mechanism: 'browser-default', expected: 'approximate', dataStatus: 'needs-probe' });
    expect(e.reason?.detail).toMatch(/10\.0\.26300/);
    // With the build's value recorded on the OS, the override carries it.
    const known = planLaunch(
      win11EdgeProfile({
        browser: { name: 'chrome', version: 'stable' },
        os: { name: 'windows', version: '11', build: '26100', arch: 'x64', uaPlatformVersion: '19.0.0' },
      }),
      { host: windowsHostRtx5070ti },
    );
    const md = known.cdp.find((c) => c.method === 'Emulation.setUserAgentOverride')?.params.userAgentMetadata;
    expect(md).toMatchObject({ platformVersion: '19.0.0' });
    expect(entry(known, 'browser.userAgent')).toMatchObject({ mechanism: 'cdp', expected: 'exact' });
  });

  it('another browser version running on the host: override with the profile version', () => {
    const p = planLaunch(win11EdgeProfile({ browser: { name: 'chrome', version: 'stable' } }), {
      host: windowsHostOther,
      hostBrowser: { name: 'chrome', version: '158.0.8127.109' },
    });
    const params = p.cdp.find((c) => c.method === 'Emulation.setUserAgentOverride')?.params;
    expect(params?.userAgent).toContain('Chrome/159.0.0.0');
    expect(entry(p, 'browser.userAgent').note).toMatch(/running browser chrome 158\.0\.8127\.109/);
  });

  it('same browser and major at another build: no override, approximate with version-mismatch', () => {
    const p = planLaunch(win11EdgeProfile(), {
      host: windowsHostOther,
      hostBrowser: { name: 'edge', version: `${PINNED.browsers.edge.stable.split('.').slice(0, 3).join('.')}.9999` },
    });
    // An override would also replace the host's real platformVersion with a placeholder.
    expect(p.cdp.some((c) => c.method === 'Emulation.setUserAgentOverride')).toBe(false);
    const e = entry(p, 'browser.userAgent');
    expect(e).toMatchObject({
      mechanism: 'browser-default',
      expected: 'approximate',
      reason: { code: 'version-mismatch' },
    });
    expect(e.reason?.detail).toMatch(/fullVersionList/);
    expect(e.reason?.detail).toContain('.9999');
  });

  it('headless keeps the HeadlessChrome token the browser reports in that mode', () => {
    const p = planLaunch(win11EdgeProfile(), { host: { os: 'linux', arch: 'x64' }, headless: true });
    expect(p.cdp.find((c) => c.method === 'Emulation.setUserAgentOverride')?.params.userAgent).toContain(
      'HeadlessChrome/159.0.0.0',
    );
    const same = planLaunch(win11EdgeProfile(), { host: windowsHostOther, headless: true });
    expect(entry(same, 'browser.userAgent').note).toMatch(/HeadlessChrome/);
  });

  it('clamps navigator.deviceMemory like Chromium 159 (D-009)', () => {
    expect(chromiumDeviceMemory(64, 'windows')).toBe(32);
    expect(chromiumDeviceMemory(1, 'windows')).toBe(2);
    expect(chromiumDeviceMemory(12, 'android')).toBe(8);
    const p = planLaunch(win11EdgeProfile({ memory: { deviceMemoryGB: 64 } }), { host: windowsHostOther });
    expect(entry(p, 'memory.deviceMemoryGB')).toMatchObject({ expected: 'approximate', applied: 32 });
  });

  it('websocket transport and headless switches', () => {
    const p = planLaunch(win11EdgeProfile(), {
      host: windowsHostOther,
      transport: 'websocket',
      headless: true,
      enableAutomationSwitch: false,
    });
    expect(p.args).toContain('--remote-debugging-port=0');
    expect(p.args).toContain('--headless');
    expect(p.args).not.toContain('--enable-automation');
  });

  it('Firefox resolves the channel alias and plans the Gecko mechanisms (details in firefox-plan.test.ts)', () => {
    const ff: FullProfile = {
      id: 'ubuntu-firefox',
      browser: { name: 'firefox', version: 'stable' },
      os: { name: 'linux', version: '24.04' },
    };
    const p = planLaunch(ff, { host: { os: 'linux', arch: 'x64' } });
    expect(p.browser).toMatchObject({ family: 'gecko', version: PINNED.browsers.firefox.stable });
    expect(p.firefox?.userJs).toEqual({});
    expect(p.args).toContain('--remote-debugging-port=0');
  });

  it('rejects an invalid profile', () => {
    expect(() => planLaunch({} as FullProfile)).toThrow(expect.objectContaining({ code: 'EB_PROFILE_INVALID' }));
  });

  it('a GPU part with an unknown backend for the OS is unsupported', () => {
    const p = planLaunch(win11EdgeProfile({ gpu: { backend: 'metal', part: rtx5070ti } }), { host: windowsHostOther });
    expect(entry(p, 'gpu.backend')).toMatchObject({ expected: 'unsupported' });
  });
});

describe('dry-run CLI', () => {
  it('launch <profile.json> --dry-run prints the plan', async () => {
    let out = '';
    const code = await runCli(
      ['launch', 'p.json', '--dry-run', '--host-os', 'windows', '--host-gpu', '0x10de:0x2c05:32.0.16.2147'],
      {
        stdout: (t) => {
          out += t;
        },
        stderr: () => undefined,
        readFile: async () => JSON.stringify(win11EdgeProfile()),
      },
    );
    expect(code).toBe(0);
    const plan = JSON.parse(out) as LaunchPlan;
    expect(plan.kind).toBe('devicelab-launch-plan');
    expect(plan.gpu.tier).toBe('hardware');
  });

  it('refuses to launch without --dry-run', async () => {
    let err = '';
    const code = await runCli(['launch', 'p.json'], {
      stdout: () => undefined,
      stderr: (t) => {
        err += t;
      },
    });
    expect(code).toBe(2);
    expect(err).toMatch(/dry-run/);
  });
});

describe('planLaunch: the devicelab Chromium build (ADR 0015)', () => {
  const rtx5080 = readResearch<GpuPart>('gpu-dataset/parts/gpu/nvidia-rtx-5080.json');
  const profile = (name: 'chromium' | 'chrome' | 'firefox' = 'chromium') =>
    win11EdgeProfile({
      browser: { name, version: '159.0.8154.112' },
      gpu: { ref: 'gpu/nvidia-rtx-5080', backend: 'd3d11', part: rtx5080 },
    });

  it('plans the GPU in the native tier with the --envbuild-gpu-profile switch', () => {
    const p = planLaunch(profile(), { host: { os: 'windows', arch: 'x64' }, build: 'devicelab-chromium' });
    expect(p.browser.build).toBe('devicelab-chromium');
    expect(p.gpu.tier).toBe('native');
    const sw = p.switches.find((s) => s.name === 'envbuild-gpu-profile');
    const payload = JSON.parse(Buffer.from(sw?.value ?? '', 'base64').toString());
    expect(payload.fields['identity.pci']).toEqual({ vendor: '0x10de', device: '0x2c02' });
    expect(entry(p, 'gpu.webgl.unmaskedRenderer')).toMatchObject({
      mechanism: 'switch',
      via: 'switch:--envbuild-gpu-profile',
      expected: 'exact',
    });
    expect(entry(p, 'gpu.webgl.unmaskedRenderer').requested).toContain('RTX 5080 (0x00002C02)');
    // The build's own switch is not a stock Chromium switch, and that is expected.
    expect(p.warnings.join('\n')).not.toMatch(/envbuild-gpu-profile is not in chromium-switches/);
    // No overlay for the identity strings: the build reports them itself.
    expect(p.scriptOverlay.some((o) => o.field.startsWith('gpu.webgl'))).toBe(false);
  });

  it('a stock build of the same profile stays in the identity tier', () => {
    const p = planLaunch(profile(), { host: { os: 'windows', arch: 'x64' } });
    expect(p.browser.build).toBeUndefined();
    expect(p.gpu.tier).toBe('identity');
    expect(p.switches.some((s) => s.name === 'envbuild-gpu-profile')).toBe(false);
    expect(entry(p, 'gpu.webgl.unmaskedRenderer').mechanism).toBe('script-override');
  });

  it('the build runs as Chromium: a Chrome profile gets a generated user agent, a Chromium one its own', () => {
    const chrome = planLaunch(profile('chrome'), { host: { os: 'windows', arch: 'x64' }, build: 'devicelab-chromium' });
    expect(chrome.cdp.some((c) => c.method === 'Emulation.setUserAgentOverride')).toBe(true);
    expect(entry(chrome, 'browser.userAgent').note).toMatch(/running browser chromium/);
    const chromium = planLaunch(profile(), { host: { os: 'windows', arch: 'x64' }, build: 'devicelab-chromium' });
    expect(chromium.cdp.some((c) => c.method === 'Emulation.setUserAgentOverride')).toBe(false);
  });

  it('rejects a Firefox profile', () => {
    expect(() => planLaunch(profile('firefox'), { build: 'devicelab-chromium' })).toThrow(/Chromium-family/);
  });
});

describe('planLaunch: gpu.powerPreference high-performance on a Chromium browser', () => {
  const sw = '--force-high-performance-gpu';
  it('keeps the browser default when the host GPU count is unknown (no force_high_performance_gpu workaround)', () => {
    const plan = planLaunch(win11EdgeProfile(), { host: windowsHostOther });
    expect(plan.args).not.toContain(sw);
    expect(plan.switches.some((s) => s.name === 'force-high-performance-gpu')).toBe(false);
    expect(entry(plan, 'gpu.powerPreference')).toMatchObject({
      requested: 'high-performance',
      mechanism: 'browser-default',
      expected: 'approximate',
      reason: { code: 'unknown-input' },
    });
  });

  it('keeps the browser default on a single-GPU host: the only adapter is the high-performance one', () => {
    const plan = planLaunch(win11EdgeProfile(), { host: { ...windowsHostOther, gpuCount: 1 } });
    expect(plan.args).not.toContain(sw);
    expect(entry(plan, 'gpu.powerPreference')).toMatchObject({ mechanism: 'browser-default', expected: 'exact' });
    expect(entry(plan, 'gpu.powerPreference').reason).toBeUndefined();
  });

  it('plans the switch only on a host with more than one GPU', () => {
    const plan = planLaunch(win11EdgeProfile(), { host: { ...windowsHostOther, gpuCount: 2 } });
    expect(plan.args).toContain(sw);
    expect(plan.switches.find((s) => s.name === 'force-high-performance-gpu')?.fields).toEqual(['gpu.powerPreference']);
    expect(entry(plan, 'gpu.powerPreference')).toMatchObject({ mechanism: 'switch', expected: 'exact' });
  });
});

describe('planLaunch: the identity tier installs the @devicelab/graphics GPU values script', () => {
  const plan = planLaunch(win11EdgeProfile(), { host: windowsHostOther });
  const cmd = (method: string) =>
    plan.cdp.filter((c) => c.method === method && c.fields.includes('gpu.webgl.unmaskedRenderer'));

  it('enables Page and adds the script for documents, and evaluates it in workers, before their scripts', () => {
    const [enable] = cmd('Page.enable');
    const [add] = cmd('Page.addScriptToEvaluateOnNewDocument');
    const [worker] = cmd('Runtime.evaluate');
    expect(enable).toMatchObject({ target: 'page', phase: 'launch', realms: ['page', 'iframe'] });
    expect(add).toMatchObject({ target: 'page', phase: 'launch', realms: ['page', 'iframe'] });
    expect(add?.params.runImmediately).toBe(true);
    expect(add?.params.source).toMatch(/sourceURL=devicelab-gpu-profile-values\.js/);
    expect(worker).toMatchObject({ target: 'page', phase: 'launch', realms: ['worker'] });
    expect(worker?.params.expression).toBe(add?.params.source);
    expect(plan.warnings.filter((w) => w.startsWith('CDP '))).toEqual([]);
  });

  it('delivers the overlay entries itself; values the script does not set stay delegated', () => {
    const fields = new Set(plan.gpu.overlay?.fields);
    expect(fields.has('gpu.webgl.unmaskedRenderer')).toBe(true);
    expect(fields.has('gpu.webgpu.limits')).toBe(true);
    for (const e of plan.entries.filter((x) => fields.has(x.field))) {
      expect(e.delegatedTo, e.field).toBeUndefined();
      expect(e.expected, e.field).not.toBe('exact');
    }
    // Video capability answers: the script answers them too (one entry per API), and reads them back.
    for (const api of ['decodingInfo', 'encodingInfo', 'videoDecoderConfig', 'videoEncoderConfig']) {
      const video = entry(plan, `gpu.video.${api}`);
      expect(video, api).toMatchObject({ mechanism: 'script-override', expected: 'reported' });
      expect(video.delegatedTo, api).toBeUndefined();
      expect(video.note, api).toMatch(/lowered, never raised/);
      expect(fields.has(`gpu.video.${api}`), api).toBe(true);
      expect(plan.gpu.overlay?.readback, api).toContain(`gpu.video.${api}`);
      expect(plan.gpu.overlay?.mediaKeys?.[api], api).toEqual(Object.keys(video.requested as object).sort());
    }
    expect(plan.gpu.overlay?.mediaKeys?.decodingInfo).toContain('h264-high@1080p30');
    expect(plan.entries.find((e) => e.field === 'gpu.video.capabilities')).toBeUndefined();
    // Not visible to pages: the host's.
    expect(entry(plan, 'gpu.video.systemInfoVideoDecoding')).toMatchObject({ mechanism: 'host' });
    const [add] = cmd('Page.addScriptToEvaluateOnNewDocument');
    expect(add?.fields).toContain('gpu.video.decodingInfo');
    expect(add?.params.source).toMatch(/MediaCapabilities/);
    // Non-GPU overlay values (navigator.deviceMemory, screen.avail*) are not part of the GPU script.
    expect(entry(plan, 'memory.deviceMemoryGB').delegatedTo).toBe('@devicelab/instrumentation');
    expect(plan.gpu.overlay?.readback).toContain('gpu.webgl.unmaskedRenderer');
  });

  it('on the devicelab Chromium build installs only the video answers, read back as on the identity tier', () => {
    const native = planLaunch(win11EdgeProfile(), { host: windowsHostOther, build: 'devicelab-chromium' });
    expect(native.gpu.tier).toBe('native');
    const apis = ['decodingInfo', 'encodingInfo', 'videoDecoderConfig', 'videoEncoderConfig'];
    const fields = apis.map((a) => `gpu.video.${a}`);
    expect(native.gpu.overlay?.fields).toEqual(fields);
    expect(native.gpu.overlay?.readback).toEqual(fields);
    expect(native.gpu.overlay?.sampleFormats).toEqual({});
    expect(Object.keys(native.gpu.overlay?.mediaKeys ?? {}).sort()).toEqual(apis);
    expect(
      native.scriptOverlay
        .map((o) => o.field)
        .filter((f) => f.startsWith('gpu.'))
        .sort(),
    ).toEqual(fields);
    const add = native.cdp.filter(
      (c) => c.method === 'Page.addScriptToEvaluateOnNewDocument' && c.fields.some((f) => f.startsWith('gpu.')),
    );
    expect(add).toHaveLength(1);
    expect(add[0]?.fields).toEqual(fields);
    expect(add[0]?.params.source).toMatch(/MediaCapabilities/);
    expect(native.cdp.find((c) => c.method === 'Runtime.evaluate' && c.realms?.includes('worker'))?.fields).toEqual(
      fields,
    );
    for (const api of apis) {
      const e = entry(native, `gpu.video.${api}`);
      expect(e, api).toMatchObject({ mechanism: 'script-override', expected: 'reported' });
      expect(e.delegatedTo, api).toBeUndefined();
      expect(e.note, api).toMatch(/lowered, never raised/);
      expect(e.note, api).toMatch(/WebGL and WebGPU values from the build itself/);
    }
    // The WebGL and WebGPU values stay the build's: no overlay value, the identity strings planned on the switch.
    expect(native.scriptOverlay.some((o) => /^gpu\.(webgl|webgpu)/.test(o.field))).toBe(false);
    expect(entry(native, 'gpu.webgl.unmaskedRenderer')).toMatchObject({
      mechanism: 'switch',
      via: 'switch:--envbuild-gpu-profile',
    });
    expect(native.entries.some((e) => e.field.startsWith('gpu.webgl.params.'))).toBe(false);
    // trees_in_viz from the profile's decisions, through the feature switch.
    expect(native.args).toContain('--disable-features=TreesInViz');
    expect(entry(native, 'gpu.decisions.featureStatus.trees_in_viz')).toMatchObject({
      requested: 'disabled_off',
      mechanism: 'switch',
      expected: 'exact',
    });
    expect(native.warnings.filter((w) => /disable-features|CDP /.test(w))).toEqual([]);
  });

  it('is not planned for Firefox', () => {
    const firefox = planLaunch(win11EdgeProfile({ browser: { name: 'firefox', version: 'stable' } }), {
      host: windowsHostOther,
    });
    expect(firefox.gpu.overlay).toBeUndefined();
    expect(firefox.cdp.some((c) => c.method === 'Page.addScriptToEvaluateOnNewDocument')).toBe(false);
  });
});
