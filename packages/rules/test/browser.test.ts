import { describe, expect, it } from 'vitest';
import { builtinRules, checkProfile } from '../src/index.js';
import type { RulesProfile } from '../src/types.js';
import { outcome, variant } from './fixtures.js';

const brave = (mutate: (b: Record<string, unknown>) => void = () => undefined) =>
  variant((d) => {
    const b: Record<string, unknown> = {
      name: 'brave',
      version: '1.101.67',
      engine: { chromium: '159' },
      settings: { zoom: 1, shields: { level: 'up', fingerprinting: 'standard' } },
    };
    mutate(b);
    (d as { browser: unknown }).browser = b;
  });

describe('browser and Shields rules', () => {
  it('are registered', () => {
    const ids = builtinRules.map((r) => r.id);
    for (const id of [
      'browser.brand-in-client-hints',
      'browser.brave-chromium-milestone',
      'settings.shields-brave-only',
      'settings.shields-level-known',
      'settings.shields-strict-hidden',
    ])
      expect(ids).toContain(id);
  });

  it('a Brave profile with the default Shields passes every one of them', () => {
    const p = brave();
    for (const id of [
      'settings.shields-brave-only',
      'settings.shields-level-known',
      'browser.brave-chromium-milestone',
    ])
      expect(outcome(id, p).status, id).toBe('passed');
    expect(outcome('settings.shields-strict-hidden', p).status).toBe('not-applicable');
  });

  it('settings.shields-brave-only fails Shields on Edge', () => {
    const p = variant((d) => {
      (d.browser as { settings: unknown }).settings = { shields: { level: 'up' } };
    });
    const o = outcome('settings.shields-brave-only', p);
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.message).toMatch(/only in Brave; edge/);
  });

  it('settings.shields-level-known fails levels Brave does not offer and suggests the default', () => {
    const o = outcome(
      'settings.shields-level-known',
      brave((b) => {
        b.settings = { shields: { level: 'aggressive', fingerprinting: 'maximum' } };
      }),
    );
    expect(o.status).toBe('failed');
    expect(o.violations.map((v) => v.fix)).toEqual([
      { 'browser.settings.shields.level': 'up' },
      { 'browser.settings.shields.fingerprinting': 'standard' },
    ]);
  });

  it('settings.shields-strict-hidden warns that strict behaves as standard in Brave 1.101', () => {
    const o = outcome(
      'settings.shields-strict-hidden',
      brave((b) => {
        b.settings = { shields: { fingerprinting: 'strict' } };
      }),
    );
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.message).toMatch(/kBraveShowStrictFingerprintingMode/);
  });

  it('browser.brave-chromium-milestone warns when the Chromium version is missing', () => {
    const o = outcome(
      'browser.brave-chromium-milestone',
      brave((b) => {
        delete b.engine;
      }),
    );
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.paths).toEqual(['browser.engine.chromium']);
  });

  it('browser.brand-in-client-hints needs "Brave" in a Brave brand list, and the product brand for Chrome and Edge', () => {
    const withBrands = (name: string, brands: string[]) =>
      brave((b) => {
        b.name = name;
        b.userAgent = { clientHints: { brands: brands.map((brand) => ({ brand, version: '159' })) } };
      });
    const RULE = 'browser.brand-in-client-hints';
    expect(outcome(RULE, withBrands('brave', ['Brave', 'Not/A)Brand', 'Chromium'])).status).toBe('passed');
    const o = outcome(RULE, withBrands('brave', ['Google Chrome', 'Not/A)Brand', 'Chromium']));
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.message).toMatch(/brave-checks\.txt/);
    expect(outcome(RULE, withBrands('edge', ['Microsoft Edge', 'Chromium'])).status).toBe('passed');
    expect(outcome(RULE, withBrands('chrome', ['Chromium'])).status).toBe('failed');
    expect(outcome(RULE, withBrands('chromium', ['Chromium'])).status).toBe('not-applicable');
  });
});

/**
 * A Firefox 162 profile as the resolver produces it from profiles/composed/ubuntu-24-04-firefox-1080p.json (rules cannot
 * depend on profiles): the firefox browser part (family gecko, no UA-CH), the Ubuntu 24.04 gecko theme, no GPU part.
 */
const firefox = (
  mutate: (p: { browser: Record<string, unknown>; theme?: Record<string, unknown> }) => void = () => {},
) => {
  const p = {
    id: 'ubuntu-24-04-firefox-1080p',
    browser: {
      name: 'firefox',
      version: '162.0.1',
      family: 'gecko',
      displayName: 'Firefox',
      settings: { zoom: 1, popups: 'block', doNotTrack: false, globalPrivacyControl: false },
    } as Record<string, unknown>,
    os: { name: 'linux', version: '24.04', distribution: 'ubuntu' },
    theme: { family: 'gecko', os: 'ubuntu-24.04', colorScheme: 'light' } as Record<string, unknown>,
    memory: { deviceMemoryGB: 8 },
  };
  mutate(p);
  return p as unknown as RulesProfile;
};
const FF_UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:162.0) Gecko/20100101 Firefox/162.0';

describe('Firefox profiles', () => {
  it('registers the engine-identity rules', () => {
    const ids = builtinRules.map((r) => r.id);
    for (const id of ['browser.family-matches-name', 'browser.no-client-hints', 'browser.ua-string-product'])
      expect(ids).toContain(id);
  });

  it('a coherent Firefox profile (gecko theme, no client hints) has no findings', () => {
    expect(checkProfile(firefox()).violations).toEqual([]);
    const withUa = firefox((p) => {
      p.browser.userAgent = { string: FF_UA };
    });
    expect(checkProfile(withUa).violations).toEqual([]);
    expect(outcome('browser.family-matches-name', firefox()).status).toBe('passed');
    expect(outcome('browser.no-client-hints', firefox()).status).toBe('not-applicable');
    expect(outcome('browser.ua-string-product', withUa).status).toBe('passed');
  });

  it('theme.match-family rejects a Chromium theme on Firefox', () => {
    const o = outcome(
      'theme.match-family',
      firefox((p) => {
        p.theme = { family: 'chromium', os: 'ubuntu-24.04' };
      }),
    );
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.message).toMatch(/chromium engine family, but firefox is gecko/);
  });

  it('browser.no-client-hints rejects UA-CH values on Firefox and Safari, and leaves Chromium browsers alone', () => {
    const RULE = 'browser.no-client-hints';
    const o = outcome(
      RULE,
      firefox((p) => {
        p.browser.userAgent = {
          string: FF_UA,
          clientHints: { brands: [{ brand: 'Firefox', version: '162' }], platform: 'Linux' },
        };
      }),
    );
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.paths).toEqual([
      'browser.userAgent.clientHints.brands',
      'browser.userAgent.clientHints.platform',
    ]);
    expect(o.violations[0]?.message).toMatch(/no navigator\.userAgentData/);
    const safari = firefox((p) => {
      p.browser = { name: 'safari', version: '27.3', userAgent: { clientHints: { mobile: false } } };
      delete p.theme;
    });
    expect(outcome(RULE, safari).status).toBe('failed');
    const edge = variant((d) => {
      (d.browser as { userAgent: unknown }).userAgent = { clientHints: { platform: 'Windows' } };
    });
    expect(outcome(RULE, edge).status).toBe('not-applicable');
    // An empty object gives no client hints.
    const empty = firefox((p) => {
      p.browser.userAgent = { clientHints: {} };
    });
    expect(outcome(RULE, empty).status).toBe('passed');
  });

  it("browser.family-matches-name rejects a part family that is not the browser's own", () => {
    const o = outcome(
      'browser.family-matches-name',
      firefox((p) => {
        p.browser.family = 'chromium';
      }),
    );
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.fix).toEqual({ 'browser.family': 'gecko' });
    const chromeAsGecko = variant((d) => {
      (d.browser as { family: unknown }).family = 'gecko';
    });
    expect(outcome('browser.family-matches-name', chromeAsGecko).status).toBe('failed');
  });

  it('browser.ua-string-product checks the Firefox/<major> token and keeps it out of Chromium UA strings', () => {
    const RULE = 'browser.ua-string-product';
    const ua = (s: string, version = '162.0.1') =>
      firefox((p) => {
        p.browser.version = version;
        p.browser.userAgent = { string: s };
      });
    const chromeUa =
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';
    expect(outcome(RULE, ua(chromeUa)).violations[0]?.message).toMatch(/has none/);
    expect(outcome(RULE, ua(`${FF_UA} Chrome/159.0.0.0`)).violations[0]?.message).toMatch(/Chrome\/ token/);
    const old = outcome(RULE, ua(FF_UA, '161'));
    expect(old.status).toBe('failed');
    expect(old.violations[0]?.paths).toEqual(['browser.userAgent.string', 'browser.version']);
    // A channel alias has no major to compare.
    expect(outcome(RULE, ua(FF_UA, 'stable')).status).toBe('passed');
    const edgeWithFirefoxUa = variant((d) => {
      (d.browser as { userAgent: unknown }).userAgent = { string: FF_UA };
    });
    expect(outcome(RULE, edgeWithFirefoxUa).status).toBe('failed');
    const edgeUa = variant((d) => {
      (d.browser as { userAgent: unknown }).userAgent = { string: `${chromeUa} Edg/159.0.0.0` };
    });
    expect(outcome(RULE, edgeUa).status).toBe('passed');
  });
});
