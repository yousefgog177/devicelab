# Speech synthesis voices

Track R1 record group `speech-synthesis` (review: draft). Machine-readable records: [`speech-synthesis.json`](speech-synthesis.json). Profile fields: `os.name`, `os.version`, `locale`.

## Summary

IDL facts only in this pass: types, exposure and secure-context gating come from the spec IDL; value ranges are those of the IDL type. Spec prose rules for these members are left for the living-track pass (see research/notes/R1-notes.md).

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`SpeechSynthesis.getVoices()`](https://webaudio.github.io/web-speech-api/#dom-speechsynthesis-getvoices) | `sequence<SpeechSynthesisVoice>` | Window | no | array; items: SpeechSynthesisVoice [idl-only] | `speech-api/` |
| [`SpeechSynthesisVoice.default`](https://webaudio.github.io/web-speech-api/#dom-speechsynthesisvoice-default) | `boolean` | Window | no | boolean [idl-only] | `speech-api/` |
| [`SpeechSynthesisVoice.lang`](https://webaudio.github.io/web-speech-api/#dom-speechsynthesisvoice-lang) | `DOMString` | Window | no | string [idl-only] | `speech-api/` |
| [`SpeechSynthesisVoice.localService`](https://webaudio.github.io/web-speech-api/#dom-speechsynthesisvoice-localservice) | `boolean` | Window | no | boolean [idl-only] | `speech-api/` |
| [`SpeechSynthesisVoice.name`](https://webaudio.github.io/web-speech-api/#dom-speechsynthesisvoice-name) | `DOMString` | Window | no | string [idl-only] | `speech-api/` |
| [`SpeechSynthesisVoice.voiceURI`](https://webaudio.github.io/web-speech-api/#dom-speechsynthesisvoice-voiceuri) | `DOMString` | Window | no | string [idl-only] | `speech-api/` |
| [`window.speechSynthesis`](https://webaudio.github.io/web-speech-api/#dom-window-speechsynthesis) | `SpeechSynthesis` | Window | no | object; interface: SpeechSynthesis [idl-only] | `speech-api/` |

## Member-level WPT files (filename or text match)

- `SpeechSynthesis.getVoices()`: `speech-api/idlharness.https.window.js`, `speech-api/SpeechSynthesisUtterance-volume-manual.html`
- `SpeechSynthesisVoice.default`: `speech-api/SpeechSynthesisUtterance-basics.https.html`, `speech-api/SpeechSynthesisUtterance-volume-manual.html`
- `SpeechSynthesisVoice.lang`: `speech-api/SpeechRecognition-availableOnDevice.https.html`, `speech-api/SpeechRecognition-basics.https.html`, `speech-api/SpeechRecognition-concurrentMediaStreamTrack-manual.https.html`, `speech-api/SpeechRecognition-installOnDevice.https.html`, `speech-api/SpeechRecognition-mediaStreamTrack-manual.https.html`, `speech-api/SpeechRecognition-onresult-manual.https.html`, +2 more
- `SpeechSynthesisVoice.name`: `speech-api/historical.html`, `speech-api/SpeechRecognition-availableOnDevice.https.html`, `speech-api/SpeechRecognition-installOnDevice.https.html`, `speech-api/SpeechRecognition-mediaStreamTrack-manual.https.html`, `speech-api/SpeechRecognition-non-secure-context.http.html`, `speech-api/SpeechRecognition-onresult-manual.https.html`, +3 more
- `window.speechSynthesis`: `speech-api/idlharness.https.window.js`, `speech-api/SpeechSynthesis-pause-resume.tentative.html`, `speech-api/SpeechSynthesis-speak-events.html`, `speech-api/SpeechSynthesis-speak-twice.html`, `speech-api/SpeechSynthesis-speak-without-activation-fails.tentative.html`, `speech-api/SpeechSynthesisErrorEvent-constructor.html`, +4 more
