# Codec and decode/encode capability queries

Track R1 record group `media-capabilities` (review: draft). Machine-readable records: [`media-capabilities.json`](media-capabilities.json). Profile fields: `gpu.ref`, `os.name`, `browser.name`, `browser.version`.

## Summary

IDL facts only in this pass: types, exposure and secure-context gating come from the spec IDL; value ranges are those of the IDL type. Spec prose rules for these members are left for the living-track pass (see research/notes/R1-notes.md).

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`HTMLMediaElement.canPlayType()`](https://html.spec.whatwg.org/multipage/media.html#dom-navigator-canplaytype) | `CanPlayTypeResult` | Window | no | enum; enum: ["","maybe","probably"]; enumName: CanPlayTypeResult [idl-enum] | `html/` `html/dom/` `html/semantics/embedded-content/media-elements/mime-types/` |
| [`MediaCapabilities.decodingInfo()`](https://w3c.github.io/media-capabilities/#dom-mediacapabilities-decodinginfo) | `Promise<MediaCapabilitiesDecodingInfo>` | Window, Worker | no | object; promise: true; interface: MediaCapabilitiesDecodingInfo [idl-only] | `media-capabilities/` |
| [`MediaCapabilities.encodingInfo()`](https://w3c.github.io/media-capabilities/#dom-mediacapabilities-encodinginfo) | `Promise<MediaCapabilitiesEncodingInfo>` | Window, Worker | no | object; promise: true; interface: MediaCapabilitiesEncodingInfo [idl-only] | `media-capabilities/` |
| [`MediaCapabilitiesInfo.powerEfficient`](https://w3c.github.io/media-capabilities/#dom-mediacapabilitiesinfo-powerefficient) | `boolean` | via MediaCapabilities.decodingInfo() |  | boolean [idl-only] | `media-capabilities/` |
| [`MediaCapabilitiesInfo.smooth`](https://w3c.github.io/media-capabilities/#dom-mediacapabilitiesinfo-smooth) | `boolean` | via MediaCapabilities.decodingInfo() |  | boolean [idl-only] | `media-capabilities/` |
| [`MediaCapabilitiesInfo.supported`](https://w3c.github.io/media-capabilities/#dom-mediacapabilitiesinfo-supported) | `boolean` | via MediaCapabilities.decodingInfo() |  | boolean [idl-only] | `media-capabilities/` |
| [`MediaRecorder.isTypeSupported()`](https://w3c.github.io/mediacapture-record/#dom-mediarecorder-istypesupported) | `boolean` | Window | no | boolean [idl-only] | `mediacapture-record/` |
| [`MediaSource.isTypeSupported()`](https://w3c.github.io/media-source/#dom-mediasource-istypesupported) | `boolean` | Window, DedicatedWorker | no | boolean [idl-only] | `media-source/` |
| [`navigator.mediaCapabilities`](https://w3c.github.io/media-capabilities/#dom-navigator-mediacapabilities) | `MediaCapabilities` | Window, Worker | no | object; interface: MediaCapabilities [idl-only] | `media-capabilities/` |

## Member-level WPT files (filename or text match)

- `HTMLMediaElement.canPlayType()`: `html/semantics/embedded-content/media-elements/mime-types/canPlayType.html`
- `MediaCapabilities.decodingInfo()`: `media-capabilities/decodingInfo-webrtc.any.js`, `media-capabilities/decodingInfo.any.js`, `media-capabilities/decodingInfoEncryptedMedia.http.html`, `media-capabilities/decodingInfoEncryptedMedia.https.html`
- `MediaCapabilities.encodingInfo()`: `media-capabilities/encodingInfo-webrtc.any.js`, `media-capabilities/encodingInfo.any.js`
- `MediaCapabilitiesInfo.powerEfficient`: `media-capabilities/decodingInfo-webrtc.any.js`, `media-capabilities/decodingInfo.any.js`, `media-capabilities/decodingInfoEncryptedMedia.https.html`, `media-capabilities/encodingInfo-webrtc.any.js`, `media-capabilities/encodingInfo.any.js`
- `MediaCapabilitiesInfo.smooth`: `media-capabilities/decodingInfo-webrtc.any.js`, `media-capabilities/decodingInfo.any.js`, `media-capabilities/decodingInfoEncryptedMedia.https.html`, `media-capabilities/encodingInfo-webrtc.any.js`, `media-capabilities/encodingInfo.any.js`
- `MediaCapabilitiesInfo.supported`: `media-capabilities/decodingInfo-webrtc.any.js`, `media-capabilities/decodingInfo.any.js`, `media-capabilities/decodingInfoEncryptedMedia.https.html`, `media-capabilities/encodingInfo-webrtc.any.js`, `media-capabilities/encodingInfo.any.js`
- `MediaRecorder.isTypeSupported()`: `mediacapture-record/legacy/MediaRecorder-canvas-media-source-legacy.https.html`, `mediacapture-record/MediaRecorder-canvas-media-source.https.html`, `mediacapture-record/MediaRecorder-events-and-exceptions.html`, `mediacapture-record/MediaRecorder-mimetype.html`, `mediacapture-record/MediaRecorder-pause-resume.html`, `mediacapture-record/MediaRecorder-peerconnection.https.html`, +2 more
- `MediaSource.isTypeSupported()`: `media-source/mediasource-is-type-supported.html`
- `navigator.mediaCapabilities`: `media-capabilities/decodingInfo-webrtc.any.js`, `media-capabilities/decodingInfo.any.js`, `media-capabilities/decodingInfoEncryptedMedia.http.html`, `media-capabilities/decodingInfoEncryptedMedia.https.html`, `media-capabilities/encodingInfo-webrtc.any.js`, `media-capabilities/encodingInfo.any.js`, +1 more
