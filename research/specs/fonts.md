# Font availability: FontFaceSet.check() and Local Font Access

Track R1 record group `fonts` (review: draft). Machine-readable records: [`fonts.json`](fonts.json). Profile fields: `fonts.ref`, `fonts.addOns`, `fonts.extra`.

## Summary

IDL facts only in this pass: types, exposure and secure-context gating come from the spec IDL; value ranges are those of the IDL type. Spec prose rules for these members are left for the living-track pass (see research/notes/R1-notes.md).

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`FontData.blob()`](https://wicg.github.io/local-font-access/#dom-fontdata-blob) | `Promise<Blob>` | Window | no | object; promise: true; interface: Blob [idl-only] | `font-access/` |
| [`FontData.family`](https://wicg.github.io/local-font-access/#dom-fontdata-family) | `USVString` | Window | no | string [idl-only] | `font-access/` |
| [`FontData.fullName`](https://wicg.github.io/local-font-access/#dom-fontdata-fullname) | `USVString` | Window | no | string [idl-only] | `font-access/` |
| [`FontData.postscriptName`](https://wicg.github.io/local-font-access/#dom-fontdata-postscriptname) | `USVString` | Window | no | string [idl-only] | `font-access/` |
| [`FontData.style`](https://wicg.github.io/local-font-access/#dom-fontdata-style) | `USVString` | Window | no | string [idl-only] | `font-access/` |
| [`FontFaceSet.check()`](https://drafts.csswg.org/css-font-loading-3/#dom-fontfaceset-check) | `boolean` | Window, Worker | no | boolean [idl-only] | `css/css-font-loading/` |
| [`FontFaceSet.load()`](https://drafts.csswg.org/css-font-loading-3/#dom-fontfaceset-load) | `Promise<sequence<FontFace>>` | Window, Worker | no | array; promise: true; items: FontFace [idl-only] | `css/css-font-loading/` |
| [`FontFaceSet.status`](https://drafts.csswg.org/css-font-loading-3/#dom-fontfaceset-status) | `FontFaceSetLoadStatus` | Window, Worker | no | enum; enum: ["loading","loaded"]; enumName: FontFaceSetLoadStatus [idl-enum] | `css/css-font-loading/` |
| [`window.queryLocalFonts()`](https://wicg.github.io/local-font-access/#dom-window-querylocalfonts) | `Promise<sequence<FontData>>` | Window | yes | array; promise: true; items: FontData [idl-only] | `font-access/` |

## Member-level WPT files (filename or text match)

- `FontData.blob()`: `font-access/font_access_blob.tentative.https.window.js`, `font-access/font_access_detached_iframe.tentative.https.window.js`
- `FontData.family`: `font-access/font_access_basic.tentative.https.window.js`
- `FontData.fullName`: `font-access/font_access_basic.tentative.https.window.js`
- `FontData.postscriptName`: `font-access/font_access_basic.tentative.https.window.js`, `font-access/font_access_blob.tentative.https.window.js`, `font-access/font_access_query_select.tentative.https.window.js`, `font-access/font_access_sorted.tentative.https.window.js`
- `FontData.style`: `font-access/font_access_basic.tentative.https.window.js`
- `FontFaceSet.check()`: `css/css-font-loading/fontfaceset-check-error-status.html`
- `FontFaceSet.load()`: `css/css-font-loading/fontfaceset-load-css-connected.html`, `css/css-font-loading/fontfaceset-load-css-wide-keywords.html`, `css/css-font-loading/fontfaceset-load-var.html`, `css/css-font-loading/fontfaceset-loading-worker-crash.html`, `css/css-font-loading/fontfaceset-loadingdone-css-connected.html`, `css/css-font-loading/fontfaceset-loadingdone-event.html`, +3 more
- `FontFaceSet.status`: `css/css-font-loading/fontfaceset-check-error-status.html`
- `window.queryLocalFonts()`: `font-access/font_access_basic.tentative.https.window.js`, `font-access/font_access_blob.tentative.https.window.js`, `font-access/font_access_detached_iframe.tentative.https.window.js`, `font-access/font_access_permission.tentative.https.window.js`, `font-access/font_access_query_select.tentative.https.window.js`, `font-access/font_access_sorted.tentative.https.window.js`, +3 more
