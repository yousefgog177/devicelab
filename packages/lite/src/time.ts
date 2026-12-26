/**
 * Date local time in the profile's time zone, inside a window realm. V8 reads the host time zone once per process, so
 * the realm's `Date` is replaced by one whose local-time methods compute offsets from Intl for the profile zone:
 * `getTimezoneOffset`, the local getters and setters, `toString` / `toDateString` / `toTimeString`, `Date()`,
 * `new Date(y, m, d, ...)` and `Date.parse` / `new Date(string)` of strings without an offset. DST transitions follow
 * ECMA-262: a local time in a gap (spring forward) uses the offset before the transition, and a repeated local time
 * (fall back) is the earlier instant.
 *
 * The replacement keeps `Date.prototype` (so `instanceof Date` and subclassing work) and reads "now" from the
 * session clock (real time unless the virtual clock is installed). UTC methods, `toISOString` and `toJSON` are V8's.
 * The zone name in `toString()` is ICU's long name in the profile locale, as Chromium shows it.
 */

type Win = Window & typeof globalThis;

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86_400_000;

interface ZoneCache {
  parts: Intl.DateTimeFormat;
  offsets: Map<number, number>;
  names: Map<string, Intl.DateTimeFormat>;
}

const zones = new Map<string, ZoneCache>();

function zoneCache(timeZone: string): ZoneCache {
  let z = zones.get(timeZone);
  if (!z) {
    z = {
      parts: new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        era: 'short',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      }),
      offsets: new Map(),
      names: new Map(),
    };
    zones.set(timeZone, z);
  }
  return z;
}

/** The zone's offset (local minus UTC, ms) at instant `t`, from Intl. */
export function zoneOffset(timeZone: string, t: number): number {
  if (!Number.isFinite(t)) return Number.NaN;
  const z = zoneCache(timeZone);
  const key = Math.floor(t / 60_000);
  const hit = z.offsets.get(key);
  if (hit !== undefined) return hit;
  const f: Record<string, string> = {};
  for (const p of z.parts.formatToParts(t)) f[p.type] = p.value;
  let year = Number(f.year);
  if (f.era === 'BC' || f.era === 'B') year = 1 - year;
  const d = new Date(0);
  d.setUTCFullYear(year, Number(f.month) - 1, Number(f.day));
  d.setUTCHours(Number(f.hour), Number(f.minute), Number(f.second), 0);
  const whole = t - (((t % 1000) + 1000) % 1000);
  const offset = d.getTime() - whole;
  if (z.offsets.size > 4096) z.offsets.clear();
  z.offsets.set(key, offset);
  return offset;
}

/** The instant of local time `local` (ms of a UTC-based local timeline) in the zone, per ECMA-262 `UTC(t)`. */
export function localToUtc(timeZone: string, local: number): number {
  if (!Number.isFinite(local)) return Number.NaN;
  const before = zoneOffset(timeZone, local - DAY_MS);
  const after = zoneOffset(timeZone, local + DAY_MS);
  let best = Number.NaN;
  for (const o of before === after ? [before] : [before, after]) {
    const u = local - o;
    if (zoneOffset(timeZone, u) === o && !(u >= best)) best = u;
  }
  // In a gap no candidate maps back: use the offset before the transition.
  return Number.isNaN(best) ? local - before : best;
}

function zoneName(timeZone: string, locale: string, t: number): string {
  const z = zoneCache(timeZone);
  let fmt = z.names.get(locale);
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'long' });
    } catch {
      fmt = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'long' });
    }
    z.names.set(locale, fmt);
  }
  return fmt.formatToParts(t).find((p) => p.type === 'timeZoneName')?.value ?? timeZone;
}

const pad = (n: number, w = 2) => String(Math.abs(n)).padStart(w, '0');

export interface ZonedDateOptions {
  /** The zone, or a function read at each call (a runtime update changes it from the next call on). */
  timeZone: string | (() => string);
  /** Locale of the zone name in `toString()`. */
  locale: string | (() => string);
  /** Current time in ms since the epoch (the session clock). */
  now: () => number;
}

/** Replaces the realm's `Date` with one whose local time is in `timeZone`. */
export function installZonedDate(win: Win, opts: ZonedDateOptions): void {
  const { now } = opts;
  const zone = () => (typeof opts.timeZone === 'function' ? opts.timeZone() : opts.timeZone);
  const zoneLocale = () => (typeof opts.locale === 'function' ? opts.locale() : opts.locale);
  const realm = win as unknown as { Date: DateConstructor; TypeError: TypeErrorConstructor };
  const OrigDate = realm.Date;
  const proto = OrigDate.prototype as unknown as Record<string, unknown>;
  const getTime = proto.getTime as (this: unknown) => number;
  const setTime = proto.setTime as (this: unknown, t: number) => number;
  const origParse = OrigDate.parse;
  const origUTC = OrigDate.UTC as (...a: number[]) => number;
  const off = (t: number) => zoneOffset(zone(), t);
  const toUtc = (local: number) => localToUtc(zone(), local);
  /** Host Date at local time (read with UTC getters). */
  const localDate = (t: number) => new Date(t + off(t));

  const ISO = /^([+-]\d{6}|\d{4})(-\d\d(-\d\d)?)?(T\d\d:\d\d(:\d\d(\.\d{1,9})?)?)?(Z|[+-]\d\d:\d\d)?$/i;
  const EXPLICIT_ZONE = /(?:\b(?:z|gmt|utc|ut)\b|[+-]\d\d:?\d\d\s*(?:\(|$)|\b[ecmp][sd]t\b)/i;
  const parse = (input: unknown): number => {
    const s = String(input).trim();
    const iso = ISO.exec(s);
    if (iso) {
      // Date-only forms and forms with an offset are absolute; date-time forms without one are local time.
      if (iso[7] || !iso[4]) return origParse(s);
      return toUtc(origParse(`${s}Z`));
    }
    const host = origParse(s);
    if (Number.isNaN(host) || EXPLICIT_ZONE.test(s)) return host;
    const asUtc = origParse(`${s} GMT`);
    if (!Number.isNaN(asUtc)) return toUtc(asUtc);
    // Re-read the host's local fields as profile-local fields.
    const d = new Date(host);
    return toUtc(
      origUTC(
        d.getFullYear(),
        d.getMonth(),
        d.getDate(),
        d.getHours(),
        d.getMinutes(),
        d.getSeconds(),
        d.getMilliseconds(),
      ),
    );
  };

  const timeValueOf = (v: unknown): number | undefined => {
    if (v === null || (typeof v !== 'object' && typeof v !== 'function')) return undefined;
    try {
      return getTime.call(v);
    } catch {
      return undefined;
    }
  };

  const dateString = (t: number) => {
    const d = localDate(t);
    const y = d.getUTCFullYear();
    return `${DAY[d.getUTCDay()]} ${MON[d.getUTCMonth()]} ${pad(d.getUTCDate())} ${y < 0 ? '-' : ''}${pad(y, 4)}`;
  };
  const timeString = (t: number) => {
    const d = localDate(t);
    const o = Math.round(off(t) / 60_000);
    const sign = o < 0 ? '-' : '+';
    return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} GMT${sign}${pad(Math.trunc(o / 60))}${pad(o % 60)} (${zoneName(zone(), zoneLocale(), t)})`;
  };
  const toStringAt = (t: number) => (Number.isNaN(t) ? 'Invalid Date' : `${dateString(t)} ${timeString(t)}`);

  const ZonedDate = function ZonedDate(this: unknown, ...args: unknown[]) {
    if (!new.target) return toStringAt(now());
    let t: number;
    if (args.length === 0) t = now();
    else if (args.length === 1) {
      const v = args[0];
      const tv = timeValueOf(v);
      if (tv !== undefined) t = tv;
      else {
        let prim = v;
        if (v !== null && (typeof v === 'object' || typeof v === 'function')) {
          const exotic = (v as { [Symbol.toPrimitive]?: (h: string) => unknown })[Symbol.toPrimitive];
          prim = typeof exotic === 'function' ? exotic.call(v, 'default') : (v as { valueOf(): unknown }).valueOf();
          if (prim !== null && typeof prim === 'object') prim = String(v);
        }
        t = typeof prim === 'string' ? parse(prim) : Number(prim);
      }
    } else {
      const nums = args.slice(0, 7).map(Number);
      t = toUtc(origUTC(...(nums as [number, number])));
    }
    return Reflect.construct(OrigDate, [t], new.target);
  } as unknown as DateConstructor & Record<string, unknown>;

  Object.defineProperty(ZonedDate, 'name', { value: 'Date' });
  Object.defineProperty(ZonedDate, 'length', { value: 7 });
  Object.defineProperty(ZonedDate, 'prototype', { value: proto, writable: false, enumerable: false });
  const statics: Record<string, (...a: never[]) => unknown> = {
    now: function now_() {
      return now();
    },
    parse: function parse_(s: unknown) {
      return parse(s);
    },
    UTC: OrigDate.UTC,
  };
  for (const [k, fn] of Object.entries(statics)) {
    if (k !== 'UTC') Object.defineProperty(fn, 'name', { value: k });
    Object.defineProperty(ZonedDate, k, { value: fn, writable: true, configurable: true, enumerable: false });
  }
  Object.defineProperty(proto, 'constructor', { value: ZonedDate, writable: true, configurable: true });

  const method = (name: string, length: number, fn: (this: unknown, ...a: unknown[]) => unknown) => {
    Object.defineProperty(fn, 'name', { value: name });
    Object.defineProperty(fn, 'length', { value: length });
    Object.defineProperty(proto, name, { value: fn, writable: true, configurable: true, enumerable: false });
  };
  const getter = (name: string, read: (d: Date) => number) =>
    method(name, 0, function (this: unknown) {
      const t = getTime.call(this);
      return Number.isNaN(t) ? Number.NaN : read(localDate(t));
    });
  getter('getFullYear', (d) => d.getUTCFullYear());
  getter('getYear', (d) => d.getUTCFullYear() - 1900);
  getter('getMonth', (d) => d.getUTCMonth());
  getter('getDate', (d) => d.getUTCDate());
  getter('getDay', (d) => d.getUTCDay());
  getter('getHours', (d) => d.getUTCHours());
  getter('getMinutes', (d) => d.getUTCMinutes());
  getter('getSeconds', (d) => d.getUTCSeconds());
  getter('getMilliseconds', (d) => d.getUTCMilliseconds());
  method('getTimezoneOffset', 0, function (this: unknown) {
    const t = getTime.call(this);
    return Number.isNaN(t) ? Number.NaN : -off(t) / 60_000;
  });

  const HostProto = Date.prototype as unknown as Record<string, (...a: unknown[]) => number>;
  const setter = (name: string, utcName: string, length: number, nanAsZero = false) =>
    method(name, length, function (this: unknown, ...args: unknown[]) {
      const t = getTime.call(this);
      const nums = args.map(Number);
      if (Number.isNaN(t) && !nanAsZero) return Number.NaN;
      const d = new Date(Number.isNaN(t) ? 0 : t + off(t));
      const local = (HostProto[utcName] as (...a: unknown[]) => number).apply(d, nums);
      return setTime.call(this, toUtc(local));
    });
  setter('setFullYear', 'setUTCFullYear', 3, true);
  setter('setMonth', 'setUTCMonth', 2);
  setter('setDate', 'setUTCDate', 1);
  setter('setHours', 'setUTCHours', 4);
  setter('setMinutes', 'setUTCMinutes', 3);
  setter('setSeconds', 'setUTCSeconds', 2);
  setter('setMilliseconds', 'setUTCMilliseconds', 1);
  method('setYear', 1, function (this: unknown, y: unknown) {
    const t = getTime.call(this);
    let year = Number(y);
    if (Number.isNaN(year)) return setTime.call(this, Number.NaN);
    year = Math.trunc(year);
    if (year >= 0 && year <= 99) year += 1900;
    const d = new Date(Number.isNaN(t) ? 0 : t + off(t));
    return setTime.call(this, toUtc(d.setUTCFullYear(year)));
  });
  method('toString', 0, function (this: unknown) {
    return toStringAt(getTime.call(this));
  });
  method('toDateString', 0, function (this: unknown) {
    const t = getTime.call(this);
    return Number.isNaN(t) ? 'Invalid Date' : dateString(t);
  });
  method('toTimeString', 0, function (this: unknown) {
    const t = getTime.call(this);
    return Number.isNaN(t) ? 'Invalid Date' : timeString(t);
  });

  Object.defineProperty(win, 'Date', { value: ZonedDate, writable: true, configurable: true, enumerable: false });
}
