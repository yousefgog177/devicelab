# Network Information API

Track R1 record group `network-information` (review: draft). Machine-readable records: [`network-information.json`](network-information.json). Profile fields: `network.shaping.preset`, `network.shaping.custom`.

## Summary

NetworkInformation.downlink is in Mbit/s rounded to the nearest multiple of 25 kbit/s; rtt is in ms rounded to the nearest multiple of 25 ms; both only update when the rounded value changes by more than 10%. effectiveType is derived from rtt and downlink using the ECT table (slow-2g: min RTT 2000 ms / max downlink 50 kbit/s; 2g: 1400 / 70; 3g: 270 / 700; 4g: 0 / unbounded). type uses ConnectionType. Shaping presets in a profile must produce rounded values consistent with these rules.

Sources:
- spec: https://wicg.github.io/netinfo/#effective-connection-types

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`navigator.connection`](https://wicg.github.io/netinfo/#dom-navigatornetworkinformation-connection) | `NetworkInformation` | Window, Worker | no | object; interface: NetworkInformation [idl-only] | `netinfo/` |
| [`NetworkInformation.downlink`](https://wicg.github.io/netinfo/#dom-networkinformation-downlink) | `Megabit` | Window, Worker | no | number; unit: Mbit/s; rounding: nearest multiple of 25 kbit/s; hysteresis: updates only when the rounded value differs by more than 10%; derivedFrom: network.shaping (downKbps) [spec-rule] | `netinfo/` |
| [`NetworkInformation.downlinkMax`](https://wicg.github.io/netinfo/#dom-networkinformation-downlinkmax) | `Megabit` | Window, Worker | no | number [idl-only] | `netinfo/` |
| [`NetworkInformation.effectiveType`](https://wicg.github.io/netinfo/#dom-networkinformation-effectivetype) | `EffectiveConnectionType` | Window, Worker | no | enum; enum: ["2g","3g","4g","slow-2g"]; enumName: EffectiveConnectionType; table: {"slow-2g":{"minRttMs":2000,"maxDownlinkKbps":50},"2g":{"minRttMs":1400,"maxDownlinkKbps":70},"3g":{"minRttMs":270,"maxDownlinkKbps":700},"4g":{"minRttMs":0,...; derivedFrom: network.shaping [spec-rule] | `netinfo/` |
| [`NetworkInformation.rtt`](https://wicg.github.io/netinfo/#dom-networkinformation-rtt) | `Millisecond` | Window, Worker | no | integer; range: {"min":0,"max":9007199254740991}; unit: ms; rounding: nearest multiple of 25 ms; hysteresis: updates only when the rounded value differs by more than 10% [spec-rule] | `netinfo/` |
| [`NetworkInformation.saveData`](https://wicg.github.io/savedata/#dom-networkinformationsavedata-savedata) | `boolean` | Window, Worker | no | boolean [idl-only] | `savedata/` |
| [`NetworkInformation.type`](https://wicg.github.io/netinfo/#dom-networkinformation-type) | `ConnectionType` | Window, Worker | no | enum; enum: ["bluetooth","cellular","ethernet","mixed","none","other","unknown","wifi","wimax"]; enumName: ConnectionType [idl-enum] | `netinfo/` |

## Member-level WPT files (filename or text match)

- `navigator.connection`: `netinfo/idlharness.any.js`, `netinfo/netinfo-basics.html`
- `NetworkInformation.downlink`: `netinfo/netinfo-basics.html`
- `NetworkInformation.downlinkMax`: `netinfo/netinfo-basics.html`
- `NetworkInformation.effectiveType`: `netinfo/netinfo-basics.html`
- `NetworkInformation.rtt`: `netinfo/netinfo-basics.html`
- `NetworkInformation.type`: `netinfo/netinfo-basics.html`
