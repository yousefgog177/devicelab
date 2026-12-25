# Screen and ScreenOrientation

Track R1 record group `screen` (review: draft). Machine-readable records: [`screen.json`](screen.json). Profile fields: `display.ref`, `display.screens`, `display.orientation`.

## Summary

Screen width/height return the Web-exposed screen area and availWidth/availHeight the Web-exposed available screen area, in CSS pixels; both use the WebDriver BiDi emulated screen area when set, otherwise the output device (or viewport) area. colorDepth and pixelDepth are equal, at least 3 x the 'color' media feature, and 24 when the UA does not know or will not tell (some implementations return 32). Screen orientation angles are standardized per natural orientation (landscape-natural: landscape-primary 0, portrait-primary 90, landscape-secondary 180, portrait-secondary 270).

Sources:
- spec: https://drafts.csswg.org/cssom-view-1/#the-screen-interface (section 4.3)
- spec: https://w3c.github.io/screen-orientation/#dfn-screen-orientation-values-lists

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`screen.availHeight`](https://drafts.csswg.org/cssom-view-1/#dom-screen-availheight) | `long` | Window | no | integer; range: {"min":-2147483648,"max":2147483647}; unit: CSS px; equals: height of the Web-exposed available screen area; invariant: availHeight <= height [spec-rule] | `css/cssom-view/` |
| [`screen.availWidth`](https://drafts.csswg.org/cssom-view-1/#dom-screen-availwidth) | `long` | Window | no | integer; range: {"min":-2147483648,"max":2147483647}; unit: CSS px; equals: width of the Web-exposed available screen area; invariant: availWidth <= width [spec-rule] | `css/cssom-view/` |
| [`screen.colorDepth`](https://drafts.csswg.org/cssom-view-1/#dom-screen-colordepth) | `unsigned long` | Window | no | integer; range: {"min":0,"max":4294967295}; default: 24; invariant: colorDepth === pixelDepth; colorDepth >= 3 * (color media feature); note: some non-conforming implementations return 32 [spec-rule] | `css/cssom-view/` |
| [`screen.height`](https://drafts.csswg.org/cssom-view-1/#dom-screen-height) | `long` | Window | no | integer; range: {"min":-2147483648,"max":2147483647}; unit: CSS px; equals: height of the Web-exposed screen area; derivedFrom: display.ref [spec-rule] | `css/cssom-view/` |
| [`screen.isExtended`](https://w3c.github.io/window-management/#dom-screen-isextended) | `boolean` | Window | yes | boolean [idl-only] | `window-management/` |
| [`screen.orientation`](https://w3c.github.io/screen-orientation/#dom-screen-orientation) | `ScreenOrientation` | Window | no | object; interface: ScreenOrientation [idl-only] | `screen-orientation/` |
| [`screen.pixelDepth`](https://drafts.csswg.org/cssom-view-1/#dom-screen-pixeldepth) | `unsigned long` | Window | no | integer; range: {"min":0,"max":4294967295}; default: 24; invariant: pixelDepth === colorDepth [spec-rule] | `css/cssom-view/` |
| [`screen.width`](https://drafts.csswg.org/cssom-view-1/#dom-screen-width) | `long` | Window | no | integer; range: {"min":-2147483648,"max":2147483647}; unit: CSS px; equals: width of the Web-exposed screen area (BiDi emulated total screen area, else output device or viewport area); derivedFrom: display.ref (resolution / scale factor) [spec-rule] | `css/cssom-view/` |
| [`ScreenOrientation.angle`](https://w3c.github.io/screen-orientation/#dom-screenorientation-angle) | `unsigned short` | Window | no | integer; range: {"min":0,"max":65535}; enum: [0,90,180,270]; byNaturalOrientation: {"landscape":{"landscape-primary":0,"portrait-primary":90,"landscape-secondary":180,"portrait-secondary":270},"portrait":{"portrait-primary":0,"landscape-pri...; derivedFrom: display.orientation [spec-rule] | `screen-orientation/` |
| [`ScreenOrientation.type`](https://w3c.github.io/screen-orientation/#dom-screenorientation-type) | `OrientationType` | Window | no | enum; enum: ["portrait-primary","portrait-secondary","landscape-primary","landscape-secondary"]; enumName: OrientationType; derivedFrom: display.orientation [spec-rule] | `screen-orientation/` |

## Member-level WPT files (filename or text match)

- `screen.colorDepth`: `css/cssom-view/Screen-pixelDepth-Screen-colorDepth001.html`
- `screen.height`: `css/cssom-view/window-screen-height-immutable.html`, `css/cssom-view/window-screen-height.html`
- `screen.orientation`: `screen-orientation/active-lock.html`, `screen-orientation/event-before-promise.html`, `screen-orientation/fullscreen-interactions.html`, `screen-orientation/hidden_document.html`, `screen-orientation/idlharness.window.js`, `screen-orientation/lock-bad-argument.html`, +10 more
- `screen.pixelDepth`: `css/cssom-view/Screen-pixelDepth-Screen-colorDepth001.html`
- `screen.width`: `css/cssom-view/window-screen-width-immutable.html`, `css/cssom-view/window-screen-width.html`
- `ScreenOrientation.angle`: `screen-orientation/orientation-reading.html`
- `ScreenOrientation.type`: `screen-orientation/active-lock.html`, `screen-orientation/event-before-promise.html`, `screen-orientation/fullscreen-interactions.html`, `screen-orientation/hidden_document.html`, `screen-orientation/lock-bad-argument.html`, `screen-orientation/lock-basic.html`, +9 more
