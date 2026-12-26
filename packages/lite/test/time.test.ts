/**
 * Date local time in the profile time zone (America/New_York for the target profile), around the 2026 DST changes:
 * clocks go from 02:00 EST to 03:00 EDT on 2026-03-08 (07:00Z) and from 02:00 EDT back to 01:00 EST on 2026-11-01
 * (06:00Z).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLiteSession, type LiteSession, localToUtc, zoneOffset } from '../src/index.js';
import { resolveWith, targetProfile } from './fixtures.js';

const NY = 'America/New_York';
const SPRING = Date.UTC(2026, 2, 8, 7); // 03:00 EDT
const FALL = Date.UTC(2026, 10, 1, 6); // 01:00 EST (second time)

let session: LiteSession;
beforeAll(async () => {
  session = await createLiteSession(await targetProfile());
});
afterAll(async () => {
  await session.close();
});

describe('zone offsets from Intl', () => {
  it('follows the DST transitions', () => {
    expect(zoneOffset(NY, SPRING - 1)).toBe(-5 * 3_600_000);
    expect(zoneOffset(NY, SPRING)).toBe(-4 * 3_600_000);
    expect(zoneOffset(NY, FALL - 1)).toBe(-4 * 3_600_000);
    expect(zoneOffset(NY, FALL)).toBe(-5 * 3_600_000);
    expect(zoneOffset('Asia/Kolkata', 0)).toBe(5.5 * 3_600_000);
  });

  it('maps local times in the gap and the overlap as ECMA-262 does', () => {
    // 02:30 on 2026-03-08 does not exist: the offset before the transition (EST) applies -> 07:30Z (03:30 EDT).
    expect(localToUtc(NY, Date.UTC(2026, 2, 8, 2, 30))).toBe(Date.UTC(2026, 2, 8, 7, 30));
    // 01:30 on 2026-11-01 happens twice: the earlier instant (EDT) -> 05:30Z.
    expect(localToUtc(NY, Date.UTC(2026, 10, 1, 1, 30))).toBe(Date.UTC(2026, 10, 1, 5, 30));
    expect(localToUtc(NY, Date.UTC(2026, 0, 15, 12))).toBe(Date.UTC(2026, 0, 15, 17));
  });
});

describe('Date in the lite realm', () => {
  it('reads offsets and local fields in the profile zone across the spring transition', async () => {
    const v = await session.page.evaluate(
      ([spring]: number[]) => {
        const before = new Date((spring as number) - 1000);
        const after = new Date(spring as number);
        return {
          offsets: [before.getTimezoneOffset(), after.getTimezoneOffset()],
          hours: [before.getHours(), before.getMinutes(), before.getSeconds(), after.getHours(), after.getMinutes()],
          day: [after.getFullYear(), after.getMonth(), after.getDate(), after.getDay()],
          toString: [before.toString(), after.toString()],
          dateString: after.toDateString(),
          timeString: after.toTimeString(),
          gap: new Date(2026, 2, 8, 2, 30).toISOString(),
          gapHours: new Date(2026, 2, 8, 2, 30).getHours(),
        };
      },
      [SPRING],
    );
    expect(v.offsets).toEqual([300, 240]);
    expect(v.hours).toEqual([1, 59, 59, 3, 0]);
    expect(v.day).toEqual([2026, 2, 8, 0]);
    expect(v.toString).toEqual([
      'Sun Mar 08 2026 01:59:59 GMT-0500 (Eastern Standard Time)',
      'Sun Mar 08 2026 03:00:00 GMT-0400 (Eastern Daylight Time)',
    ]);
    expect(v.dateString).toBe('Sun Mar 08 2026');
    expect(v.timeString).toBe('03:00:00 GMT-0400 (Eastern Daylight Time)');
    expect(v.gap).toBe('2026-03-08T07:30:00.000Z');
    expect(v.gapHours).toBe(3);
  });

  it('constructs, parses and sets local times around the fall transition', async () => {
    const v = await session.page.evaluate(() => {
      const overlap = new Date(2026, 10, 1, 1, 30);
      const d = new Date(2026, 9, 31, 12, 0);
      d.setDate(d.getDate() + 1); // the day of the change, at noon local time
      const h = new Date(2026, 10, 1, 0, 0);
      h.setHours(3);
      return {
        overlap: overlap.toISOString(),
        overlapOffset: overlap.getTimezoneOffset(),
        noon: d.toISOString(),
        setHours: h.toISOString(),
        parsedLocal: Date.parse('2026-07-01T12:00:00'),
        parsedDateOnly: Date.parse('2026-07-01'),
        parsedOffset: Date.parse('2026-07-01T12:00:00+02:00'),
        parsedLegacy: Date.parse('Jul 1, 2026 12:00:00'),
        parsedLegacyZone: Date.parse('Jul 1, 2026 12:00:00 GMT'),
        fromString: new Date('2026-01-15T08:00').getTime(),
        utc: Date.UTC(2026, 0, 1),
        invalid: [String(new Date(Number.NaN)), new Date(Number.NaN).getHours()],
        year: [new Date(99, 0, 1).getFullYear(), (new Date(2026, 0, 1) as Date & { getYear(): number }).getYear()],
      };
    });
    expect(v.overlap).toBe('2026-11-01T05:30:00.000Z');
    expect(v.overlapOffset).toBe(240);
    expect(v.noon).toBe('2026-11-01T17:00:00.000Z');
    expect(v.setHours).toBe('2026-11-01T08:00:00.000Z');
    expect(v.parsedLocal).toBe(Date.UTC(2026, 6, 1, 16));
    expect(v.parsedDateOnly).toBe(Date.UTC(2026, 6, 1));
    expect(v.parsedOffset).toBe(Date.UTC(2026, 6, 1, 10));
    expect(v.parsedLegacy).toBe(Date.UTC(2026, 6, 1, 16));
    expect(v.parsedLegacyZone).toBe(Date.UTC(2026, 6, 1, 12));
    expect(v.fromString).toBe(Date.UTC(2026, 0, 15, 13));
    expect(v.utc).toBe(Date.UTC(2026, 0, 1));
    expect(v.invalid).toEqual(['Invalid Date', Number.NaN]);
    expect(v.year).toEqual([1999, 126]);
  });

  it('keeps Date.prototype, instanceof, subclassing and Date() as a function', async () => {
    const v = await session.page.evaluate(() => {
      class Stamp extends Date {
        label() {
          return `@${this.getHours()}`;
        }
      }
      const s = new Stamp(2026, 0, 1, 9);
      const d = new Date(2026, 0, 1);
      return {
        instance: d instanceof Date && s instanceof Date && s instanceof Stamp,
        proto: Object.getPrototypeOf(d) === Date.prototype && Date.prototype.constructor === Date,
        label: s.label(),
        copy: new Date(d).getTime() === d.getTime(),
        call: typeof Date(),
        callZone: Date().includes('GMT-0'),
        length: Date.length,
        name: Date.name,
        tag: Object.prototype.toString.call(d),
      };
    });
    expect(v).toEqual({
      instance: true,
      proto: true,
      label: '@9',
      copy: true,
      call: 'string',
      callZone: true,
      length: 7,
      name: 'Date',
      tag: '[object Date]',
    });
  });

  it('names the zone in the profile locale', async () => {
    const s = await createLiteSession(await resolveWith({ locale: 'de-DE', timezone: 'Europe/Berlin' }));
    const v = await s.page.evaluate(() => new Date(Date.UTC(2026, 0, 15, 12)).toString());
    expect(v).toBe('Thu Jan 15 2026 13:00:00 GMT+0100 (Mitteleuropäische Normalzeit)');
    await s.close();
  });
});
