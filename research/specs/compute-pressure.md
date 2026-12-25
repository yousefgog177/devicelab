# Compute Pressure

Track R1 record group `compute-pressure` (review: draft). Machine-readable records: [`compute-pressure.json`](compute-pressure.json). Profile fields: `cpu.ref`, `performance.cpuThrottle`.

## Summary

IDL facts only in this pass: types, exposure and secure-context gating come from the spec IDL; value ranges are those of the IDL type. Spec prose rules for these members are left for the living-track pass (see research/notes/R1-notes.md).

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`PressureObserver.knownSources`](https://w3c.github.io/compute-pressure/#dom-pressureobserver-knownsources) | `FrozenArray<PressureSource>` | Window, DedicatedWorker, SharedWorker | yes | enum; enum: ["cpu"]; enumName: PressureSource [idl-enum] | `compute-pressure/` |
| [`PressureRecord.source`](https://w3c.github.io/compute-pressure/#dom-pressurerecord-source) | `PressureSource` | Window, DedicatedWorker, SharedWorker | yes | enum; enum: ["cpu"]; enumName: PressureSource [idl-enum] | `compute-pressure/` |
| [`PressureRecord.state`](https://w3c.github.io/compute-pressure/#dom-pressurerecord-state) | `PressureState` | Window, DedicatedWorker, SharedWorker | yes | enum; enum: ["nominal","fair","serious","critical"]; enumName: PressureState [idl-enum] | `compute-pressure/` |

## Member-level WPT files (filename or text match)

- `PressureObserver.knownSources`: `compute-pressure/compute_pressure_known_sources.https.any.js`
- `PressureRecord.source`: `compute-pressure/compute_pressure_basic.https.window.js`, `compute-pressure/compute_pressure_observe_unobserve_failure.https.any.js`, `compute-pressure/compute_pressure_update_toJSON.https.window.js`
- `PressureRecord.state`: `compute-pressure/compute_pressure_basic.https.window.js`, `compute-pressure/compute_pressure_detached_iframe.https.window.js`, `compute-pressure/compute_pressure_disconnect_idempotent.https.window.js`, `compute-pressure/compute_pressure_disconnect_immediately.https.window.js`, `compute-pressure/compute_pressure_disconnect.https.window.js`, `compute-pressure/compute_pressure_duplicate_updates.https.window.js`, +5 more
