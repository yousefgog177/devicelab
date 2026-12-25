# Battery Status API

Track R1 record group `battery` (review: draft). Machine-readable records: [`battery.json`](battery.json). Profile fields: `devices.battery`.

## Summary

BatteryManager starts as charging=true, chargingTime=0, dischargingTime=+Infinity, level=1.0. level is 0..1 (1.0 when full, unknown or no battery); chargingTime is 0 when full or no battery and +Infinity when discharging or unknown; dischargingTime is +Infinity when charging, unknown or no battery; charging is false only while discharging. navigator.getBattery() is [SecureContext].

Sources:
- spec: https://w3c.github.io/battery/#internal-slots

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`BatteryManager.charging`](https://w3c.github.io/battery/#dom-batterymanager-charging) | `boolean` | Window | yes | boolean; initial: true; falseOnlyWhen: discharging; derivedFrom: devices.battery.charging [spec-rule] | `battery-status/` |
| [`BatteryManager.chargingTime`](https://w3c.github.io/battery/#dom-batterymanager-chargingtime) | `unrestricted double` | Window | yes | number; unit: s; initial: 0; zeroWhen: full or no battery; infinityWhen: discharging or unknown [spec-rule] | `battery-status/` |
| [`BatteryManager.dischargingTime`](https://w3c.github.io/battery/#dom-batterymanager-dischargingtime) | `unrestricted double` | Window | yes | number; unit: s; initial: Infinity; infinityWhen: charging, unknown or no battery; derivedFrom: devices.battery.dischargingTime [spec-rule] | `battery-status/` |
| [`BatteryManager.level`](https://w3c.github.io/battery/#dom-batterymanager-level) | `double` | Window | yes | number; range: {"min":0,"max":1}; initial: 1; noBatteryOrUnknown: 1; derivedFrom: devices.battery.level [spec-rule] | `battery-status/` |
| [`navigator.getBattery()`](https://w3c.github.io/battery/#dom-navigator-getbattery) | `Promise<BatteryManager>` | Window | yes | object; promise: true; interface: BatteryManager [idl-only] | `battery-status/` |

## Member-level WPT files (filename or text match)

- `BatteryManager.charging`: `battery-status/api-defined.https.html`, `battery-status/battery-charging-manual.https.html`, `battery-status/battery-discharging-manual.https.html`, `battery-status/battery-full-manual.https.html`, `battery-status/battery-plugging-in-manual.https.html`, `battery-status/battery-unplugging-manual.https.html`
- `BatteryManager.chargingTime`: `battery-status/api-defined.https.html`, `battery-status/battery-discharging-manual.https.html`, `battery-status/battery-full-manual.https.html`, `battery-status/battery-plugging-in-manual.https.html`, `battery-status/battery-unplugging-manual.https.html`
- `BatteryManager.dischargingTime`: `battery-status/api-defined.https.html`, `battery-status/battery-charging-manual.https.html`, `battery-status/battery-full-manual.https.html`, `battery-status/battery-plugging-in-manual.https.html`, `battery-status/battery-unplugging-manual.https.html`
- `BatteryManager.level`: `battery-status/api-defined.https.html`, `battery-status/battery-allowed-by-permissions-policy.https.sub.html`, `battery-status/battery-charging-manual.https.html`, `battery-status/battery-default-permissions-policy.https.sub.html`, `battery-status/battery-disabled-by-permissions-policy.https.sub.html`, `battery-status/battery-discharging-manual.https.html`, +4 more
- `navigator.getBattery()`: `battery-status/api-defined.https.html`, `battery-status/battery-allowed-by-permissions-policy-attribute-redirect-on-load.https.sub.html`, `battery-status/battery-allowed-by-permissions-policy-attribute.https.sub.html`, `battery-status/battery-allowed-by-permissions-policy.https.sub.html`, `battery-status/battery-allowed-in-same-origin-iframe.https.html`, `battery-status/battery-charging-manual.https.html`, +15 more
