# Window Management (multi-screen)

Track R1 record group `window-management` (review: draft). Machine-readable records: [`window-management.json`](window-management.json). Profile fields: `display.screens`.

## Summary

IDL facts only in this pass: types, exposure and secure-context gating come from the spec IDL; value ranges are those of the IDL type. Spec prose rules for these members are left for the living-track pass (see research/notes/R1-notes.md).

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`ScreenDetailed.availLeft`](https://w3c.github.io/window-management/#dom-screendetailed-availleft) | `long` | Window | yes | integer; range: {"min":-2147483648,"max":2147483647} [idl-only] | `window-management/` |
| [`ScreenDetailed.availTop`](https://w3c.github.io/window-management/#dom-screendetailed-availtop) | `long` | Window | yes | integer; range: {"min":-2147483648,"max":2147483647} [idl-only] | `window-management/` |
| [`ScreenDetailed.devicePixelRatio`](https://w3c.github.io/window-management/#dom-screendetailed-devicepixelratio) | `float` | Window | yes | number [idl-only] | `window-management/` |
| [`ScreenDetailed.isInternal`](https://w3c.github.io/window-management/#dom-screendetailed-isinternal) | `boolean` | Window | yes | boolean [idl-only] | `window-management/` |
| [`ScreenDetailed.isPrimary`](https://w3c.github.io/window-management/#dom-screendetailed-isprimary) | `boolean` | Window | yes | boolean [idl-only] | `window-management/` |
| [`ScreenDetailed.label`](https://w3c.github.io/window-management/#dom-screendetailed-label) | `DOMString` | Window | yes | string [idl-only] | `window-management/` |
| [`ScreenDetailed.left`](https://w3c.github.io/window-management/#dom-screendetailed-left) | `long` | Window | yes | integer; range: {"min":-2147483648,"max":2147483647} [idl-only] | `window-management/` |
| [`ScreenDetailed.top`](https://w3c.github.io/window-management/#dom-screendetailed-top) | `long` | Window | yes | integer; range: {"min":-2147483648,"max":2147483647} [idl-only] | `window-management/` |
| [`ScreenDetails.currentScreen`](https://w3c.github.io/window-management/#dom-screendetails-currentscreen) | `ScreenDetailed` | Window | yes | object; interface: ScreenDetailed [idl-only] | `window-management/` |
| [`ScreenDetails.screens`](https://w3c.github.io/window-management/#dom-screendetails-screens) | `FrozenArray<ScreenDetailed>` | Window | yes | array; items: ScreenDetailed [idl-only] | `window-management/` |
| [`window.getScreenDetails()`](https://w3c.github.io/window-management/#dom-window-getscreendetails) | `Promise<ScreenDetails>` | Window | yes | object; promise: true; interface: ScreenDetails [idl-only] | `window-management/` |

## Member-level WPT files (filename or text match)

- `ScreenDetailed.label`: `window-management/multi-screen-fullscreen-companion.tentative.https.html`, `window-management/multi-screen-fullscreen-enter.tentative.https.html`, `window-management/multi-screen-fullscreen-move.tentative.https.html`, `window-management/multi-screen-window-open.tentative.https.html`
- `ScreenDetailed.top`: `window-management/always-on-top-iframe-and-navigation.tentative.https.window.js`, `window-management/always-on-top.tentative.https.window.js`
- `ScreenDetails.currentScreen`: `window-management/multi-screen-fullscreen-companion.tentative.https.html`, `window-management/multi-screen-fullscreen-enter.tentative.https.html`, `window-management/multi-screen-fullscreen-move.tentative.https.html`
- `ScreenDetails.screens`: `window-management/multi-screen-fullscreen-companion.tentative.https.html`, `window-management/multi-screen-fullscreen-enter.tentative.https.html`, `window-management/multi-screen-fullscreen-move.tentative.https.html`, `window-management/multi-screen-window-open.tentative.https.html`
