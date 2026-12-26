import { describe, expect, it } from 'vitest';
import {
  bestAvailableLocale,
  canonicalLocale,
  encodingLabelKey,
  intlReleaseFor,
  type RulesProfile,
  researchData,
} from '../src/index.js';
import { outcome, readResearch, variant } from './fixtures.js';

interface HarvestFile {
  readonly records: readonly {
    readonly provenance: string;
    readonly browser: { readonly name: string; readonly version: string };
    readonly locales?: Readonly<Record<string, readonly string[]>>;
    readonly accepted?: readonly string[] | Readonly<Record<string, string>>;
  }[];
}

const edge = researchData.intl.releases.find((r) => r.key === 'edge-159');
const withBrowser = (name: 'edge' | 'chrome' | 'brave' | 'firefox', version: string, engine?: string) =>
  variant((d) => {
    d.browser = { name, version, ...(engine ? { engine: { chromium: engine } } : {}) };
  });

describe('bundled Intl data', () => {
  it('holds the measured Edge 159 release, read from research/intl/edge-159', () => {
    expect(edge).toBeDefined();
    const file = readResearch<HarvestFile>('research/intl/edge-159/locales.json');
    expect(file.records[0]?.provenance).toBe('measured');
    expect(edge?.version).toBe(file.records[0]?.browser.version);
    expect(edge?.locales).toEqual(file.records[0]?.locales?.DateTimeFormat);
    expect(edge?.locales).toContain('en-US');
    expect(edge?.timeZones).toContain('America/New_York');
  });

  it('holds the Encoding Standard table, every label once', () => {
    const labels = researchData.intl.encodingLabels.encodings.flatMap((e) => e.labels);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels).toContain('utf-8');
    expect(researchData.intl.encodingLabels.encodings.map((e) => e.name)).toContain('replacement');
  });

  it('agrees with what Edge 159 measured: TextDecoder rejects only the replacement labels', () => {
    const replacement = researchData.intl.encodingLabels.encodings.find((e) => e.name === 'replacement')?.labels;
    expect([...(edge?.textDecoderRejectsStandardLabels ?? [])].sort()).toEqual([...(replacement ?? [])].sort());
  });
});

describe('intlReleaseFor', () => {
  it('gives Edge 159 its own measured release', () => {
    const r = intlReleaseFor(withBrowser('edge', '159.0.4402.78'), researchData.intl, 'locales');
    expect(r?.release.key).toBe('edge-159');
    expect(r?.measured).toBe(true);
  });

  it('gives Chrome 159 and Brave on Chromium 159 the Edge data where the ICU data is identical', () => {
    for (const p of [withBrowser('chrome', '159.0.8154.112'), withBrowser('brave', '1.101.67', '159')]) {
      const r = intlReleaseFor(p, researchData.intl, 'locales');
      expect(r?.release.key, p.browser.name).toBe('edge-159');
      expect(r?.measured, p.browser.name).toBe(false);
    }
  });

  it('gives no release to Firefox, another milestone or an unresolved alias', () => {
    for (const p of [
      withBrowser('firefox', '162.0.1'),
      withBrowser('chrome', '158.0.8127.110'),
      withBrowser('edge', 'stable'),
    ]) {
      expect(intlReleaseFor(p, researchData.intl, 'locales'), `${p.browser.name} ${p.browser.version}`).toBeUndefined();
    }
  });
});

describe('bestAvailableLocale (ECMA-402 BestAvailableLocale)', () => {
  const available = new Set(['en', 'en-US', 'zh-Hant', 'ca-ES', 'sr-Latn']);
  it('returns the longest available prefix', () => {
    expect(bestAvailableLocale(available, 'en-US')).toBe('en-US');
    expect(bestAvailableLocale(available, 'en-ZZ')).toBe('en');
    expect(bestAvailableLocale(available, 'zh-Hant-TW')).toBe('zh-Hant');
    expect(bestAvailableLocale(available, 'ca-ES-valencia')).toBe('ca-ES');
  });

  it('ignores the Unicode extension and drops a singleton left at the end', () => {
    expect(bestAvailableLocale(available, 'en-US-u-ca-buddhist')).toBe('en-US');
    expect(bestAvailableLocale(available, 'sr-Latn-x-private')).toBe('sr-Latn');
  });

  it('returns undefined when the language has no data', () => {
    expect(bestAvailableLocale(available, 'xx-US')).toBeUndefined();
  });

  it('canonicalLocale canonicalises with Intl and rejects malformed tags', () => {
    expect(canonicalLocale('EN-gb')).toBe('en-GB');
    expect(canonicalLocale('iw')).toBe('he');
    expect(canonicalLocale('en_US')).toBeUndefined();
  });
});

describe('locale.supported-by-icu', () => {
  const RULE = 'locale.supported-by-icu';
  const withLocale = (locale: string, base: RulesProfile = variant(() => {})) => ({ ...base, locale });

  it('passes en-US, de-AT and zh-Hant-TW on Edge 159', () => {
    for (const locale of ['en-US', 'de-AT', 'zh-Hant-TW', 'sr-Latn-ME']) {
      expect(outcome(RULE, withLocale(locale)).status, locale).toBe('passed');
    }
  });

  it('passes a tag whose prefix has data (en-ZZ formats as en), an extension and a variant', () => {
    for (const locale of ['en-ZZ', 'ja-JP-u-ca-japanese', 'ca-ES-valencia', 'EN-gb']) {
      expect(outcome(RULE, withLocale(locale)).status, locale).toBe('passed');
    }
  });

  it('fails a language Chromium-family ICU data does not ship (yue), naming the root-locale fallback', () => {
    const o = outcome(RULE, withLocale('yue-Hant-HK'));
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.paths).toEqual(['locale']);
    expect(o.violations[0]?.message).toMatch(/edge 159\.0\.4402\.78 \(measured .*root locale/);
  });

  it('fails the same tag on Chrome 159, citing the identical ICU data', () => {
    const o = outcome(RULE, withLocale('tlh', withBrowser('chrome', '159.0.8154.112')));
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.message).toMatch(/chrome 159 \(ICU data identical to edge/);
  });

  it('is not applicable on Firefox (no measured data) or without a locale', () => {
    expect(outcome(RULE, withLocale('tlh', withBrowser('firefox', '162.0.1'))).status).toBe('not-applicable');
    expect(
      outcome(
        RULE,
        variant(() => {}),
      ).status,
    ).toBe('not-applicable');
  });
});

describe('locale.zone-in-tzdata', () => {
  const RULE = 'locale.zone-in-tzdata';
  const withZone = (timezone: string, base: RulesProfile = variant(() => {})) => ({ ...base, timezone });

  it('passes canonical zones, links and UTC', () => {
    for (const z of ['America/New_York', 'Europe/Kyiv', 'Europe/Kiev', 'Asia/Calcutta', 'UTC', 'Etc/GMT+5']) {
      expect(outcome(RULE, withZone(z)).status, z).toBe('passed');
    }
  });

  it('fails another spelling of a known zone, with a fix to the ICU spelling', () => {
    const o = outcome(RULE, withZone('america/new_york'));
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.fix).toEqual({ timezone: 'America/New_York' });
    expect(o.violations[0]?.message).toMatch(/setTimezoneOverride rejects/);
  });

  it('fails an identifier the tzdata does not have', () => {
    const o = outcome(RULE, withZone('Mars/Olympus_Mons'));
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.message).toMatch(/tzdata 2026f/);
    expect(o.violations[0]?.fix).toBeUndefined();
  });

  it('checks Brave on Chromium 159 and skips Firefox', () => {
    expect(outcome(RULE, withZone('Mars/Olympus_Mons', withBrowser('brave', '1.101.67', '159'))).status).toBe('failed');
    expect(outcome(RULE, withZone('Mars/Olympus_Mons', withBrowser('firefox', '162.0.1'))).status).toBe(
      'not-applicable',
    );
  });
});

describe('settings.encoding-label', () => {
  const RULE = 'settings.encoding-label';
  const withEncoding = (defaultEncoding: string, name: 'edge' | 'firefox' = 'edge') =>
    variant((d) => {
      d.browser = { name, version: name === 'edge' ? '159.0.4402.78' : '162.0.1', settings: { defaultEncoding } };
    });

  it('passes labels in any case and with surrounding ASCII whitespace, on any browser', () => {
    for (const label of ['windows-1252', 'UTF-8', ' latin1 ', 'shift_jis', 'gbk', 'x-user-defined']) {
      expect(outcome(RULE, withEncoding(label)).status, label).toBe('passed');
    }
    expect(outcome(RULE, withEncoding('Shift_JIS', 'firefox')).status).toBe('passed');
  });

  it('fails a name that is not a label', () => {
    for (const label of ['utf-7', 'utf-32', 'macroman', 'utf 8']) {
      const o = outcome(RULE, withEncoding(label));
      expect(o.status, label).toBe('failed');
      expect(o.violations[0]?.message).toMatch(/not an Encoding Standard label/);
    }
  });

  it('fails a replacement-encoding label with a fix that removes it', () => {
    const o = outcome(RULE, withEncoding('ISO-2022-KR'));
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.message).toMatch(/replacement encoding/);
    expect(o.violations[0]?.fix).toEqual({ 'browser.settings.defaultEncoding': null });
  });

  it('is not applicable without a default encoding', () => {
    expect(
      outcome(
        RULE,
        variant(() => {}),
      ).status,
    ).toBe('not-applicable');
  });

  it('encodingLabelKey trims ASCII whitespace and lower-cases ASCII only', () => {
    expect(encodingLabelKey('\t UTF-8\n')).toBe('utf-8');
    expect(encodingLabelKey('\u00a0utf-8')).toBe('\u00a0utf-8');
  });
});
