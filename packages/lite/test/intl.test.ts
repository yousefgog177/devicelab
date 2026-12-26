import { describe, expect, it } from 'vitest';
import { createLiteSession } from '../src/index.js';
import { resolveWith, targetProfile } from './fixtures.js';

const instant = Date.UTC(2026, 6, 4, 16, 30, 0); // 2026-07-04T16:30:00Z

describe('Intl defaults', () => {
  it('defaults Intl and toLocale*String to the profile locale and time zone', async () => {
    const s = await createLiteSession(await targetProfile());
    const v = await s.page.evaluate((t: number) => {
      const o = Intl.DateTimeFormat().resolvedOptions();
      return {
        locale: o.locale,
        timeZone: o.timeZone,
        withNew: new Intl.DateTimeFormat().resolvedOptions().timeZone,
        number: Intl.NumberFormat().resolvedOptions().locale,
        plural: new Intl.PluralRules().resolvedOptions().locale,
        collator: new Intl.Collator().resolvedOptions().locale,
        toLocaleString: new Date(t).toLocaleString(),
        toLocaleTimeString: new Date(t).toLocaleTimeString(),
        explicitZone: new Date(t).toLocaleString('en-US', { timeZone: 'UTC' }),
        explicitLocale: (1234.5).toLocaleString('de-DE'),
        numberDefault: (1234.5).toLocaleString(),
        ctorIdentity: Intl.DateTimeFormat.prototype.constructor === Intl.DateTimeFormat,
        instance: new Intl.DateTimeFormat() instanceof Intl.DateTimeFormat,
        subclass: (() => {
          class Fmt extends Intl.NumberFormat {}
          const f = new Fmt();
          return f instanceof Fmt && f.resolvedOptions().locale;
        })(),
        supported: Intl.DateTimeFormat.supportedLocalesOf(['en-US']),
      };
    }, instant);
    const host = (opts: Intl.DateTimeFormatOptions = {}) =>
      new Date(instant).toLocaleString('en-US', { timeZone: 'America/New_York', ...opts });
    expect(v).toEqual({
      locale: 'en-US',
      timeZone: 'America/New_York',
      withNew: 'America/New_York',
      number: 'en-US',
      plural: new Intl.PluralRules('en-US').resolvedOptions().locale,
      collator: 'en-US',
      toLocaleString: host(),
      toLocaleTimeString: new Date(instant).toLocaleTimeString('en-US', { timeZone: 'America/New_York' }),
      explicitZone: new Date(instant).toLocaleString('en-US', { timeZone: 'UTC' }),
      explicitLocale: '1.234,5',
      numberDefault: '1,234.5',
      ctorIdentity: true,
      instance: true,
      subclass: 'en-US',
      supported: ['en-US'],
    });
    await s.close();
  });

  it('follows a different profile locale and time zone', async () => {
    const p = await resolveWith({
      locale: 'de-DE',
      timezone: 'Asia/Tokyo',
      browser: { settings: { languages: ['de-DE', 'en'] } },
    });
    const s = await createLiteSession(p);
    const v = await s.page.evaluate(
      (t: number) => ({
        number: (1234.5).toLocaleString(),
        date: new Date(t).toLocaleDateString(),
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        compare: ['ä', 'z', 'a'].sort((a, b) => a.localeCompare(b)),
        languages: [...navigator.languages],
      }),
      instant,
    );
    expect(v).toEqual({
      number: '1.234,5',
      date: new Date(instant).toLocaleDateString('de-DE', { timeZone: 'Asia/Tokyo' }),
      zone: 'Asia/Tokyo',
      compare: ['a', 'ä', 'z'],
      languages: ['de-DE', 'en'],
    });
    expect(s.platform.acceptLanguage).toBe('de-DE,de;q=0.9,en;q=0.8');
    await s.close();
  });

  it('computes Date local time in the profile time zone, whatever the host zone', async () => {
    const s = await createLiteSession(await targetProfile(), { hostTimeZone: 'Asia/Tokyo' });
    const offset = await s.page.evaluate((t: number) => new Date(t).getTimezoneOffset(), instant);
    expect(offset).toBe(240); // EDT, America/New_York in July
    const entry = s.report().entries.timezone;
    expect(entry).toMatchObject({ status: 'exact', verifiedBy: ['probe'], observed: 'America/New_York' });
    expect(entry?.note).toContain('Asia/Tokyo');
    await s.close();
  });
});
