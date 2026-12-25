# Touch and pointer capability (maxTouchPoints, touch event exposure)

Track R1 record group `touch-pointer` (review: draft). Machine-readable records: [`touch-pointer.json`](touch-pointer.json). Profile fields: `input.touch`, `input.pointer`, `input.pen`.

## Summary

navigator.maxTouchPoints returns the WebDriver BiDi emulated max touch points when set, otherwise the maximum number of simultaneous touch contacts supported by the device (the maximum across digitizers; 0 without touch). Touch event handler attributes (ontouchstart etc.) and TouchEvent are defined by Touch Events; whether a UA exposes them without a touch screen is a browser difference (R2).

Sources:
- spec: https://w3c.github.io/pointerevents/#extensions-to-the-navigator-interface

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`navigator.maxTouchPoints`](https://w3c.github.io/pointerevents/#dom-navigator-maxtouchpoints) | `long` | Window | no | integer; range: {"min":0,"max":2147483647}; equals: BiDi emulated max touch points if set, else max simultaneous touch contacts (max over digitizers); derivedFrom: input.touch [spec-rule] | `pointerevents/` |
| [`TouchEvent`](https://w3c.github.io/touch-events/#dom-touchevent) | `TouchEvent` | Window | no | object; interface: TouchEvent [idl-only] | `touch-events/` |
| [`window.ontouchstart`](https://w3c.github.io/touch-events/#dom-globaleventhandlers-ontouchstart) | `EventHandler` | Window | no | object; interface: EventHandlerNonNull [idl-only] | `touch-events/` |

## Member-level WPT files (filename or text match)

- `TouchEvent`: `touch-events/expose-legacy-touch-event-apis.html`, `touch-events/historical.html`, `touch-events/idlharness.window.js`, `touch-events/multi-touch-interfaces.html`, `touch-events/single-touch.html`, `touch-events/touch-retargeting-dom-mutation.html`, +2 more
- `window.ontouchstart`: `touch-events/expose-legacy-touch-event-apis.html`, `touch-events/touch-globaleventhandler-interface.html`, `touch-events/touch-touchevent-constructor.html`
