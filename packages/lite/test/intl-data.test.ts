import type { ProfileLayer } from '@devicelab/schema';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: plain ESM script without type declarations
import { buildIntlData, outFile } from '../scripts/generate-intl-data.mjs';
import { bestAvailableLocale, createLiteSession, derivePlatform, intlDataFor } from '../src/index.js';
import { readRepoJson, resolveWith, targetProfile } from './fixtures.js';

interface Record1<T> {
  readonly records: readonly T[];
}
interface VectorRow {
  readonly request: readonly string[];
  readonly lookup: readonly string[];
  readonly bestFit: readonly string[];
}
const values = readRepoJson<Record1<{ values: Record<string, string[]> }>>(
  'research/intl/edge-159/supported-values.json',
).records[0]?.values as Record<string, string[]>;
const localesRecord = readRepoJson<
  Record1<{ locales: Record<string, string[]>; supportedLocalesOf: Record<string, VectorRow[]> }>
>('research/intl/edge-159/locales.json').records[0];
const vectors = localesRecord?.supportedLocalesOf as Record<string, VectorRow[]>;
const KEYS = ['calendar', 'collation', 'currency', 'numberingSystem', 'timeZone', 'unit'];

const chrome159 = {
  browser: { name: 'chrome', family: 'chromium', version: '159.0.8154.112' },
} as unknown as ProfileLayer;
const firefox162 = { browser: { name: 'firefox', family: 'gecko', version: '162.0.1' } } as unknown as ProfileLayer;

describe('bundled Intl data', () => {
  it('is what scripts/generate-intl-data.mjs builds from research/intl today', () => {
    expect(readRepoJson('packages/lite/data/intl.json')).toEqual(buildIntlData());
    expect(String(outFile).replaceAll('\\', '/')).toMatch(/packages\/lite\/data\/intl\.json$/);
  });

  it('applies to Edge 159 in full, to Chrome and Brave at 159 without Collator data, and to nothing else', () => {
    const edge = intlDataFor('edge', 159);
    expect(edge).toMatchObject({ release: 'edge-159', measured: true, hostAnswers: [] });
    expect(Object.keys(edge?.supportedValuesOf ?? {}).sort()).toEqual([...KEYS].sort());
    for (const name of ['chrome', 'brave', 'chromium']) {
      const d = intlDataFor(name, 159);
      expect(d?.measured, name).toBe(false);
      expect(d?.hostAnswers, name).toEqual(["Intl.supportedValuesOf('collation')", 'Intl.Collator.supportedLocalesOf']);
      expect(d?.locales.DateTimeFormat?.size, name).toBe(localesRecord?.locales.DateTimeFormat?.length);
    }
    expect(intlDataFor('chrome', 158)).toBeUndefined();
    expect(intlDataFor('firefox', undefined)).toBeUndefined();
  });

  it('bestAvailableLocale follows ECMA-402 BestAvailableLocale', () => {
    const available = new Set(['en', 'ca-ES', 'zh-Hant']);
    expect(bestAvailableLocale(available, 'en-ZZ-u-ca-buddhist')).toBe('en');
    expect(bestAvailableLocale(available, 'ca-ES-valencia')).toBe('ca-ES');
    expect(bestAvailableLocale(available, 'zh-Hant-x-private')).toBe('zh-Hant');
    expect(bestAvailableLocale(available, 'yue-Hant-HK')).toBeUndefined();
  });
});

describe('Intl answers from measured data (Edge 159 profile)', () => {
  it('Intl.supportedValuesOf gives what Edge 159 measured for every key, as realm arrays, and rejects unknown keys', async () => {
    const s = await createLiteSession(await targetProfile());
    const v = await s.page.evaluate((keys: string[]) => {
      const out: Record<string, unknown> = {};
      for (const k of keys) out[k] = Intl.supportedValuesOf(k as 'calendar');
      let error = '';
      try {
        Intl.supportedValuesOf('nonsense' as 'calendar');
      } catch (e) {
        error = (e as Error).constructor.name;
      }
      const arr = Intl.supportedValuesOf('unit');
      return {
        out,
        error,
        realmArray: Array.isArray(arr) && Object.getPrototypeOf(arr) === Array.prototype,
        fresh: Intl.supportedValuesOf('unit') !== arr,
        name: Intl.supportedValuesOf.name,
        length: Intl.supportedValuesOf.length,
      };
    }, KEYS);
    expect(v.out).toEqual(Object.fromEntries(KEYS.map((k) => [k, values[k]])));
    expect(v).toMatchObject({
      error: 'RangeError',
      realmArray: true,
      fresh: true,
      name: 'supportedValuesOf',
      length: 1,
    });
    // Node's ICU answers differently (newer currencies, the phonetic collation): the measured values win
    expect(Intl.supportedValuesOf('currency')).not.toEqual(values.currency);
    await s.close();
  });

  it('supportedLocalesOf answers every request Edge 159 answered the same way, for every constructor and matcher', async () => {
    const s = await createLiteSession(await targetProfile());
    const got = await s.page.evaluate((rows: Record<string, readonly { readonly request: readonly string[] }[]>) => {
      const out: Record<string, { lookup: string[]; bestFit: string[] }[]> = {};
      for (const [ctor, list] of Object.entries(rows)) {
        const C = (Intl as unknown as Record<string, { supportedLocalesOf(l: string[], o: object): string[] }>)[ctor];
        if (!C) continue;
        out[ctor] = list.map((r) => ({
          lookup: [...C.supportedLocalesOf([...r.request], { localeMatcher: 'lookup' })],
          bestFit: [...C.supportedLocalesOf([...r.request], { localeMatcher: 'best fit' })],
        }));
      }
      return out;
    }, vectors);
    for (const [ctor, rows] of Object.entries(vectors)) {
      expect(got[ctor], ctor).toEqual(rows.map((r) => ({ lookup: r.lookup, bestFit: r.bestFit })));
    }
    await s.close();
  });

  it("supportedLocalesOf drops a language Edge's ICU data lacks, which Node's has, and keeps the host's errors", async () => {
    const s = await createLiteSession(await targetProfile());
    const v = await s.page.evaluate(() => {
      const err = (f: () => unknown) => {
        try {
          f();
          return 'none';
        } catch (e) {
          return (e as Error).constructor.name;
        }
      };
      return {
        yue: Intl.DateTimeFormat.supportedLocalesOf(['yue-Hant-HK', 'de-AT']),
        single: Intl.NumberFormat.supportedLocalesOf('en-GB'),
        badTag: err(() => Intl.DateTimeFormat.supportedLocalesOf('en_US')),
        badMatcher: err(() => Intl.Collator.supportedLocalesOf('en', { localeMatcher: 'nope' } as object)),
        length: Intl.DateTimeFormat.supportedLocalesOf.length,
      };
    });
    expect(Intl.DateTimeFormat.supportedLocalesOf(['yue-Hant-HK'])).toEqual(['yue-Hant-HK']);
    expect(v).toEqual({ yue: ['de-AT'], single: ['en-GB'], badTag: 'RangeError', badMatcher: 'RangeError', length: 1 });
    await s.close();
  });

  it('reports the measured source and what still comes from Node', async () => {
    const s = await createLiteSession(await targetProfile());
    const e = s.report().entries.locale;
    expect(e?.note).toContain('measured in edge 159.0.4402.78 (research/intl/edge-159');
    expect(e?.note).toContain("resolvedOptions().locale use Node's ICU");
    await s.close();
  });
});

describe('other browsers', () => {
  it('Chrome 159: measured locales and values, but Collator and collation keep the host answer', async () => {
    const s = await createLiteSession(await resolveWith(chrome159));
    const v = await s.page.evaluate(() => ({
      collation: Intl.supportedValuesOf('collation'),
      currency: Intl.supportedValuesOf('currency'),
      dtf: Intl.DateTimeFormat.supportedLocalesOf(['yue', 'de']),
      collator: Intl.Collator.supportedLocalesOf(['yue', 'de']),
    }));
    expect(v.collation).toEqual(Intl.supportedValuesOf('collation'));
    expect(v.currency).toEqual(values.currency);
    expect(v.dtf).toEqual(['de']);
    expect(v.collator).toEqual(Intl.Collator.supportedLocalesOf(['yue', 'de']));
    expect(s.report().entries.locale?.note).toContain("Intl.Collator.supportedLocalesOf keep Node's answer");
    await s.close();
  });

  it("Firefox 162: no measured data, every answer is Node's, and the report says so", async () => {
    const r = await resolveWith(firefox162);
    expect(derivePlatform(r.resolved).intl.data).toBeUndefined();
    const s = await createLiteSession(r);
    const v = await s.page.evaluate(() => ({
      currency: Intl.supportedValuesOf('currency'),
      yue: Intl.DateTimeFormat.supportedLocalesOf(['yue']),
    }));
    expect(v).toEqual({
      currency: Intl.supportedValuesOf('currency'),
      yue: Intl.DateTimeFormat.supportedLocalesOf(['yue']),
    });
    expect(s.report().entries.locale?.note).toContain('Research has measured Intl data only for Chromium-family');
    await s.close();
  });
});
