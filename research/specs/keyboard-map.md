# Keyboard Map

Track R1 record group `keyboard-map` (review: draft). Machine-readable records: [`keyboard-map.json`](keyboard-map.json). Profile fields: `input.keyboardLayout`.

## Summary

IDL facts only in this pass: types, exposure and secure-context gating come from the spec IDL; value ranges are those of the IDL type. Spec prose rules for these members are left for the living-track pass (see research/notes/R1-notes.md).

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`Keyboard.getLayoutMap()`](https://wicg.github.io/keyboard-map/#dom-keyboard-getlayoutmap) | `Promise<KeyboardLayoutMap>` | Window | yes | object; promise: true; interface: KeyboardLayoutMap [idl-only] | `keyboard-map/` |
| [`KeyboardLayoutMap`](https://wicg.github.io/keyboard-map/#keyboardlayoutmap) | `KeyboardLayoutMap` | Window | no | object; interface: KeyboardLayoutMap [idl-only] | `keyboard-map/` |
| [`navigator.keyboard`](https://wicg.github.io/keyboard-lock/#dom-navigator-keyboard) | `Keyboard` | Window | yes | object; interface: Keyboard [idl-only] | `keyboard-lock/` |

## Member-level WPT files (filename or text match)

- `Keyboard.getLayoutMap()`: `keyboard-map/idlharness.https.window.js`, `keyboard-map/navigator-keyboard-map-allowed-from-cross-origin-iframe.https.html`, `keyboard-map/navigator-keyboard-map-allowed-from-iframe.https.html`, `keyboard-map/navigator-keyboard-map-blocked-from-cross-origin-iframe.https.html`, `keyboard-map/navigator-keyboard-map-blocked-from-iframe.https.html`, `keyboard-map/navigator-keyboard-map-two-parallel-requests.https.html`, +2 more
- `KeyboardLayoutMap`: `keyboard-map/idlharness.https.window.js`, `keyboard-map/navigator-keyboard-map.https.html`
- `navigator.keyboard`: `keyboard-lock/idlharness.https.window.js`, `keyboard-lock/navigator-keyboard-lock-blocked-from-cross-origin-iframe.https.html`, `keyboard-lock/navigator-keyboard-lock-blocked-from-iframe.https.html`, `keyboard-lock/navigator-keyboard-lock-two-parallel-requests.https.html`, `keyboard-lock/navigator-keyboard-lock-two-sequential-requests.https.html`, `keyboard-lock/navigator-keyboard-lock.https.html`, +1 more
