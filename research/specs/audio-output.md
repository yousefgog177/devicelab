# Web Audio values that depend on the output device

Track R1 record group `audio-output` (review: draft). Machine-readable records: [`audio-output.json`](audio-output.json). Profile fields: `devices.speakers`, `os.name`.

## Summary

BaseAudioContext.sampleRate is the rate the context runs at (by default the output device's preferred rate); baseLatency is the processing latency between the destination node and the audio subsystem; outputLatency estimates the time from requesting playback to the device producing the first sample and depends on the platform and connected output device.

Sources:
- spec: https://webaudio.github.io/web-audio-api/#AudioContext-attributes

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`AudioContext.baseLatency`](https://webaudio.github.io/web-audio-api/#dom-audiocontext-baselatency) | `double` | Window | no | number; unit: s; equals: processing latency from AudioDestinationNode to the audio subsystem [spec-rule] | `webaudio/` |
| [`AudioContext.getOutputTimestamp()`](https://webaudio.github.io/web-audio-api/#dom-audiocontext-getoutputtimestamp) | `AudioTimestamp` | Window | no | object; interface: AudioTimestamp [idl-only] | `webaudio/` |
| [`AudioContext.outputLatency`](https://webaudio.github.io/web-audio-api/#dom-audiocontext-outputlatency) | `double` | Window | no | number; unit: s; equals: estimated output latency; depends on platform and output device, may change while running [needs-probe] | `webaudio/` |
| [`AudioContext.sinkId`](https://webaudio.github.io/web-audio-api/#dom-audiocontext-sinkid) | `(DOMString or AudioSinkInfo)` | Window | yes | object; interface: (DOMString or AudioSinkInfo) [idl-only] | `webaudio/` |
| [`AudioDestinationNode.maxChannelCount`](https://webaudio.github.io/web-audio-api/#dom-audiodestinationnode-maxchannelcount) | `unsigned long` | Window | no | integer; range: {"min":0,"max":4294967295} [idl-only] | `webaudio/` |
| [`BaseAudioContext.renderQuantumSize`](https://webaudio.github.io/web-audio-api/#dom-baseaudiocontext-renderquantumsize) | `unsigned long` | Window | no | integer; range: {"min":0,"max":4294967295} [idl-only] | `webaudio/` |
| [`BaseAudioContext.sampleRate`](https://webaudio.github.io/web-audio-api/#dom-baseaudiocontext-samplerate) | `float` | Window | no | number; unit: Hz; equals: context rate; by default the output device's preferred sample rate; derivedFrom: devices.speakers [spec-rule] | `webaudio/` |

## Member-level WPT files (filename or text match)

- `AudioContext.getOutputTimestamp()`: `webaudio/the-audio-api/the-audiocontext-interface/audiocontext-getoutputtimestamp-cross-realm.html`, `webaudio/the-audio-api/the-audiocontext-interface/audiocontext-getoutputtimestamp.html`
- `AudioContext.sinkId`: `webaudio/the-audio-api/the-audiocontext-interface/audiocontext-sinkid-constructor.https.html`, `webaudio/the-audio-api/the-audiocontext-interface/audiocontext-sinkid-setsinkid.https.html`, `webaudio/the-audio-api/the-audiocontext-interface/audiocontext-sinkid-state-change.https.html`
- `BaseAudioContext.sampleRate`: `webaudio/the-audio-api/the-audioworklet-interface/audioworkletglobalscope-sample-rate.https.html`
