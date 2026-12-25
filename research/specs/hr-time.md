# Clocks and frame timing (High Resolution Time, requestAnimationFrame)

Track R1 record group `hr-time` (review: draft). Machine-readable records: [`hr-time.json`](hr-time.json). Profile fields: `performance.clock`, `performance.refreshRate`.

## Summary

performance.now() and timeOrigin are coarsened: resolution at most 100 microseconds by default and 5 microseconds when the settings object has cross-origin isolated capability (implementations may choose coarser values and may jitter). requestAnimationFrame callbacks receive the frame timestamp of 'update the rendering', so their cadence follows the profile's refresh rate.

Sources:
- spec: https://w3c.github.io/hr-time/#dfn-coarsen-time
- spec: https://html.spec.whatwg.org/multipage/webappapis.html#update-the-rendering

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`performance.now()`](https://w3c.github.io/hr-time/#dom-performance-now) | `DOMHighResTimeStamp` | Window, Worker | no | number; unit: ms; resolution: {"default":"<= 100 microseconds granularity (coarser allowed)","crossOriginIsolated":"<= 5 microseconds granularity (coarser allowed)"}; jitterAllowed: true; derivedFrom: performance.clock [spec-rule] | `hr-time/` |
| [`performance.timeOrigin`](https://w3c.github.io/hr-time/#dom-performance-timeorigin) | `DOMHighResTimeStamp` | Window, Worker | no | number; unit: ms since Unix epoch; coarsened: true [spec-rule] | `hr-time/` |
| [`window.requestAnimationFrame()`](https://html.spec.whatwg.org/multipage/imagebitmap-and-animations.html#dom-animationframeprovider-requestanimationframe) | `unsigned long` | Window | no | integer; range: {"min":0,"max":4294967295} [idl-only] | `hr-time/` `html/dom/` `html/webappapis/animation-frames/` |

## Member-level WPT files (filename or text match)

- `performance.now()`: `hr-time/audioworklet-cross-origin-isolated.https.html`, `hr-time/audioworklet-timing-attack.https.html`, `hr-time/audioworklet.https.html`, `hr-time/basic.any.js`, `hr-time/cross-origin-isolated-audioworklet-timing-attack.https.html`, `hr-time/cross-origin-isolated-timing-attack-frames.https.html`, +9 more
- `performance.timeOrigin`: `hr-time/audioworklet.https.html`, `hr-time/clamped-time-origin-isolated.https.html`, `hr-time/clamped-time-origin.html`, `hr-time/navigation-start-post-before-unload.html`, `hr-time/performance-tojson.html`, `hr-time/timeOrigin.html`, +1 more
- `window.requestAnimationFrame()`: `hr-time/raf-coarsened-time.https.html`, `html/webappapis/animation-frames/callback-cross-realm-report-exception.html`, `html/webappapis/animation-frames/callback-exception.html`, `html/webappapis/animation-frames/callback-handle.html`, `html/webappapis/animation-frames/callback-invoked.html`, `html/webappapis/animation-frames/callback-multicalls.html`, +7 more
