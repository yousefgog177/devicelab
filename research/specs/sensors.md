# Generic Sensor family

Track R1 record group `sensors` (review: draft). Machine-readable records: [`sensors.json`](sensors.json). Profile fields: `devices.sensors`.

## Summary

IDL facts only in this pass: types, exposure and secure-context gating come from the spec IDL; value ranges are those of the IDL type. Spec prose rules for these members are left for the living-track pass (see research/notes/R1-notes.md).

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`Accelerometer.x`](https://w3c.github.io/accelerometer/#dom-accelerometer-x) | `double?` | Window | yes | number? [idl-only] | `accelerometer/` |
| [`Accelerometer.y`](https://w3c.github.io/accelerometer/#dom-accelerometer-y) | `double?` | Window | yes | number? [idl-only] | `accelerometer/` |
| [`Accelerometer.z`](https://w3c.github.io/accelerometer/#dom-accelerometer-z) | `double?` | Window | yes | number? [idl-only] | `accelerometer/` |
| [`AmbientLightSensor.illuminance`](https://w3c.github.io/ambient-light/#dom-ambientlightsensor-illuminance) | `double?` | Window | yes | number? [idl-only] | `ambient-light/` |
| [`Gyroscope.x`](https://w3c.github.io/gyroscope/#dom-gyroscope-x) | `double?` | Window | yes | number? [idl-only] | `gyroscope/` |
| [`Gyroscope.y`](https://w3c.github.io/gyroscope/#dom-gyroscope-y) | `double?` | Window | yes | number? [idl-only] | `gyroscope/` |
| [`Gyroscope.z`](https://w3c.github.io/gyroscope/#dom-gyroscope-z) | `double?` | Window | yes | number? [idl-only] | `gyroscope/` |
| [`Magnetometer.x`](https://w3c.github.io/magnetometer/#dom-magnetometer-x) | `double?` | Window | yes | number? [idl-only] | `magnetometer/` |
| [`Magnetometer.y`](https://w3c.github.io/magnetometer/#dom-magnetometer-y) | `double?` | Window | yes | number? [idl-only] | `magnetometer/` |
| [`Magnetometer.z`](https://w3c.github.io/magnetometer/#dom-magnetometer-z) | `double?` | Window | yes | number? [idl-only] | `magnetometer/` |
| [`OrientationSensor.quaternion`](https://w3c.github.io/orientation-sensor/#dom-orientationsensor-quaternion) | `FrozenArray<double>?` | Window | yes | array?; items: double [idl-only] | `orientation-sensor/` |
| [`Sensor.activated`](https://w3c.github.io/sensors/#dom-sensor-activated) | `boolean` | Window, DedicatedWorker | yes | boolean [idl-only] | `generic-sensor/` |
| [`Sensor.hasReading`](https://w3c.github.io/sensors/#dom-sensor-hasreading) | `boolean` | Window, DedicatedWorker | yes | boolean [idl-only] | `generic-sensor/` |
| [`Sensor.timestamp`](https://w3c.github.io/sensors/#dom-sensor-timestamp) | `DOMHighResTimeStamp?` | Window, DedicatedWorker | yes | number? [idl-only] | `generic-sensor/` |

## Member-level WPT files (filename or text match)

- `Accelerometer.x`: `accelerometer/LinearAccelerationSensor-shake-threshold-manual.https.html`
