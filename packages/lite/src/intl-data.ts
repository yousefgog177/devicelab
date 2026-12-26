/**
 * Intl answers measured in real browser releases (research/intl/<browser>-<major>/, research/intl/harvest/run.mjs),
 * bundled as `data/intl.json` by scripts/generate-intl-data.mjs: the values `Intl.supportedValuesOf` gives for every key
 * and the locales each Intl constructor has data for.
 *
 * A release applies to the profile's own browser at the measured major. Another Chromium-family browser at the same
 * milestone gets the answers whose ICU data is byte-identical in Chromium's own icudtl.dat (`sameAsChromium`); the rest
 * (Edge's data file carries more collation locales than Chromium's) keep Node's answer. Gecko and WebKit profiles, and
 * other milestones, keep Node's answers throughout.
 */
import { readFileSync } from 'node:fs';

interface IntlReleaseFile {
  readonly key: string;
  readonly browser: string;
  readonly version: string;
  readonly chromiumMajor: number;
  readonly date: string;
  readonly run: string;
  readonly source: string;
  readonly versions: { readonly icu: string; readonly cldr: string; readonly tzdata: string };
  readonly sameAsChromium: Readonly<Record<string, boolean>>;
  readonly supportedValuesOf: Readonly<Record<string, readonly string[]>>;
  readonly locales: Readonly<Record<string, number>>;
  readonly localeLists: readonly (readonly string[])[];
}

/** The measured answers that apply to one profile. */
export interface LiteIntlData {
  /** `edge-159`. */
  readonly release: string;
  /** `edge 159.0.4402.78`. */
  readonly measuredIn: string;
  /** True when the profile is the measured browser itself; false for another Chromium-family browser. */
  readonly measured: boolean;
  /** The research directory, for reports. */
  readonly source: string;
  readonly date: string;
  /** ICU, CLDR and tzdata versions research gives for the release (not observable from page script). */
  readonly versions: { readonly icu: string; readonly cldr: string; readonly tzdata: string };
  /** `Intl.supportedValuesOf` answers per key; keys left out keep the host's answer. */
  readonly supportedValuesOf: Readonly<Record<string, readonly string[]>>;
  /** Available locales per Intl constructor name; constructors left out keep the host's `supportedLocalesOf`. */
  readonly locales: Readonly<Record<string, ReadonlySet<string>>>;
  /** Answers that keep the host's value because research has no data identical to the browser's. */
  readonly hostAnswers: readonly string[];
}

let releases: readonly IntlReleaseFile[] | undefined;
function load(): readonly IntlReleaseFile[] {
  releases ??= (
    JSON.parse(readFileSync(new URL('../data/intl.json', import.meta.url), 'utf8')) as {
      releases: IntlReleaseFile[];
    }
  ).releases;
  return releases;
}

const cache = new Map<string, LiteIntlData | undefined>();

/**
 * The measured Intl answers for a browser, or undefined when research has none: `chromiumMajor` is the profile's
 * Chromium milestone (undefined for Gecko and WebKit).
 */
export function intlDataFor(browser: string, chromiumMajor: number | undefined): LiteIntlData | undefined {
  if (chromiumMajor === undefined) return undefined;
  const key = `${browser}@${chromiumMajor}`;
  if (cache.has(key)) return cache.get(key);
  const all = load();
  const own = all.find((r) => r.browser === browser && r.chromiumMajor === chromiumMajor);
  const r = own ?? all.find((x) => x.chromiumMajor === chromiumMajor);
  let out: LiteIntlData | undefined;
  if (r) {
    const applies = (answer: string) => own !== undefined || r.sameAsChromium[answer] === true;
    const supportedValuesOf: Record<string, readonly string[]> = {};
    const locales: Record<string, ReadonlySet<string>> = {};
    const hostAnswers: string[] = [];
    for (const [k, values] of Object.entries(r.supportedValuesOf)) {
      if (applies(`supportedValuesOf.${k}`)) supportedValuesOf[k] = values;
      else hostAnswers.push(`Intl.supportedValuesOf('${k}')`);
    }
    for (const [ctor, index] of Object.entries(r.locales)) {
      if (applies(`locales.${ctor}`)) locales[ctor] = new Set(r.localeLists[index]);
      else hostAnswers.push(`Intl.${ctor}.supportedLocalesOf`);
    }
    out = {
      release: r.key,
      measuredIn: `${r.browser} ${r.version}`,
      measured: own !== undefined,
      source: r.source,
      date: r.date,
      versions: r.versions,
      supportedValuesOf,
      locales,
      hostAnswers,
    };
  }
  cache.set(key, out);
  return out;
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
 * ECMA-402 BestAvailableLocale on a canonical tag: the longest prefix (extension removed) in `available`, dropping a
 * singleton left at the end; undefined when not even the language has data.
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
