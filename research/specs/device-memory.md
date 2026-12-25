# Device Memory API

Track R1 record group `device-memory` (review: draft). Machine-readable records: [`device-memory.json`](device-memory.json). Profile fields: `memory.deviceMemoryGB`.

## Summary

The Device Memory API (WICG Draft CG Report) exposes navigator.deviceMemory on Navigator and WorkerNavigator, [SecureContext]. The spec computes the value by rounding physical memory to the nearest power of two (ties go to the lower bound) and clamping to implementation-defined lower and upper bounds. Chromium 159 (tag 159.0.8154.112) clamps to [2, 32] GiB on desktop and [1, 8] GiB on Android. This contradicts plans/03-profiles-and-data.md section 1.7 ('0.25-8, Chromium caps at 8'): for Chromium 159 desktop profiles the reachable values are 2, 4, 8, 16 and 32.

Sources:
- spec: https://wicg.github.io/device-memory/#computing-device-memory (section 2)
- source: chromium/src/third_party/blink/common/device_memory/approximated_device_memory.cc@159.0.8154.112 lines 34-79

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`navigator.deviceMemory`](https://wicg.github.io/device-memory/#dom-navigatordevicememory-devicememory) | `double` | Window, Worker | yes | number; rounding: nearest-power-of-two-ties-lower; range: {"min":"implementation-defined","max":"implementation-defined"}; perBrowser: {"chromium-159-desktop":{"min":2,"max":32,"values":[2,4,8,16,32]},"chromium-159-android":{"min":1,"max":8,"values":[1,2,4,8]}}; derivedFrom: memory.deviceMemoryGB [spec-rule] | `device-memory/` |

## Member-level WPT files (filename or text match)

- `navigator.deviceMemory`: `device-memory/device-memory.https.any.js`
