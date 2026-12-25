# Locale and time zone as seen from ECMAScript (Intl and Date)

Track R1 record group `intl-locale-timezone` (review: draft). Machine-readable records: [`intl-locale-timezone.json`](intl-locale-timezone.json). Profile fields: `locale`, `timezone`, `locale.regional`.

## Summary

Intl.DateTimeFormat's timeZone option defaults to SystemTimeZoneIdentifier(), the host environment's current time zone (an IANA primary identifier or an offset string), which resolvedOptions().timeZone then reports; Date.prototype.getTimezoneOffset() returns (t - LocalTime(t)) / msPerMinute, i.e. minutes west of UTC for the same host zone. The profile's timezone must therefore be a primary identifier in the browser's tzdata. Tests live in test262, not WPT.

Sources:
- spec: https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-systemtimezoneidentifier (section 21.4.1.24)
- spec: https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-date.prototype.gettimezoneoffset (section 21.4.4.11)
- spec: https://tc39.es/ecma402/#sec-createdatetimeformat

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`Date.prototype.getTimezoneOffset()`](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-date.prototype.gettimezoneoffset) | `` | * | no | number; note: not an IDL member; see curated rules; algorithm: (tv - LocalTime(tv)) / msPerMinute; NaN for an invalid date; unit: minutes, positive west of UTC; derivedFrom: timezone [spec-rule] | other: `tc39/test262:test/built-ins/Date/prototype/getTimezoneOffset/name.js` |
| [`Date.prototype.toString()`](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-date.prototype.tostring) | `` | * | no | string; note: not an IDL member; see curated rules; algorithm: DateString + ' ' + TimeString + TimeZoneString; TimeZoneString = UTC offset of SystemTimeZoneIdentifier() at tv ('+hhmm' or '-hhmm') followed by an optional ...; derivedFrom: timezone, locale (zone name) [spec-rule] | other: `tc39/test262:test/built-ins/Date/prototype/toString/name.js` |
| [`Intl.DateTimeFormat.prototype.resolvedOptions()`](https://tc39.es/ecma402/#sec-intl.datetimeformat.prototype.resolvedoptions) | `` | * | no | object; note: not an IDL member; see curated rules; fields: {"timeZone":"SystemTimeZoneIdentifier() when no timeZone option is given","locale":"best available locale for the requested/default locale"}; derivedFrom: timezone, locale, locale.regional [spec-rule] | other: `tc39/test262:test/intl402/DateTimeFormat/prototype/resolvedOptions/name.js` |
| [`Intl.DateTimeFormat()`](https://tc39.es/ecma402/#sec-intl-datetimeformat-constructor) | `` | * | no | object; note: not an IDL member; see curated rules; defaults: {"timeZone":"SystemTimeZoneIdentifier()","locale":"default locale negotiated from the host"}; derivedFrom: timezone, locale [spec-rule] | other: `tc39/test262:test/intl402/DateTimeFormat/name.js` |
| [`Intl.Locale.prototype.getHourCycles()`](https://tc39.es/proposal-intl-locale-info/#sec-Intl.Locale.prototype.getHourCycles) | `` | * | no | array; note: not an IDL member; see curated rules; items: hour cycle strings (h11, h12, h23, h24); algorithm: HourCyclesOfLocale(loc); derivedFrom: locale, locale.regional.hourCycle [spec-rule] | other: `tc39/test262:test/intl402/Locale/prototype/getHourCycles/name.js` |
| [`Intl.Locale.prototype.getWeekInfo()`](https://tc39.es/proposal-intl-locale-info/#sec-Intl.Locale.prototype.getWeekInfo) | `` | * | no | object; note: Stage 3 proposal (Intl Locale Info); values come from CLDR week data for the locale or its -u-fw- extension; fields: ["firstDay","weekend","minimalDays"]; derivedFrom: locale, locale.regional.firstDayOfWeek [spec-rule] | other: `tc39/test262:test/intl402/Locale/prototype/getWeekInfo/name.js` |
| [`Intl.supportedValuesOf()`](https://tc39.es/ecma402/#sec-intl.supportedvaluesof) | `` | * | no | array; note: for key 'timeZone' lists the available primary time zone identifiers of the implementation's tzdata; the profile timezone must be one of them; derivedFrom: browser.engine.tzdata [spec-rule] | other: `tc39/test262:test/intl402/Intl/supportedValuesOf/name.js` |
