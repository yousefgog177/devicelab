# navigator.hardwareConcurrency

Track R1 record group `hardware-concurrency` (review: draft). Machine-readable records: [`hardware-concurrency.json`](hardware-concurrency.json). Profile fields: `cpu.hardwareConcurrency`, `cpu.ref`.

## Summary

HTML defines navigator.hardwareConcurrency on Navigator and WorkerNavigator (NavigatorConcurrentHardware mixin), not gated on secure contexts. The getter returns a number between 1 and the number of logical processors potentially available to the user agent, 1 if unknown; UAs may report fewer to reflect UA limits or to reduce fingerprinting. The profile field cpu.hardwareConcurrency (1-256) therefore must satisfy 1 <= value <= cpu threads.

Sources:
- spec: https://html.spec.whatwg.org/multipage/workers.html#navigator.hardwareconcurrency (section 10.2.7)

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`navigator.hardwareConcurrency`](https://html.spec.whatwg.org/multipage/workers.html#dom-navigator-hardwareconcurrency) | `unsigned long long` | Window, Worker | no | integer; range: {"min":1,"max":"logical processors available to the UA"}; fallback: 1; derivedFrom: cpu.hardwareConcurrency; uaMayLower: true [spec-rule] | `html/dom/` `workers/` |

## Member-level WPT files (filename or text match)

- `navigator.hardwareConcurrency`: `workers/WorkerNavigator-hardware-concurrency.any.js`
