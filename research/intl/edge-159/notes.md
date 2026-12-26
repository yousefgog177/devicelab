# Intl and encoding harvest notes: Edge 159 on Windows 11 build 26300 (2026-12-26)

The first run of the Intl harvest, on the development host `dev-win11-local`. That host runs Windows 11 Pro build 26300.10251. It is not a reference host. Every value is labelled `measured` and `review: draft`.

## What was run
| File | Role |
|---|---|
| `research/intl/harvest/encoding-labels.mjs` | Writes `research/intl/encoding-labels.json`: the Encoding Standard table (40 encodings, 228 labels) as web-platform-tests copies it at the pinned `c154e12b61df` |
| `research/intl/harvest/harvest.html` | Harvest page: supportedValuesOf, locale availability per constructor, zone acceptance and offsets, TextDecoder labels |
| `research/intl/harvest/run.mjs` | Runner: starts Edge with a fresh temporary profile and drives the page over CDP. It also compares the ICU data file with Chromium's and runs the same page script in Node (node:vm) |
| `supported-values.json` | `Intl.supportedValuesOf` for all six keys |
| `locales.json` | Available locales per Intl constructor, `supportedLocalesOf` answers for 23 requests with both matchers, and `Emulation.setLocaleOverride` behaviour |
| `time-zones.json` | Accepted zone identifiers, links, offsets at four instants, and `Emulation.setTimezoneOverride` behaviour |
| `encodings.json` | Labels TextDecoder accepts and rejects |
| `versions.json` | ICU data file identity and the tzdata consistency check |
| `node-comparison.json` | Where Node's ICU differs from Edge's. Lite formats with Node's ICU |

Conditions:
- Edge 159.0.4402.78 ran in `--headless=new` mode.
- Before the page loaded, the run set `Emulation.setLocaleOverride en-US` and `Emulation.setTimezoneOverride UTC`. No value depends on the host's language or location.
- A second run wrote byte-identical files.
- Every browser was closed, and every temporary profile directory was removed.

## Results
- **supportedValuesOf:** 18 calendars, 11 collations, 159 currencies, 78 numbering systems, 418 time zones and 45 units. An unknown key throws a RangeError.
- **Locales.** Candidates were generated, not read from a list, because research has no CLDR locale list. The page tried every 2- and 3-letter language subtag (18,252). It then built language-script, language-region and language-script-region tags from the 213 script and 278 region codes that Edge's `Intl.DisplayNames` names.
  - Locales available per constructor: DateTimeFormat, DisplayNames, DurationFormat, NumberFormat and RelativeTimeFormat 470; ListFormat 458; Segmenter 634; PluralRules 223; Collator 116.
  - Variants (`ca-ES-valencia`) were not probed. `supportedLocalesOf` accepts them through their prefix.
  - Every one of the 23 requests got the same answer from `best fit` as from `lookup`.
- **Time zones.** The candidates were the 639 identifiers in the Chromium ICU revision's `zoneinfo64.txt` (tz 2026f).
  - Intl.DateTimeFormat accepts 638 of them; it rejects only `Etc/Unknown`. 175 identifiers resolve to another identifier.
  - Edge still reports the old ICU identifiers: `Europe/Kyiv` resolves to `Europe/Kiev`.
  - Intl matches identifiers case-insensitively.
  - `Emulation.setTimezoneOverride` matches case-sensitively. From no override, it rejects `america/new_york` with "Invalid timezone id". While an override is active, the same call returns no error and leaves the active zone in place.
- **Locale override.** `Emulation.setLocaleOverride` accepts a locale that has no data (`yue-Hant-HK`, `xx`). Intl then reports that locale as its default, but formats with the ICU root locale's data (`1970 M01 1, Thu`).
- **Encodings.** TextDecoder accepts all 228 standard labels except the 6 labels of the replacement encoding. Each label gives the encoding the table names. All 17 non-labels tried were rejected. Matching is case-insensitive and trims ASCII whitespace.

## ICU and tzdata versions
Page script cannot read the ICU, CLDR or tzdata version. Two pieces of evidence were collected instead:
- **Data file.** Edge's `icudtl.dat` is not Chromium's `common/icudtl.dat` at ICU `d3c612f44146`: the git blob ids differ. Compared item by item, Edge's file has 286 extra items: collation, currency, region, unit and zone display data for more locales. It lacks none of Chromium's items. The items that hold the available-locale lists are byte-identical: the root `res_index.res`, `brkitr/res_index.res` and `plurals.res`. So are the supplemental data and the time-zone data (`zoneinfo64.res`, `timezoneTypes.res`, `metaZones.res`). Only `coll/res_index.res` differs.
  - What this means for Chrome, Chromium and Brave at Chromium 159: the locale lists, supportedValuesOf answers and time zones should match Edge's, except Collator locales and collation values. This is a statement about the data files. Nothing was measured in Chrome.
- **tzdata.** Every identifier in the 2026f candidate list is accepted except `Etc/Unknown`. This is consistent with research/os/icu-versions.json (ICU 78.2, CLDR 48, tz 2026f).

## Node comparison (what lite formats with)
The Node used was v24.16.0, with ICU 78.3, CLDR 48.0 and tz 2026b.
- Node has about twice as many locales: DateTimeFormat 949 against Edge's 470. Every Edge locale is also in Node, except Segmenter's `an` and `wa`.
- Node lists 3 more currencies (SLE, XCG, ZWG) and the `phonetic` collation.
- Offsets differ for 6 zones at the fixed instants, because Node's tzdata is 2026b and Edge's is 2026f: Africa/Casablanca, Africa/El_Aaiun, America/Edmonton, America/Havana, America/Inuvik, America/Winnipeg.
- Edge keeps `CST6CDT`, `EST5EDT`, `MST7MDT` and `PST8PDT` as their own zones. Node resolves them to the city zones.

## Used by
- `packages/rules`: `locale.supported-by-icu`, `locale.zone-in-tzdata` and `settings.encoding-label` (via scripts/sync-data.mjs).
- `packages/lite`: `Intl.supportedValuesOf` and `supportedLocalesOf` (via scripts/generate-intl-data.mjs).
