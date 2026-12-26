/**
 * Firefox launch planning (plans/04 §6.1–§6.3) from research data: user.js, policies.json in the session folder,
 * WebDriver BiDi commands, GPU identity through @devicelab/graphics. Nothing is launched.
 */
import { firefoxIdentity } from '@devicelab/graphics';
import { REASON_CODES, ReportEntry } from '@devicelab/schema';
import { describe, expect, it } from 'vitest';
import { PINNED } from '../src/data/index.js';
import { DeviceLabError } from '../src/errors.js';
import { FIREFOX_INSTALL_CLONE_PLACEHOLDER, FIREFOX_PROFILE_DIR_PLACEHOLDER } from '../src/plan/firefox.js';
import { planLaunch } from '../src/plan/index.js';
import { entriesFromPlan } from '../src/report.js';
import { startSession } from '../src/session/lifecycle.js';
import type { FullProfile, HostInfo, LaunchPlan, PlanEntry } from '../src/types.js';
import { win11EdgeProfile, windowsHostOther } from './fixtures.js';

const FIREFOX_VERSION = PINNED.browsers.firefox.stable;

/** Firefox 162 on Windows 11 with the RTX 5070 Ti part (the shared fixture with the browser swapped). */
function win11FirefoxProfile(overrides: Partial<FullProfile> = {}): FullProfile {
  const base = win11EdgeProfile();
  return {
    ...base,
    id: 'win11-firefox-162-rtx5070ti-1440p',
    browser: { ...base.browser, name: 'firefox', version: FIREFOX_VERSION },
    network: { ...base.network, trust: { extraRoots: ['certs/netlab-root.pem'] } },
    ...overrides,
  };
}

/** Firefox 162 on Ubuntu 24.04, no GPU section. */
function linuxFirefoxProfile(): FullProfile {
  return {
    id: 'ubuntu-2404-firefox-162-1080p',
    browser: {
      name: 'firefox',
      version: FIREFOX_VERSION,
      settings: { languages: ['de-DE', 'de', 'en'], trackingPrevention: 'strict', thirdPartyCookies: 'allow' },
    },
    os: { name: 'linux', version: '24.04', arch: 'x64' },
    cpu: { hardwareConcurrency: 8 },
    display: { width: 1920, height: 1080, scaleFactor: 1, viewport: { width: 1920, height: 960 } },
    locale: 'de-DE',
    timezone: 'Europe/Berlin',
    theme: { colorScheme: 'light', reducedMotion: true },
    memory: { deviceMemoryGB: 8 },
  };
}

const linuxHost: HostInfo = { os: 'linux', osVersion: '24.04', arch: 'x64', logicalCpus: 4 };

const entry = (plan: LaunchPlan, field: string): PlanEntry => {
  const e = plan.entries.find((x) => x.field === field);
  if (!e) throw new Error(`no entry for ${field}`);
  return e;
};

function expectWellFormed(plan: LaunchPlan) {
  for (const e of plan.entries) {
    if (e.expected === 'approximate' || e.expected === 'unsupported') {
      expect(e.reason, e.field).toBeDefined();
      expect(REASON_CODES, e.field).toContain(e.reason?.code);
    }
    expect(e.field, 'mechanism and via').toBeTruthy();
  }
  const entries = entriesFromPlan(plan);
  for (const [field, e] of Object.entries(entries)) {
    const r = ReportEntry.safeParse(e);
    expect(r.success, `${field}: ${JSON.stringify(r.error?.issues)}`).toBe(true);
  }
  expect(Object.values(entries).filter((e) => e.status === 'exact')).toEqual([]);
}

describe('Firefox 162 on Windows 11 (identity tier host)', () => {
  const plan = planLaunch(win11FirefoxProfile(), { host: windowsHostOther });
  const ff = plan.firefox;
  if (!ff) throw new Error('no firefox section');

  it('plans stock Firefox from the Gecko data instead of throwing', () => {
    expect(plan.browser).toMatchObject({ name: 'firefox', family: 'gecko', version: FIREFOX_VERSION });
    expect(plan.browser.mechanismDataMatchesVersion).toBe(true);
    expect(plan.dataRevision.gecko).toBe(PINNED.firefoxRevision);
    expect(plan.args).toEqual([
      '-profile',
      FIREFOX_PROFILE_DIR_PLACEHOLDER,
      '-no-remote',
      '-new-instance',
      '--remote-debugging-port=0',
    ]);
    expect(plan.cdp).toEqual([]);
    expect(plan.preferences).toEqual({});
    expect(entry(plan, 'automation.protocol')).toMatchObject({ requested: 'webdriver-bidi', expected: 'exact' });
    expectWellFormed(plan);
  });

  it('writes the preferences of plans/04 §6.2 to user.js', () => {
    expect(ff.userJs).toMatchObject({
      'intl.accept_languages': 'en-GB,en',
      'dom.maxHardwareConcurrency': 16,
      'layout.css.devPixelsPerPx': '1.25',
      'layout.css.prefers-color-scheme.content-override': 0,
      'network.cookie.cookieBehavior': 1,
      'media.autoplay.default': 1,
      'security.tls.version.min': 1,
      'security.tls.version.max': 4,
      'network.http.http3.enable': false,
      'ui.prefersReducedMotion': 0,
    });
    expect(ff.userJsText).toContain('user_pref("intl.accept_languages", "en-GB,en");');
    expect(entry(plan, 'browser.settings.languages')).toMatchObject({
      mechanism: 'preference',
      via: 'preference:intl.accept_languages',
      expected: 'exact',
    });
    expect(plan.warnings.filter((w) => /^pref /.test(w))).toEqual([]);
  });

  it("leaves Firefox's automation indicators as Firefox sets them", () => {
    for (const k of Object.keys(ff.userJs)) expect(k).not.toMatch(/^(marionette\.|remote\.|dom\.webdriver)/);
    expect(plan.scriptOverlay.some((o) => /webdriver/i.test(o.field))).toBe(false);
  });

  it("GPU identity: graphics' Firefox prefs, sanitised by Firefox's SanitizeRenderer", () => {
    const raw = ff.userJs['webgl.override-unmasked-renderer'];
    const rawVendor = ff.userJs['webgl.override-unmasked-vendor'];
    expect(typeof raw).toBe('string');
    expect(raw).toMatch(/RTX 5070 Ti/);
    const id = firefoxIdentity({ rawRenderer: String(raw), rawVendor: String(rawVendor) });
    expect(entry(plan, 'gpu.webgl.unmaskedRenderer')).toMatchObject({
      mechanism: 'preference',
      via: 'preference:webgl.override-unmasked-renderer',
      requested: id.unmaskedRenderer,
    });
    expect(entry(plan, 'gpu.webgl.unmaskedVendor').requested).toBe(id.unmaskedVendor);
    expect(plan.args.join(' ')).not.toMatch(/use-angle|gpu/);
    expect(entry(plan, 'gpu.powerPreference')).toMatchObject({ expected: 'approximate' });
  });

  it('policies.json goes to the distribution folder of the session clone only', () => {
    expect(ff.policiesJson?.policies).toMatchObject({
      DisableAppUpdate: true,
      Certificates: { Install: ['certs/netlab-root.pem'] },
    });
    expect(ff.policiesPath).toBe(`${FIREFOX_INSTALL_CLONE_PLACEHOLDER}/distribution/policies.json`);
    expect(ff.policiesPath?.startsWith('<session-root>/')).toBe(true);
    expect(plan.policyDelivery).toMatchObject({ location: ff.policiesPath });
    expect(plan.policyDelivery?.windowsRegistry).toBeUndefined();
    expect(entry(plan, 'network.trust.extraRoots')).toMatchObject({ mechanism: 'policy', expected: 'exact' });
  });

  it('emulation through WebDriver BiDi where Firefox 162 supports it', () => {
    const methods = ff.bidi.map((c) => c.method);
    expect(methods).toEqual(
      expect.arrayContaining([
        'emulation.setTimezoneOverride',
        'emulation.setLocaleOverride',
        'emulation.setGeolocationOverride',
        'emulation.setScreenSettingsOverride',
        'browsingContext.setViewport',
      ]),
    );
    expect(ff.env.TZ).toBe('Europe/London');
    expect(entry(plan, 'timezone')).toMatchObject({ via: 'bidi:emulation.setTimezoneOverride', expected: 'exact' });
    // Partial in Firefox: approximate with the reason.
    expect(entry(plan, 'display.viewport')).toMatchObject({
      expected: 'approximate',
      reason: { code: 'mechanism-limited' },
    });
    const perm = ff.bidi.find((c) => c.method === 'permissions.setPermission');
    expect(perm).toMatchObject({ phase: 'runtime', support: 'partial' });
    for (const c of ff.bidi) expect(PINNED.firefoxBidiCommands[c.method]?.firefox).not.toBe('absent');
  });

  it('fields Firefox cannot take come out unsupported with the reason', () => {
    expect(entry(plan, 'memory.deviceMemoryGB')).toMatchObject({
      expected: 'unsupported',
      mechanism: 'none',
      reason: { code: 'no-mechanism' },
    });
    expect(entry(plan, 'browser.settings.zoom')).toMatchObject({ expected: 'unsupported' });
    expect(entry(plan, 'browser.settings.trackingPrevention')).toMatchObject({
      expected: 'unsupported',
      reason: { code: 'mechanism-limited' },
    });
    const report = entriesFromPlan(plan);
    expect(report['memory.deviceMemoryGB']).toMatchObject({ status: 'unsupported', mechanism: 'none' });
  });

  it('another Firefox version: data mismatch warning and data-version-mismatch in the report', () => {
    const p = planLaunch(win11FirefoxProfile({ browser: { name: 'firefox', version: '150.0' } }), {
      host: windowsHostOther,
    });
    expect(p.browser.mechanismDataMatchesVersion).toBe(false);
    expect(p.warnings.join('\n')).toMatch(/mechanism data is for Firefox/);
    const report = entriesFromPlan(p);
    expect(report.timezone?.reason?.code).toBe('data-version-mismatch');
  });

  it('a session refuses a Firefox plan (planning only in this version)', async () => {
    await expect(startSession(plan, { executablePath: 'firefox.exe' })).rejects.toThrow(DeviceLabError);
    await expect(startSession(plan, { executablePath: 'firefox.exe' })).rejects.toMatchObject({
      code: 'EB_ENGINE_UNAVAILABLE',
    });
  });
});

describe('Firefox 162 on Linux', () => {
  const plan = planLaunch(linuxFirefoxProfile(), { host: linuxHost, headless: true });
  const ff = plan.firefox;
  if (!ff) throw new Error('no firefox section');

  it('plans user.js, BiDi and the policy for a Linux host', () => {
    expect(plan.args).toContain('-headless');
    expect(ff.userJs).toMatchObject({
      'intl.accept_languages': 'de-DE,de,en',
      'browser.contentblocking.category': 'strict',
      'network.cookie.cookieBehavior': 0,
      'layout.css.prefers-color-scheme.content-override': 1,
      'ui.prefersReducedMotion': 1,
    });
    expect(ff.env.TZ).toBe('Europe/Berlin');
    expect(ff.policiesJson?.policies).toEqual({ DisableAppUpdate: true });
    expect(entry(plan, 'os.name')).toMatchObject({ mechanism: 'host', expected: 'exact' });
    expect(Object.keys(ff.userJs).some((k) => k.startsWith('webgl.'))).toBe(false);
    expectWellFormed(plan);
  });

  it('clamped values carry the host reason', () => {
    expect(entry(plan, 'cpu.hardwareConcurrency')).toMatchObject({
      expected: 'approximate',
      reason: { code: 'host-limited' },
    });
  });

  it('a Linux profile on a Windows host reports the host OS as unsupported', () => {
    const p = planLaunch(linuxFirefoxProfile(), { host: windowsHostOther });
    expect(entry(p, 'os.name')).toMatchObject({ expected: 'unsupported', reason: { code: 'host-limited' } });
  });
});

describe('Firefox: a geolocation route', () => {
  it('is delegated to the run-time replayer instead of sending an empty position', () => {
    const p = planLaunch(win11FirefoxProfile({ devices: { geolocation: { route: 'fixtures/walk.gpx' } } }), {
      host: windowsHostOther,
    });
    expect(p.firefox?.bidi.some((c) => c.method === 'emulation.setGeolocationOverride')).toBe(false);
    expect(p.entries.find((e) => e.field === 'devices.geolocation')).toMatchObject({
      mechanism: 'host',
      delegatedTo: '@devicelab/vdev',
    });
  });
});

describe('Firefox: permissions.prompts', () => {
  const withPermissions = (permissions: NonNullable<FullProfile['permissions']>) =>
    planLaunch({ ...linuxFirefoxProfile(), permissions }, { host: linuxHost });

  it('is how prompts are answered, not a permission named "prompts", and is planned once', () => {
    const p = withPermissions({ prompts: 'manual', geolocation: 'granted' });
    const prompts = p.entries.filter((e) => e.field === 'permissions.prompts');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ mechanism: 'browser-default', expected: 'exact' });
    const sent = p.firefox?.bidi.filter((c) => c.method === 'permissions.setPermission') ?? [];
    expect(sent.map((c) => c.params.descriptor)).toEqual([{ name: 'geolocation' }]);
    expectWellFormed(p);
  });

  it('accept, deny and dismiss go to the prompt handler', () => {
    const p = withPermissions({ prompts: 'accept' });
    expect(p.entries.filter((e) => e.field === 'permissions.prompts')).toEqual([
      expect.objectContaining({
        mechanism: 'host',
        delegatedTo: '@devicelab/instrumentation',
        via: 'instrumentation:prompt-handler',
      }),
    ]);
    expect(p.firefox?.bidi.some((c) => c.method === 'permissions.setPermission')).toBe(false);
  });
});
