import { describe, expect, it } from 'vitest';
import { researchData, unicodeExtension } from '../src/index.js';
import { outcome, variant } from './fixtures.js';

describe('settings.tracking-prevention-browser', () => {
  const RULE = 'settings.tracking-prevention-browser';
  it("passes Edge's balanced level (the TrackingPrevention policy options)", () => {
    const p = variant((d) => {
      d.browser.settings = { trackingPrevention: 'balanced' };
    });
    expect(outcome(RULE, p).status).toBe('passed');
  });

  it('fails a Firefox level on Edge', () => {
    const p = variant((d) => {
      d.browser.settings = { trackingPrevention: 'standard' };
    });
    const o = outcome(RULE, p);
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.message).toMatch(/off, basic, balanced, strict/);
  });

  it('fails any level on Chrome, which has no setting (Edge-only policy), and offers to remove it', () => {
    const p = variant((d) => {
      d.browser = { name: 'chrome', version: '159.0.8154.112', settings: { trackingPrevention: 'balanced' } };
    });
    const o = outcome(RULE, p);
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.fix).toEqual({ 'browser.settings.trackingPrevention': null });
  });

  it('is not applicable without a tracking-prevention value', () => {
    expect(
      outcome(
        RULE,
        variant(() => {}),
      ).status,
    ).toBe('not-applicable');
  });
});

describe('settings.gpc-supported', () => {
  const RULE = 'settings.gpc-supported';
  it('passes GPC on Chrome 159 and Firefox 162 (BCD: Chrome 159-, Firefox 120-)', () => {
    for (const [name, version] of [
      ['chrome', '159.0.8154.112'],
      ['firefox', '162.0.1'],
    ] as const) {
      const p = variant((d) => {
        d.browser = { name, version, settings: { globalPrivacyControl: true } };
      });
      expect(outcome(RULE, p).status, name).toBe('passed');
    }
  });

  it('fails GPC on Chrome 158, before navigator.globalPrivacyControl, with a fix that turns it off', () => {
    const p = variant((d) => {
      d.browser = { name: 'chrome', version: '158.0.0.0', settings: { globalPrivacyControl: true } };
    });
    const o = outcome(RULE, p);
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.fix).toEqual({ 'browser.settings.globalPrivacyControl': false });
  });

  it('does not apply to GPC off, or where BCD has no answer (Android, version aliases)', () => {
    const off = variant((d) => {
      d.browser.settings = { globalPrivacyControl: false };
    });
    expect(outcome(RULE, off).status).toBe('not-applicable');
    const android = variant((d) => {
      d.browser = { name: 'chrome', version: '150', settings: { globalPrivacyControl: true } };
      d.os = { name: 'android', version: '16' };
    });
    expect(outcome(RULE, android).status).toBe('not-applicable');
  });
});

describe('settings.saver-supported, settings.tpc-supported, settings.autoplay-supported', () => {
  it('passes savers on in Chromium (preferences) and memory saver in Firefox (gecko pref)', () => {
    const chrome = variant((d) => {
      d.browser.settings = { energySaver: 'on', memorySaver: 'on' };
    });
    expect(outcome('settings.saver-supported', chrome).status).toBe('passed');
    const firefox = variant((d) => {
      d.browser = { name: 'firefox', version: '162.0.1', settings: { energySaver: 'off', memorySaver: 'on' } };
    });
    expect(outcome('settings.saver-supported', firefox).status).toBe('passed');
  });

  it('fails energy saver on in Firefox (no Firefox energy-saver pref in research) and memory saver on in Safari', () => {
    const firefox = variant((d) => {
      d.browser = { name: 'firefox', version: '162.0.1', settings: { energySaver: 'on' } };
    });
    const o = outcome('settings.saver-supported', firefox);
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.message).toMatch(/No Firefox energy-saver pref identified/);
    expect(o.violations[0]?.fix).toEqual({ 'browser.settings.energySaver': 'off' });
    const safari = variant((d) => {
      d.browser = { name: 'safari', version: '27.3', settings: { memorySaver: 'on-battery' } };
      d.os = { name: 'macos', version: '26' };
    });
    expect(outcome('settings.saver-supported', safari).violations[0]?.paths).toEqual(['browser.settings.memorySaver']);
  });

  it('checks third-party cookies and autoplay against the research mechanisms', () => {
    const p = variant((d) => {
      d.browser.settings = { thirdPartyCookies: 'block', autoplay: 'block-all' };
    });
    expect(outcome('settings.tpc-supported', p).status).toBe('passed');
    expect(outcome('settings.autoplay-supported', p).status).toBe('passed');
    // A research release that found no Chromium mechanism makes the same values fail.
    const fields = structuredClone(researchData.platform.emulation.fields) as Record<
      string,
      Record<string, { status: string; kind: string | null }>
    >;
    for (const f of ['browser.settings.thirdPartyCookies', 'browser.settings.autoplay']) {
      (fields[f] as Record<string, unknown>).chromium = { status: 'unsupported', kind: 'unsupported' };
    }
    const data = {
      ...researchData,
      platform: { ...researchData.platform, emulation: { ...researchData.platform.emulation, fields } },
    };
    expect(outcome('settings.tpc-supported', p, { data }).violations[0]?.fix).toEqual({
      'browser.settings.thirdPartyCookies': 'default',
    });
    expect(outcome('settings.autoplay-supported', p, { data }).status).toBe('failed');
  });

  it('never rejects the default values, which need no mechanism', () => {
    const p = variant((d) => {
      d.browser = {
        name: 'safari',
        version: '27.3',
        settings: { thirdPartyCookies: 'default', autoplay: 'default', energySaver: 'off', memorySaver: 'off' },
      };
      d.os = { name: 'macos', version: '26' };
    });
    for (const r of ['settings.tpc-supported', 'settings.autoplay-supported', 'settings.saver-supported']) {
      expect(outcome(r, p).status, r).toBe('passed');
    }
  });
});

describe('locale.languages-agree', () => {
  const RULE = 'locale.languages-agree';
  it('passes when the first language is the locale (case-insensitive)', () => {
    const p = variant((d) => {
      d.locale = 'en-US';
      d.browser.settings = { languages: ['en-us', 'de'] };
    });
    expect(outcome(RULE, p).status).toBe('passed');
  });

  it('warns when the locale is not languages[0], and moves the locale to the front', () => {
    const p = variant((d) => {
      d.locale = 'de-DE';
      d.browser.settings = { languages: ['en-US', 'de-DE', 'fr'] };
    });
    const o = outcome(RULE, p);
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.fix).toEqual({ 'browser.settings.languages': ['de-DE', 'en-US', 'fr'] });
  });
});

describe('locale.regional-consistent', () => {
  const RULE = 'locale.regional-consistent';
  it('reads the -u- extension keywords of a tag', () => {
    expect(unicodeExtension('en-US-u-hc-h23-fw-mon-x-priv')).toEqual({ hc: 'h23', fw: 'mon' });
    expect(unicodeExtension('en-US')).toEqual({});
  });

  it('passes regional values that agree with the tag', () => {
    const p = variant((d) => {
      d.locale = 'en-GB-u-hc-h23-ms-uksystem';
      d.regional = { hourCycle: 'h23', measurementSystem: 'uksystem', firstDayOfWeek: 'mon' };
    });
    expect(outcome(RULE, p).status).toBe('passed');
  });

  it('fails a regional value the tag contradicts, with the tag value as the fix', () => {
    const p = variant((d) => {
      d.locale = 'en-US-u-fw-sun';
      d.regional = { firstDayOfWeek: 'mon' };
    });
    const o = outcome(RULE, p);
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.fix).toEqual({ 'regional.firstDayOfWeek': 'sun' });
  });

  it('does not apply to a tag without a -u- extension', () => {
    const p = variant((d) => {
      d.locale = 'en-US';
      d.regional = { hourCycle: 'h12' };
    });
    expect(outcome(RULE, p).status).toBe('not-applicable');
  });
});

describe('input.pointer-hover-agree', () => {
  const RULE = 'input.pointer-hover-agree';
  it('passes a fine pointer that hovers and no pointer without hover', () => {
    expect(
      outcome(
        RULE,
        variant((d) => {
          d.input = { pointer: 'fine', hover: true };
        }),
      ).status,
    ).toBe('passed');
    expect(
      outcome(
        RULE,
        variant((d) => {
          d.input = { pointer: 'none', hover: false };
        }),
      ).status,
    ).toBe('passed');
  });

  it('fails hover without a pointing device and fixes hover', () => {
    const o = outcome(
      RULE,
      variant((d) => {
        d.input = { pointer: 'none', hover: true };
      }),
    );
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.fix).toEqual({ 'input.hover': false });
  });
});

describe('input.layout-known', () => {
  const RULE = 'input.layout-known';
  it('passes a layout research has a Windows key map for', () => {
    expect(
      outcome(
        RULE,
        variant((d) => {
          d.input = { keyboardLayout: 'ja-JP-jis' };
        }),
      ).status,
    ).toBe('passed');
  });

  it('fails a layout research has no key map for', () => {
    const o = outcome(
      RULE,
      variant((d) => {
        d.input = { keyboardLayout: 'xx-XX' };
      }),
    );
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.message).toMatch(/kbd-dll/);
    expect(o.severity).toBe('warning');
    expect(o.violations[0]?.fix).toBeUndefined();
  });

  it('suggests the one researched layout of a locale-derived id (ja-JP -> ja-JP-jis)', () => {
    const o = outcome(
      RULE,
      variant((d) => {
        d.input = { keyboardLayout: 'ja-JP' };
      }),
    );
    expect(o.violations[0]?.fix).toEqual({ 'input.keyboardLayout': 'ja-JP-jis' });
  });

  it('does not apply on an OS research has no layout source for', () => {
    const p = variant((d) => {
      d.input = { keyboardLayout: 'xx-XX' };
      d.os = { name: 'android', version: '16' };
    });
    expect(outcome(RULE, p).status).toBe('not-applicable');
  });
});
