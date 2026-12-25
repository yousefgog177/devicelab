# Geolocation

Track R1 record group `geolocation` (review: draft). Machine-readable records: [`geolocation.json`](geolocation.json). Profile fields: `devices.geolocation`, `permissions`.

## Summary

IDL facts only in this pass: types, exposure and secure-context gating come from the spec IDL; value ranges are those of the IDL type. Spec prose rules for these members are left for the living-track pass (see research/notes/R1-notes.md).

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`Geolocation.clearWatch()`](https://w3c.github.io/geolocation/#dom-geolocation-clearwatch) | `undefined` | Window | no | undefined [idl-only] | `geolocation/` |
| [`Geolocation.getCurrentPosition()`](https://w3c.github.io/geolocation/#dom-geolocation-getcurrentposition) | `undefined` | Window | no | undefined [idl-only] | `geolocation/` |
| [`Geolocation.watchPosition()`](https://w3c.github.io/geolocation/#dom-geolocation-watchposition) | `long` | Window | no | integer; range: {"min":-2147483648,"max":2147483647} [idl-only] | `geolocation/` |
| [`GeolocationCoordinates.accuracy`](https://w3c.github.io/geolocation/#dom-geolocationcoordinates-accuracy) | `double` | Window | yes | number [idl-only] | `geolocation/` |
| [`GeolocationCoordinates.altitude`](https://w3c.github.io/geolocation/#dom-geolocationcoordinates-altitude) | `double?` | Window | yes | number? [idl-only] | `geolocation/` |
| [`GeolocationCoordinates.altitudeAccuracy`](https://w3c.github.io/geolocation/#dom-geolocationcoordinates-altitudeaccuracy) | `double?` | Window | yes | number? [idl-only] | `geolocation/` |
| [`GeolocationCoordinates.heading`](https://w3c.github.io/geolocation/#dom-geolocationcoordinates-heading) | `double?` | Window | yes | number? [idl-only] | `geolocation/` |
| [`GeolocationCoordinates.latitude`](https://w3c.github.io/geolocation/#dom-geolocationcoordinates-latitude) | `double` | Window | yes | number [idl-only] | `geolocation/` |
| [`GeolocationCoordinates.longitude`](https://w3c.github.io/geolocation/#dom-geolocationcoordinates-longitude) | `double` | Window | yes | number [idl-only] | `geolocation/` |
| [`GeolocationCoordinates.speed`](https://w3c.github.io/geolocation/#dom-geolocationcoordinates-speed) | `double?` | Window | yes | number? [idl-only] | `geolocation/` |
| [`GeolocationCoordinates.toJSON()`](https://w3c.github.io/geolocation/#dom-geolocationcoordinates-tojson) | `object` | Window | yes | object; interface: object [idl-only] | `geolocation/` |
| [`navigator.geolocation`](https://w3c.github.io/geolocation/#dom-navigator-geolocation) | `Geolocation` | Window | no | object; interface: Geolocation [idl-only] | `geolocation/` |

## Member-level WPT files (filename or text match)

- `Geolocation.clearWatch()`: `geolocation/clearWatch_TypeError.https.html`, `geolocation/non-fully-active.https.html`, `geolocation/PositionOptions.https.html`, `geolocation/watchPosition_permission_deny.https.html`, `geolocation/watchPosition-accuracyMode.https.html`, `geolocation/watchposition-timeout.https.window.js`
- `Geolocation.getCurrentPosition()`: `geolocation/disabled-by-permissions-policy.https.sub.html`, `geolocation/enabled-by-permissions-policy.https.sub.html`, `geolocation/enabled-on-self-origin-by-permissions-policy.https.sub.html`, `geolocation/getCurrentPosition_permission_deny.https.html`, `geolocation/getCurrentPosition_TypeError.https.html`, `geolocation/getCurrentPosition-accuracyMode-cache.https.html`, +9 more
- `Geolocation.watchPosition()`: `geolocation/disabled-by-permissions-policy.https.sub.html`, `geolocation/non-fully-active.https.html`, `geolocation/non-secure-contexts.http.html`, `geolocation/PositionOptions.https.html`, `geolocation/watchPosition_permission_deny.https.html`, `geolocation/watchPosition_TypeError.https.html`, +2 more
- `GeolocationCoordinates.accuracy`: `geolocation/enabled-by-permission-policy-attribute-redirect-on-load.https.sub.html`, `geolocation/enabled-by-permissions-policy.https.sub.html`, `geolocation/enabled-on-self-origin-by-permissions-policy.https.sub.html`, `geolocation/getCurrentPosition-accuracyMode-cache.https.html`, `geolocation/getCurrentPosition-accuracyMode.https.html`, `geolocation/getCurrentPosition-success.https.html`, +4 more
- `GeolocationCoordinates.altitude`: `geolocation/enabled-by-permission-policy-attribute-redirect-on-load.https.sub.html`, `geolocation/getCurrentPosition-accuracyMode-cache.https.html`, `geolocation/getCurrentPosition-accuracyMode.https.html`, `geolocation/watchPosition-accuracyMode.https.html`
- `GeolocationCoordinates.altitudeAccuracy`: `geolocation/enabled-by-permission-policy-attribute-redirect-on-load.https.sub.html`, `geolocation/getCurrentPosition-accuracyMode-cache.https.html`, `geolocation/getCurrentPosition-accuracyMode.https.html`, `geolocation/watchPosition-accuracyMode.https.html`
- `GeolocationCoordinates.heading`: `geolocation/enabled-by-permission-policy-attribute-redirect-on-load.https.sub.html`, `geolocation/getCurrentPosition-accuracyMode-cache.https.html`, `geolocation/getCurrentPosition-accuracyMode.https.html`, `geolocation/heading-stationary.https.html`, `geolocation/watchPosition-accuracyMode.https.html`
- `GeolocationCoordinates.latitude`: `geolocation/enabled-by-permission-policy-attribute-redirect-on-load.https.sub.html`, `geolocation/enabled-by-permissions-policy.https.sub.html`, `geolocation/enabled-on-self-origin-by-permissions-policy.https.sub.html`, `geolocation/getCurrentPosition-accuracyMode-cache.https.html`, `geolocation/getCurrentPosition-accuracyMode.https.html`, `geolocation/getCurrentPosition-success.https.html`, +4 more
- `GeolocationCoordinates.longitude`: `geolocation/enabled-by-permission-policy-attribute-redirect-on-load.https.sub.html`, `geolocation/enabled-by-permissions-policy.https.sub.html`, `geolocation/enabled-on-self-origin-by-permissions-policy.https.sub.html`, `geolocation/getCurrentPosition-accuracyMode-cache.https.html`, `geolocation/getCurrentPosition-accuracyMode.https.html`, `geolocation/getCurrentPosition-success.https.html`, +4 more
- `GeolocationCoordinates.speed`: `geolocation/enabled-by-permission-policy-attribute-redirect-on-load.https.sub.html`, `geolocation/getCurrentPosition-accuracyMode-cache.https.html`, `geolocation/getCurrentPosition-accuracyMode.https.html`, `geolocation/heading-stationary.https.html`, `geolocation/watchPosition-accuracyMode.https.html`
- `GeolocationCoordinates.toJSON()`: `geolocation/getCurrentPosition-accuracyMode.https.html`, `geolocation/getCurrentPosition-success.https.html`, `geolocation/tojson.https.window.js`
- `navigator.geolocation`: `geolocation/clearWatch_TypeError.https.html`, `geolocation/disabled-by-permissions-policy.https.sub.html`, `geolocation/enabled-by-permission-policy-attribute-redirect-on-load.https.sub.html`, `geolocation/enabled-by-permission-policy-attribute.https.sub.html`, `geolocation/enabled-by-permissions-policy.https.sub.html`, `geolocation/enabled-on-self-origin-by-permissions-policy.https.sub.html`, +18 more
