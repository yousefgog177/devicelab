// locale: locale, languages and regional settings rules (plans/03 §1.8 and §6).

import { defineRule } from '../engine.js';
import type { RulesProfile } from '../types.js';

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

export const localeRules = [languagesAgree, regionalConsistent];
