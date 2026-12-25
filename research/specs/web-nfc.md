# Web NFC (NDEFReader)

Track R1 record group `web-nfc` (review: draft). Machine-readable records: [`web-nfc.json`](web-nfc.json). Profile fields: `devices.nfc`, `permissions`.

## Summary

IDL facts only in this pass: types, exposure and secure-context gating come from the spec IDL; value ranges are those of the IDL type. Spec prose rules for these members are left for the living-track pass (see research/notes/R1-notes.md).

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`NDEFReader.makeReadOnly()`](https://w3c-cg.github.io/web-nfc/#dom-ndefreader-makereadonly) | `Promise<undefined>` | Window | yes | undefined; promise: true [idl-only] | `web-nfc/` |
| [`NDEFReader.scan()`](https://w3c-cg.github.io/web-nfc/#dom-ndefreader-scan) | `Promise<undefined>` | Window | yes | undefined; promise: true [idl-only] | `web-nfc/` |
| [`NDEFReader.write()`](https://w3c-cg.github.io/web-nfc/#dom-ndefreader-write) | `Promise<undefined>` | Window | yes | undefined; promise: true [idl-only] | `web-nfc/` |

## Member-level WPT files (filename or text match)

- `NDEFReader.makeReadOnly()`: `web-nfc/NDEFReader_make-read-only.https.window.js`, `web-nfc/NDEFReader-make-read-only-document-hidden-manual.https.html`
- `NDEFReader.scan()`: `web-nfc/NDEFReader_make-read-only.https.window.js`, `web-nfc/NDEFReader_scan_iframe.https.html`, `web-nfc/NDEFReader_scan.https.html`, `web-nfc/NDEFReader_write.https.html`, `web-nfc/NDEFReader-read-document-hidden-manual.https.html`, `web-nfc/nfc-prompt-manual.https.html`
- `NDEFReader.write()`: `web-nfc/NDEFReader_make-read-only.https.window.js`, `web-nfc/NDEFReader_write.https.html`, `web-nfc/NDEFReader-write-document-hidden-manual.https.html`
