# Media Capture device enumeration

Track R1 record group `media-devices` (review: draft). Machine-readable records: [`media-devices.json`](media-devices.json). Profile fields: `devices.cameras`, `devices.microphones`, `devices.speakers`, `permissions`.

## Summary

enumerateDevices() lists microphones, then cameras (system default first), then other devices (audio outputs, with an extra 'default' audiooutput entry for the system default). Until camera or microphone information can be exposed (capture permission or active capture), each of those lists is truncated to its first entry and that entry carries only kind (deviceId, label and groupId empty). deviceId and groupId are per-origin unique identifiers, persistent for stored ids.

Sources:
- spec: https://w3c.github.io/mediacapture-main/#dom-mediadevices-enumeratedevices (section 9.2)

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`InputDeviceInfo.getCapabilities()`](https://w3c.github.io/mediacapture-main/#dom-inputdeviceinfo-getcapabilities) | `MediaTrackCapabilities` | Window | yes | object; interface: MediaTrackCapabilities [idl-only] | `mediacapture-streams/` |
| [`MediaDeviceInfo.deviceId`](https://w3c.github.io/mediacapture-main/#dom-mediadeviceinfo-deviceid) | `DOMString` | Window | yes | string; emptyUntilExposed: true; defaultOutputId: default; note: newly generated unique identifier unless a stored id exists [spec-rule] | `mediacapture-streams/` |
| [`MediaDeviceInfo.groupId`](https://w3c.github.io/mediacapture-main/#dom-mediadeviceinfo-groupid) | `DOMString` | Window | yes | string; emptyUntilExposed: true; rule: devices on the same physical device share a groupId [spec-rule] | `mediacapture-streams/` |
| [`MediaDeviceInfo.kind`](https://w3c.github.io/mediacapture-main/#dom-mediadeviceinfo-kind) | `MediaDeviceKind` | Window | yes | enum; enum: ["audioinput","audiooutput","videoinput"]; enumName: MediaDeviceKind [idl-enum] | `mediacapture-streams/` |
| [`MediaDeviceInfo.label`](https://w3c.github.io/mediacapture-main/#dom-mediadeviceinfo-label) | `DOMString` | Window | yes | string; emptyUntilExposed: true [spec-rule] | `mediacapture-streams/` |
| [`MediaDeviceInfo.toJSON()`](https://w3c.github.io/mediacapture-main/#dom-mediadeviceinfo-tojson) | `object` | Window | yes | object; interface: object [idl-only] | `mediacapture-streams/` |
| [`MediaDevices.enumerateDevices()`](https://w3c.github.io/mediacapture-main/#dom-mediadevices-enumeratedevices) | `Promise<sequence<MediaDeviceInfo>>` | Window | yes | promise<array>; promise: true; items: MediaDeviceInfo; order: ["audioinput (system default first)","videoinput (system default first)","other devices: audiooutput, with a prepended 'default' entry for the system default...; beforeExposure: audioinput and videoinput lists truncated to their first entry, each with only kind set [spec-rule] | `mediacapture-streams/` |
| [`MediaDevices.getSupportedConstraints()`](https://w3c.github.io/mediacapture-main/#dom-mediadevices-getsupportedconstraints) | `MediaTrackSupportedConstraints` | Window | yes | object; interface: MediaTrackSupportedConstraints [idl-only] | `mediacapture-streams/` |
| [`MediaDevices.getUserMedia()`](https://w3c.github.io/mediacapture-main/#dom-mediadevices-getusermedia) | `Promise<MediaStream>` | Window | yes | object; promise: true; interface: MediaStream [idl-only] | `mediacapture-streams/` |
| [`MediaDevices.selectAudioOutput()`](https://w3c.github.io/mediacapture-output/#dom-mediadevices-selectaudiooutput) | `Promise<MediaDeviceInfo>` | Window | yes | object; promise: true; interface: MediaDeviceInfo [idl-only] | `audio-output/` |
| [`navigator.mediaDevices`](https://w3c.github.io/mediacapture-main/#dom-navigator-mediadevices) | `MediaDevices` | Window | yes | object; interface: MediaDevices [idl-only] | `mediacapture-streams/` |

## Member-level WPT files (filename or text match)

- `InputDeviceInfo.getCapabilities()`: `mediacapture-streams/MediaStreamTrack-getCapabilities.https.html`
- `MediaDevices.enumerateDevices()`: `mediacapture-streams/crashtests/enumerateDevices-after-discard-1.https.html`, `mediacapture-streams/enumerateDevices-with-navigation.https.html`, `mediacapture-streams/MediaDevices-enumerateDevices-not-allowed-camera.https.html`, `mediacapture-streams/MediaDevices-enumerateDevices-not-allowed-mic.https.html`, `mediacapture-streams/MediaDevices-enumerateDevices-per-origin-ids.sub.https.html`, `mediacapture-streams/MediaDevices-enumerateDevices-persistent-permission.https.html`, +2 more
- `MediaDevices.getSupportedConstraints()`: `mediacapture-streams/MediaDevices-getSupportedConstraints.https.html`
- `MediaDevices.getUserMedia()`: `mediacapture-streams/MediaDevices-getUserMedia.https.html`
- `MediaDevices.selectAudioOutput()`: `audio-output/enumerateDevices-with-selectAudioOutput.https.html`, `audio-output/removeTrack-after-setSinkId.https.html`, `audio-output/selectAudioOutput-permissions-policy.https.sub.html`, `audio-output/selectAudioOutput-sans-user-activation.https.html`, `audio-output/setSinkId-with-selectAudioOutput.https.html`
- `navigator.mediaDevices`: `mediacapture-streams/MediaDevices-after-discard.https.html`, `mediacapture-streams/MediaDevices-enumerateDevices-not-allowed-camera.https.html`, `mediacapture-streams/MediaDevices-enumerateDevices-not-allowed-mic.https.html`, `mediacapture-streams/MediaDevices-enumerateDevices-per-origin-ids.sub.https.html`, `mediacapture-streams/MediaDevices-enumerateDevices-persistent-permission.https.html`, `mediacapture-streams/MediaDevices-enumerateDevices-returned-objects.https.html`, +4 more
