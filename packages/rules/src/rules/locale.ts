// locale: locale, languages and regional settings rules (plans/03 §1.8 and §6).

import type { IntlData, IntlRelease } from '../data.js';
import { defineRule } from '../engine.js';
import type { RulesProfile } from '../types.js';
import { chromiumMajor } from '../util.js';

const INTL = 'research/specs/intl-locale-timezone.json';

function sameTag(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

// A warning, not an error: `navigator.languages`, `navigator.language` (languages[0]) and `Accept-Language` all come
// from browser.settings.languages, so they always agree with each other; `locale` sets the Intl default locale. A real
// install can have a UI locale other than its first content language, so the two differing is unusual, not impossible.
export const languagesAgree = defineRule({
  id: 'locale.languages-agree',
  category: 'locale',
  severity: 'warning',
  title:
    'The first of `browser.settings.languages` (`navigator.language`, the first `Accept-Language` entry) is the locale',
  cites: [
    'https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-languages',
    'research/specs/value-rules.curated.json#navigator.languages',
    'research/specs/navigator-language.json',
  ],
  appliesTo: (p) => p.locale !== undefined && (p.browser.settings?.languages?.length ?? 0) > 0,
  check(p, report) {
    const locale = p.locale as string;
    const languages = p.browser.settings?.languages ?? [];
    const first = languages[0] as string;
    if (sameTag(first, locale)) return;
    report.fail(
      ['browser.settings.languages', 'locale'],
      `the locale (Intl default) is "${locale}", but navigator.language and the first Accept-Language entry are "${first}" (navigator.languages[0] === navigator.language, both from browser.settings.languages)`,
      { fix: { 'browser.settings.languages': [locale, ...languages.filter((l) => !sameTag(l, locale))] } },
    );
  },
});

/** The Unicode `-u-` extension keywords of a BCP 47 tag (`en-US-u-hc-h23` -> `{ hc: 'h23' }`), lower-cased. */
export function unicodeExtension(tag: string): Readonly<Record<string, string>> {
  const parts = tag.toLowerCase().split('-');
  const out: Record<string, string> = {};
  const start = parts.indexOf('u');
  if (start < 1) return out;
  let key: string | undefined;
  for (const part of parts.slice(start + 1)) {
    if (part.length === 1) break;
    if (part.length === 2) {
      key = part;
      out[key] = 'true';
    } else if (key !== undefined) {
      out[key] = out[key] === 'true' ? part : `${out[key]}-${part}`;
    }
  }
  return out;
}

/** `regional` keys and the Unicode extension keys (UTS #35) that carry the same preference in a locale tag. */
const REGIONAL_KEYS: readonly {
  readonly field: 'hourCycle' | 'firstDayOfWeek' | 'measurementSystem';
  readonly key: string;
}[] = [
  { field: 'hourCycle', key: 'hc' },
  { field: 'firstDayOfWeek', key: 'fw' },
  { field: 'measurementSystem', key: 'ms' },
];

function regionalConflicts(p: RulesProfile) {
  const ext = unicodeExtension(p.locale ?? '');
  return REGIONAL_KEYS.flatMap(({ field, key }) => {
    const value = p.regional?.[field];
    const inTag = ext[key];
    return value !== undefined && inTag !== undefined && inTag !== value ? [{ field, key, value, inTag }] : [];
  });
}

export const regionalConsistent = defineRule({
  id: 'locale.regional-consistent',
  category: 'locale',
  severity: 'error',
  title: '`regional` agrees with the `-u-hc-`, `-u-fw-` and `-u-ms-` keywords the locale tag carries',
  cites: [
    'https://unicode.org/reports/tr35/#Key_And_Type_Definitions_',
    'https://tc39.es/proposal-intl-locale-info/#sec-Intl.Locale.prototype.getHourCycles',
    'https://tc39.es/proposal-intl-locale-info/#sec-Intl.Locale.prototype.getWeekInfo',
    INTL,
  ],
  appliesTo: (p) => p.regional !== undefined && (p.locale?.toLowerCase().includes('-u-') ?? false),
  check(p, report) {
    for (const c of regionalConflicts(p)) {
      report.fail(
        [`regional.${c.field}`, 'locale'],
        `regional.${c.field} is "${c.value}", but the locale "${p.locale}" sets -u-${c.key}-${c.inTag}, which Intl reads first`,
        { fix: { [`regional.${c.field}`]: c.inTag } },
      );
    }
  },
});

/**
 * The measured Intl release whose `what` answers apply to the profile: the release itself (same browser, same major),
 * or another Chromium-family browser at the same milestone when research shows its ICU data gives that answer the
 * same way (`sameAsChromium`). Undefined for every other browser and version: no measured data.
 */
export function intlReleaseFor(
  p: RulesProfile,
  data: IntlData,
  what: keyof IntlRelease['sameAsChromium'],
): { readonly release: IntlRelease; readonly measured: boolean } | undefined {
  const major = chromiumMajor(p);
  if (major === undefined) return undefined;
  const own = data.releases.find((r) => r.browser === p.browser.name && r.chromiumMajor === major);
  if (own) return { release: own, measured: true };
  const shared = data.releases.find((r) => r.chromiumMajor === major && r.sameAsChromium[what]);
  return shared ? { release: shared, measured: false } : undefined;
}

/** The canonical form of a BCP 47 tag (ECMA-402 CanonicalizeUnicodeLocaleId, host ICU), or undefined when invalid. */
export function canonicalLocale(tag: string): string | undefined {
  try {
    return Intl.getCanonicalLocales(tag)[0];
  } catch {
    return undefined;
  }
}

/** The tag without its Unicode `-u-` extension (ECMA-402 LookupMatcher step 1.b). */
function withoutUnicodeExtension(tag: string): string {
  const parts = tag.split('-');
  const start = parts.findIndex((x, i) => i > 0 && x.toLowerCase() === 'u');
  if (start < 0) return tag;
  let end = start + 1;
  while (end < parts.length && (parts[end] as string).length > 1) end++;
  return [...parts.slice(0, start), ...parts.slice(end)].join('-');
}

/**
 * ECMA-402 BestAvailableLocale: the longest prefix of `tag` (extension removed) in `available`, dropping a singleton
 * left at the end; undefined when not even the language has data.
 */
export function bestAvailableLocale(available: ReadonlySet<string>, tag: string): string | undefined {
  let candidate = withoutUnicodeExtension(tag);
  for (;;) {
    if (available.has(candidate)) return candidate;
    let pos = candidate.lastIndexOf('-');
    if (pos < 0) return undefined;
    if (pos >= 2 && candidate[pos - 2] === '-') pos -= 2;
    candidate = candidate.slice(0, pos);
  }
}

function releaseLabel(p: RulesProfile, r: { release: IntlRelease; measured: boolean }): string {
  return r.measured
    ? `${r.release.browser} ${r.release.version} (measured ${r.release.date})`
    : `${p.browser.name} ${r.release.chromiumMajor} (ICU data identical to ${r.release.browser} ${r.release.version}, measured ${r.release.date})`;
}

const localeSets = new WeakMap<IntlRelease, ReadonlySet<string>>();
function localeSet(r: IntlRelease): ReadonlySet<string> {
  let set = localeSets.get(r);
  if (!set) {
    set = new Set(r.locales);
    localeSets.set(r, set);
  }
  return set;
}

// An error: Intl formats with the longest prefix of the tag that has data. With none, Emulation.setLocaleOverride still
// takes the tag and Intl reports it as the default locale, but every Intl object and toLocale*String call formats with
// the ICU root locale's data (research/intl/edge-159/locales.json `localeOverride`), which no real install shows.
export const supportedByIcu = defineRule({
  id: 'locale.supported-by-icu',
  category: 'locale',
  severity: 'error',
  title: "The locale, or a prefix of it, is one the browser release's ICU data has (Intl would fall back otherwise)",
  cites: [
    'https://tc39.es/ecma402/#sec-lookupmatcher',
    'https://tc39.es/ecma402/#sec-bestavailablelocale',
    'research/intl/edge-159/locales.json',
    'research/intl/edge-159/versions.json',
  ],
  appliesTo: (p, ctx) => p.locale !== undefined && intlReleaseFor(p, ctx.data.intl, 'locales') !== undefined,
  check(p, report, ctx) {
    const r = intlReleaseFor(p, ctx.data.intl, 'locales');
    if (!r) return;
    const locale = p.locale as string;
    const tag = canonicalLocale(locale);
    if (tag === undefined) {
      report.fail('locale', `"${locale}" is not a well-formed BCP 47 language tag (Intl.getCanonicalLocales throws)`);
      return;
    }
    if (bestAvailableLocale(localeSet(r.release), tag) !== undefined) return;
    const language = tag.split('-')[0] as string;
    report.fail(
      'locale',
      `${releaseLabel(p, r)} has no Intl locale data for "${locale}" or any shorter prefix of it (language "${language}" included): with the locale override, Intl reports "${tag}" but formats with the ICU root locale's data. ${r.release.locales.length} locales have data`,
    );
  },
});

export const zoneInTzdata = defineRule({
  id: 'locale.zone-in-tzdata',
  category: 'locale',
  severity: 'error',
  title: "The time zone is an identifier the browser release's tzdata knows, spelled as ICU spells it",
  cites: [
    'https://tc39.es/ecma402/#sec-isvalidtimezonename',
    'https://chromedevtools.github.io/devtools-protocol/tot/Emulation/#method-setTimezoneOverride',
    'research/intl/edge-159/time-zones.json',
    'research/intl/edge-159/versions.json',
  ],
  appliesTo: (p, ctx) => p.timezone !== undefined && intlReleaseFor(p, ctx.data.intl, 'timeZones') !== undefined,
  check(p, report, ctx) {
    const r = intlReleaseFor(p, ctx.data.intl, 'timeZones');
    if (!r) return;
    const zone = p.timezone as string;
    if (r.release.timeZones.includes(zone)) return;
    const lower = zone.toLowerCase();
    const spelled = r.release.timeZones.find((z) => z.toLowerCase() === lower);
    if (spelled !== undefined) {
      // Intl matches identifiers case-insensitively; Emulation.setTimezoneOverride does not (time-zones.json
      // `timezoneOverride`)
      report.fail(
        'timezone',
        `${releaseLabel(p, r)} spells the zone "${spelled}", not "${zone}": Intl accepts either, but Emulation.setTimezoneOverride rejects any other spelling`,
        { fix: { timezone: spelled } },
      );
      return;
    }
    report.fail(
      'timezone',
      `"${zone}" is not a time-zone identifier ${releaseLabel(p, r)} accepts (tzdata ${r.release.tzdata}, ${r.release.timeZones.length} identifiers including links)`,
    );
  },
});

export const localeRules = [languagesAgree, regionalConsistent, supportedByIcu, zoneInTzdata];
