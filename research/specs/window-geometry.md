# Window geometry and the visual viewport (CSSOM View)

Track R1 record group `window-geometry` (review: draft). Machine-readable records: [`window-geometry.json`](window-geometry.json). Profile fields: `display.ref`, `display.viewport`, `browser.settings.zoom`.

## Summary

devicePixelRatio is the CSS pixel size at the current page zoom divided by the device pixel size (1 with no output device), so it combines display scale and browser zoom. innerWidth/innerHeight are the viewport size including rendered scroll bars; outerWidth/outerHeight the client window size; screenX/screenLeft and screenY/screenTop the window position relative to the Web-exposed screen area, all in CSS pixels.

Sources:
- spec: https://drafts.csswg.org/cssom-view-1/#extensions-to-the-window-interface (section 4)

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`VisualViewport.height`](https://drafts.csswg.org/cssom-view-1/#dom-visualviewport-height) | `double` | Window | no | number [idl-only] | `css/cssom-view/` |
| [`VisualViewport.offsetLeft`](https://drafts.csswg.org/cssom-view-1/#dom-visualviewport-offsetleft) | `double` | Window | no | number [idl-only] | `css/cssom-view/` |
| [`VisualViewport.offsetTop`](https://drafts.csswg.org/cssom-view-1/#dom-visualviewport-offsettop) | `double` | Window | no | number [idl-only] | `css/cssom-view/` |
| [`VisualViewport.pageLeft`](https://drafts.csswg.org/cssom-view-1/#dom-visualviewport-pageleft) | `double` | Window | no | number [idl-only] | `css/cssom-view/` |
| [`VisualViewport.pageTop`](https://drafts.csswg.org/cssom-view-1/#dom-visualviewport-pagetop) | `double` | Window | no | number [idl-only] | `css/cssom-view/` |
| [`VisualViewport.scale`](https://drafts.csswg.org/cssom-view-1/#dom-visualviewport-scale) | `double` | Window | no | number [idl-only] | `css/cssom-view/` |
| [`VisualViewport.width`](https://drafts.csswg.org/cssom-view-1/#dom-visualviewport-width) | `double` | Window | no | number [idl-only] | `css/cssom-view/` |
| [`window.devicePixelRatio`](https://drafts.csswg.org/cssom-view-1/#dom-window-devicepixelratio) | `double` | Window | no | number; algorithm: CSS pixel size at current page zoom / device pixel size; 1 if no output device; equals: display scale factor x browser zoom; derivedFrom: display.ref (scale), browser.settings.zoom [spec-rule] | `css/cssom-view/` |
| [`window.innerHeight`](https://drafts.csswg.org/cssom-view-1/#dom-window-innerheight) | `long` | Window | no | integer; range: {"min":-2147483648,"max":2147483647}; unit: CSS px; equals: viewport height including rendered scroll bar, 0 if no viewport; derivedFrom: display.viewport.height [spec-rule] | `css/cssom-view/` |
| [`window.innerWidth`](https://drafts.csswg.org/cssom-view-1/#dom-window-innerwidth) | `long` | Window | no | integer; range: {"min":-2147483648,"max":2147483647}; unit: CSS px; equals: viewport width including rendered scroll bar, 0 if no viewport; derivedFrom: display.viewport.width [spec-rule] | `css/cssom-view/` |
| [`window.outerHeight`](https://drafts.csswg.org/cssom-view-1/#dom-window-outerheight) | `long` | Window | no | integer; range: {"min":-2147483648,"max":2147483647}; unit: CSS px; equals: client window height, 0 if none [spec-rule] | `css/cssom-view/` |
| [`window.outerWidth`](https://drafts.csswg.org/cssom-view-1/#dom-window-outerwidth) | `long` | Window | no | integer; range: {"min":-2147483648,"max":2147483647}; unit: CSS px; equals: client window width, 0 if none; invariant: outerWidth >= innerWidth for a normal window [spec-rule] | `css/cssom-view/` |
| [`window.screenLeft`](https://drafts.csswg.org/cssom-view-1/#dom-window-screenleft) | `long` | Window | no | integer; range: {"min":-2147483648,"max":2147483647}; invariant: screenLeft === screenX [spec-rule] | `css/cssom-view/` |
| [`window.screenTop`](https://drafts.csswg.org/cssom-view-1/#dom-window-screentop) | `long` | Window | no | integer; range: {"min":-2147483648,"max":2147483647}; invariant: screenTop === screenY [spec-rule] | `css/cssom-view/` |
| [`window.screenX`](https://drafts.csswg.org/cssom-view-1/#dom-window-screenx) | `long` | Window | no | integer; range: {"min":-2147483648,"max":2147483647}; unit: CSS px; equals: x of the client window's left edge relative to the Web-exposed screen area origin; alias: window.screenLeft [spec-rule] | `css/cssom-view/` |
| [`window.screenY`](https://drafts.csswg.org/cssom-view-1/#dom-window-screeny) | `long` | Window | no | integer; range: {"min":-2147483648,"max":2147483647}; unit: CSS px; equals: y of the client window's top edge relative to the Web-exposed screen area origin; alias: window.screenTop [spec-rule] | `css/cssom-view/` |
| [`window.visualViewport`](https://drafts.csswg.org/cssom-view-1/#dom-window-visualviewport) | `VisualViewport?` | Window | no | object?; interface: VisualViewport [idl-only] | `css/cssom-view/` |

## Member-level WPT files (filename or text match)

- `VisualViewport.offsetLeft`: `css/cssom-view/offsetTop-offsetLeft-nested-offsetParents.html`, `css/cssom-view/offsetTop-offsetLeft-with-zoom.html`
- `VisualViewport.offsetTop`: `css/cssom-view/offsetTop-offsetLeft-nested-offsetParents.html`, `css/cssom-view/offsetTop-offsetLeft-with-zoom.html`, `css/cssom-view/offsetTopLeft-border-box.html`, `css/cssom-view/offsetTopLeft-empty-inline-offset.html`, `css/cssom-view/offsetTopLeft-empty-inline.html`, `css/cssom-view/offsetTopLeft-inline-offsetParent.html`, +5 more
- `window.devicePixelRatio`: `css/cssom-view/devicePixelRatio-undisplayed-iframe.tentative.html`
- `window.screenLeft`: `css/cssom-view/screenLeftTop.html`
