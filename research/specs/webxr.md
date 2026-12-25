# WebXR session support

Track R1 record group `webxr` (review: draft). Machine-readable records: [`webxr.json`](webxr.json). Profile fields: `devices.xr`.

## Summary

IDL facts only in this pass: types, exposure and secure-context gating come from the spec IDL; value ranges are those of the IDL type. Spec prose rules for these members are left for the living-track pass (see research/notes/R1-notes.md).

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`navigator.xr`](https://immersive-web.github.io/webxr/#dom-navigator-xr) | `XRSystem` | Window | yes | object; interface: XRSystem [idl-only] | `webxr/` |
| [`XRSystem.isSessionSupported()`](https://immersive-web.github.io/webxr/#dom-xrsystem-issessionsupported) | `Promise<boolean>` | Window | yes | boolean; promise: true [idl-only] | `webxr/` |

## Member-level WPT files (filename or text match)

- `XRSystem.isSessionSupported()`: `webxr/ar-module/xrDevice_isSessionSupported_immersive-ar.https.html`, `webxr/xrDevice_isSessionSupported_immersive_unsupported.https.html`, `webxr/xrDevice_isSessionSupported_immersive.https.html`, `webxr/xrDevice_isSessionSupported_inline.https.html`
