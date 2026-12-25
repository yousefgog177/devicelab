# Gamepad

Track R1 record group `gamepad` (review: draft). Machine-readable records: [`gamepad.json`](gamepad.json). Profile fields: `devices.gamepads`.

## Summary

IDL facts only in this pass: types, exposure and secure-context gating come from the spec IDL; value ranges are those of the IDL type. Spec prose rules for these members are left for the living-track pass (see research/notes/R1-notes.md).

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`Gamepad.axes`](https://w3c.github.io/gamepad/#dom-gamepad-axes) | `FrozenArray<double>` | Window | no | array; items: double [idl-only] | `gamepad/` |
| [`Gamepad.buttons`](https://w3c.github.io/gamepad/#dom-gamepad-buttons) | `FrozenArray<GamepadButton>` | Window | no | array; items: GamepadButton [idl-only] | `gamepad/` |
| [`Gamepad.connected`](https://w3c.github.io/gamepad/#dom-gamepad-connected) | `boolean` | Window | no | boolean [idl-only] | `gamepad/` |
| [`Gamepad.id`](https://w3c.github.io/gamepad/#dom-gamepad-id) | `DOMString` | Window | no | string [idl-only] | `gamepad/` |
| [`Gamepad.index`](https://w3c.github.io/gamepad/#dom-gamepad-index) | `long` | Window | no | integer; range: {"min":-2147483648,"max":2147483647} [idl-only] | `gamepad/` |
| [`Gamepad.mapping`](https://w3c.github.io/gamepad/#dom-gamepad-mapping) | `GamepadMappingType` | Window | no | enum; enum: ["","standard","xr-standard"]; enumName: GamepadMappingType [idl-enum] | `gamepad/` |
| [`Gamepad.timestamp`](https://w3c.github.io/gamepad/#dom-gamepad-timestamp) | `DOMHighResTimeStamp` | Window | no | number [idl-only] | `gamepad/` |
| [`Gamepad.touches`](https://w3c.github.io/gamepad/#dom-gamepad-touches) | `FrozenArray<GamepadTouch>` | Window | no | array; items: GamepadTouch [idl-only] | `gamepad/` |
| [`Gamepad.vibrationActuator`](https://w3c.github.io/gamepad/#dom-gamepad-vibrationactuator) | `GamepadHapticActuator` | Window | no | object; interface: GamepadHapticActuator [idl-only] | `gamepad/` |
| [`navigator.getGamepads()`](https://w3c.github.io/gamepad/#dom-navigator-getgamepads) | `sequence<Gamepad?>` | Window | no | array; items: Gamepad? [idl-only] | `gamepad/` |

## Member-level WPT files (filename or text match)

- `Gamepad.buttons`: `gamepad/gamepad-grants-user-activation-manual.tentative.html`, `gamepad/idlharness-manual.html`, `gamepad/timestamp-manual.html`
- `Gamepad.connected`: `gamepad/events-manual.html`, `gamepad/gamepad-dual-rumble-effect-manual.https.html`, `gamepad/gamepad-grants-user-activation-manual.tentative.html`, `gamepad/gamepad-trigger-rumble-effect-manual.https.html`, `gamepad/timestamp-manual.html`
- `Gamepad.id`: `gamepad/events-manual.html`, `gamepad/gamepad-dual-rumble-effect-manual.https.html`, `gamepad/gamepad-grants-user-activation-manual.tentative.html`, `gamepad/gamepad-trigger-rumble-effect-manual.https.html`, `gamepad/getgamepads-polling-manual.html`, `gamepad/idlharness-manual.html`, +1 more
- `Gamepad.index`: `gamepad/events-manual.html`, `gamepad/gamepad-dual-rumble-effect-manual.https.html`, `gamepad/gamepad-grants-user-activation-manual.tentative.html`, `gamepad/gamepad-trigger-rumble-effect-manual.https.html`, `gamepad/timestamp-manual.html`
- `Gamepad.timestamp`: `gamepad/timestamp-manual.html`
- `Gamepad.vibrationActuator`: `gamepad/gamepad-dual-rumble-effect-manual.https.html`, `gamepad/gamepad-trigger-rumble-effect-manual.https.html`
- `navigator.getGamepads()`: `gamepad/gamepad-default-permissions-policy.https.sub.html`, `gamepad/gamepad-dual-rumble-effect-manual.https.html`, `gamepad/gamepad-grants-user-activation-manual.tentative.html`, `gamepad/gamepad-trigger-rumble-effect-manual.https.html`, `gamepad/getgamepads-polling-manual.html`, `gamepad/not-fully-active.html`, +1 more
