/**
 * Intl defaults for a window realm: the profile's locale becomes the default locale of every Intl constructor and
 * toLocale*String method, and its time zone the default `timeZone` of Intl.DateTimeFormat and the Date toLocale
 * methods.
 *
 * Covered: Intl.Collator, DateTimeFormat, DisplayNames, DurationFormat, ListFormat, NumberFormat, PluralRules,
 * RelativeTimeFormat and Segmenter (where the host has them), Date.prototype.toLocaleString / toLocaleDateString /
 * toLocaleTimeString, Number / BigInt.prototype.toLocaleString, String.prototype.localeCompare (and so the Array and
 * TypedArray toLocaleString that call them). An explicit `locales` or `timeZone` argument still wins.
 *
 * Not covered: Date local time. `getHours()`, `getTimezoneOffset()`, `toString()`, `new Date(y, m, d)` and
 * `Date.parse` of local-time strings use the host process's time zone (V8 reads it once per process; changing
 * `process.env.TZ` would change it for the whole test runner). String.prototype.toLocaleUpperCase / LowerCase keep
 * the host default. Formatting uses Node's ICU and CLDR, not the browser's.
 *
 * `installIntlData` makes `Intl.supportedValuesOf` and each constructor's `supportedLocalesOf` answer from data measured
 * in the browser release (intl-data.ts). Locale negotiation inside the constructors (`resolvedOptions().locale`) and
 * all formatting still use Node's ICU, which has more locales than Chromium's data (research/intl/edge-159/
 * node-comparison.json).
 */

import { bestAvailableLocale, type LiteIntlData } from './intl-data.js';

type Win = Window & typeof globalThis;
type AnyCtor = (new (...args: unknown[]) => object) & Record<string, unknown>;

const LOCALE_CTORS = [
  'Collator',
  'DateTimeFormat',
  'DisplayNames',
  'DurationFormat',
  'ListFormat',
  'NumberFormat',
  'PluralRules',
  'RelativeTimeFormat',
  'Segmenter',
] as const;

export function installIntlDefaults(
  win: Win,
  localeValue: string | (() => string),
  timeZoneValue: string | (() => string),
): void {
  // Read at each call, so a runtime update (session.update) applies from the next Intl object on.
  const current = (v: string | (() => string)) => (typeof v === 'function' ? v() : v);
  const realm = win as unknown as { Intl?: Record<string, unknown>; Date: DateConstructor; Number: NumberConstructor };
  const intl = realm.Intl;
  if (!intl) return;
  const objectCtor = (win as unknown as { Object: ObjectConstructor }).Object;
  const withZone = (options: unknown): unknown => {
    const timeZone = current(timeZoneValue);
    if (options === undefined) return { timeZone };
    if (options === null || typeof options !== 'object') return options;
    const o = options as Record<string, unknown>;
    return o.timeZone === undefined ? objectCtor.assign(objectCtor.create(null), o, { timeZone }) : options;
  };
  const defLocale = (locales: unknown) => (locales === undefined ? current(localeValue) : locales);

  for (const name of LOCALE_CTORS) {
    const Orig = intl[name] as AnyCtor | undefined;
    if (typeof Orig !== 'function') continue;
    const zoned = name === 'DateTimeFormat';
    const Wrapped = function (this: unknown, locales?: unknown, options?: unknown) {
      const args = [defLocale(locales), zoned ? withZone(options) : options];
      // Intl.DateTimeFormat, NumberFormat and Collator may be called without new.
      return Reflect.construct(Orig, args, new.target ?? Wrapped);
    } as unknown as AnyCtor;
    Object.defineProperty(Wrapped, 'name', { value: name });
    Object.defineProperty(Wrapped, 'length', { value: (Orig as unknown as { length: number }).length });
    Object.defineProperty(Wrapped, 'prototype', { value: Orig.prototype, writable: false });
    for (const key of Object.getOwnPropertyNames(Orig)) {
      if (key === 'prototype' || key === 'name' || key === 'length') continue;
      const desc = Object.getOwnPropertyDescriptor(Orig, key);
      if (desc) Object.defineProperty(Wrapped, key, desc);
    }
    Object.defineProperty(Orig.prototype, 'constructor', { value: Wrapped, writable: true, configurable: true });
    Object.defineProperty(intl, name, { value: Wrapped, writable: true, configurable: true, enumerable: false });
  }

  const patch = (proto: object, method: string, zone: boolean) => {
    const orig = (proto as Record<string, unknown>)[method] as ((...a: unknown[]) => unknown) | undefined;
    if (typeof orig !== 'function') return;
    const fn = {
      [method](this: unknown, locales?: unknown, options?: unknown) {
        return orig.call(this, defLocale(locales), zone ? withZone(options) : options);
      },
    }[method] as (...a: unknown[]) => unknown;
    Object.defineProperty(fn, 'length', { value: 0 });
    Object.defineProperty(proto, method, { value: fn, writable: true, configurable: true, enumerable: false });
  };
  const DateProto = realm.Date.prototype;
  patch(DateProto, 'toLocaleString', true);
  patch(DateProto, 'toLocaleDateString', true);
  patch(DateProto, 'toLocaleTimeString', true);
  patch(realm.Number.prototype, 'toLocaleString', false);
  const BigIntCtor = (win as unknown as { BigInt?: { prototype: object } }).BigInt;
  if (BigIntCtor) patch(BigIntCtor.prototype, 'toLocaleString', false);

  const StringProto = (win as unknown as { String: StringConstructor }).String.prototype;
  const origCompare = StringProto.localeCompare;
  const localeCompare = function localeCompare(this: string, that: string, locales?: unknown, options?: unknown) {
    return origCompare.call(this, that, defLocale(locales) as string, options as Intl.CollatorOptions);
  };
  Object.defineProperty(localeCompare, 'length', { value: 1 });
  Object.defineProperty(StringProto, 'localeCompare', {
    value: localeCompare,
    writable: true,
    configurable: true,
    enumerable: false,
  });
}

/**
 * Answers `Intl.supportedValuesOf` and the constructors' `supportedLocalesOf` from measured release data. Install after
 * `installIntlDefaults`, which replaces the constructors. Keys and constructors the data leaves out keep the host's
 * answer; argument validation (and so every error thrown) stays the host's.
 */
export function installIntlData(win: Win, data: LiteIntlData): void {
  const realm = win as unknown as { Intl?: Record<string, unknown>; Array: ArrayConstructor };
  const intl = realm.Intl;
  if (!intl) return;
  const RealmArray = realm.Array;
  const define = (target: object, key: string, fn: (...a: never[]) => unknown) => {
    Object.defineProperty(fn, 'length', { value: 1 });
    Object.defineProperty(target, key, { value: fn, writable: true, configurable: true, enumerable: false });
  };

  const hostValuesOf = intl.supportedValuesOf as ((key: string) => string[]) | undefined;
  if (typeof hostValuesOf === 'function' && Object.keys(data.supportedValuesOf).length > 0) {
    define(
      intl,
      'supportedValuesOf',
      {
        supportedValuesOf(key: unknown) {
          const k = `${key as string}`; // ToString(key), as the built-in does
          const host = hostValuesOf.call(intl, k); // throws the host's RangeError for an unknown key
          const measured = Object.hasOwn(data.supportedValuesOf, k) ? data.supportedValuesOf[k] : undefined;
          return measured ? RealmArray.from(measured) : host;
        },
      }.supportedValuesOf,
    );
  }

  const canonicalize = intl.getCanonicalLocales as (locales: unknown) => string[];
  for (const [name, available] of Object.entries(data.locales)) {
    const ctor = intl[name] as { supportedLocalesOf?: (locales: unknown, options?: unknown) => string[] } | undefined;
    const host = ctor?.supportedLocalesOf;
    if (typeof ctor !== 'function' || typeof host !== 'function') continue;
    define(
      ctor,
      'supportedLocalesOf',
      {
        supportedLocalesOf(locales: unknown, options?: unknown) {
          // ECMA-402 SupportedLocales: CanonicalizeLocaleList, then the options (validated by the host), then
          // LookupMatcher per tag; Chromium's "best fit" answers as lookup does (locales.json supportedLocalesOf)
          const requested = canonicalize.call(intl, locales);
          host.call(ctor, [], options);
          return RealmArray.from(requested.filter((tag) => bestAvailableLocale(available, tag) !== undefined));
        },
      }.supportedLocalesOf,
    );
  }
}
