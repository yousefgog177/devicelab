# Navigator members driven by browser settings

Track R1 record group `navigator-settings` (review: draft). Machine-readable records: [`navigator-settings.json`](navigator-settings.json). Profile fields: `browser.settings.thirdPartyCookies`, `browser.settings.globalPrivacyControl`, `browser.settings.autoplay`, `network.shaping.preset`.

## Summary

cookieEnabled reflects whether the UA handles cookies at all (not third-party cookie blocking). pdfViewerEnabled reflects the UA's implementation-defined 'PDF viewer supported' boolean, which also fixes navigator.plugins (5 fixed PDF plugin names or empty) and navigator.mimeTypes ('application/pdf', 'text/pdf' or empty); javaEnabled() always returns false. onLine is false when the relevant settings object is offline. getAutoplayPolicy() returns one of 'allowed', 'allowed-muted', 'disallowed'. globalPrivacyControl is a boolean from the GPC spec.

Sources:
- spec: https://html.spec.whatwg.org/multipage/system-state.html#pdf-viewing-support (section 8.10.1.6)

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`document.hasStorageAccess()`](https://privacycg.github.io/storage-access/#dom-document-hasstorageaccess) | `Promise<boolean>` | Window | no | boolean; promise: true [idl-only] | `storage-access-api/` |
| [`navigator.cookieEnabled`](https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-cookieenabled) | `boolean` | Window | no | boolean; equals: true unless the UA ignores cookie change requests [spec-rule] | `html/dom/` `html/webappapis/system-state-and-capabilities/` `html/webappapis/system-state-and-capabilities/the-navigator-object/` |
| [`navigator.getAutoplayPolicy()`](https://w3c.github.io/autoplay/#dom-navigator-getautoplaypolicy) | `AutoplayPolicy` | Window | no | enum; enum: ["allowed","allowed-muted","disallowed"]; enumName: AutoplayPolicy [idl-enum] | `autoplay-policy-detection/` |
| [`navigator.globalPrivacyControl`](https://w3c.github.io/gpc/#dom-globalprivacycontrol-globalprivacycontrol) | `boolean` | Window, Worker | no | boolean [idl-only] | `gpc/` |
| [`navigator.javaEnabled()`](https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-javaenabled) | `boolean` | Window | no | boolean; constant: false [spec-rule] | `html/dom/` |
| [`navigator.mimeTypes`](https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-mimetypes) | `MimeTypeArray` | Window | no | MimeTypeArray; interface: MimeTypeArray; ifPdfViewerSupported: ["application/pdf","text/pdf"]; otherwise: [] [spec-rule] | `html/dom/` `html/webappapis/system-state-and-capabilities/` `html/webappapis/system-state-and-capabilities/the-navigator-object/` |
| [`navigator.onLine`](https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-online) | `boolean` | Window, Worker | no | boolean; equals: not (relevant settings object is offline); derivedFrom: network.shaping.preset == offline [spec-rule] | `html/dom/` `workers/` `workers/interfaces/WorkerUtils/navigator/` |
| [`navigator.pdfViewerEnabled`](https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-pdfviewerenabled) | `boolean` | Window | no | boolean; equals: PDF viewer supported (implementation-defined, may vary with user preferences) [spec-rule] | `html/dom/` `html/webappapis/system-state-and-capabilities/` `html/webappapis/system-state-and-capabilities/the-navigator-object/` |
| [`navigator.plugins`](https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-plugins) | `PluginArray` | Window | no | PluginArray; interface: PluginArray; ifPdfViewerSupported: ["PDF Viewer","Chrome PDF Viewer","Chromium PDF Viewer","Microsoft Edge PDF Viewer","WebKit built-in PDF"]; otherwise: [] [spec-rule] | `html/dom/` `html/webappapis/system-state-and-capabilities/` `html/webappapis/system-state-and-capabilities/the-navigator-object/` |

## Member-level WPT files (filename or text match)

- `document.hasStorageAccess()`: `storage-access-api/hasStorageAccess-ABA.sub.https.window.js`, `storage-access-api/hasStorageAccess-insecure.sub.window.js`, `storage-access-api/hasStorageAccess.sub.https.window.js`
- `navigator.cookieEnabled`: `html/webappapis/system-state-and-capabilities/the-navigator-object/navigatorcookies-cookieenabled-false-manual.html`, `html/webappapis/system-state-and-capabilities/the-navigator-object/navigatorcookies-cookieenabled-true.html`
- `navigator.globalPrivacyControl`: `gpc/navigator-globalPrivacyControl.https.html`
- `navigator.mimeTypes`: `html/webappapis/system-state-and-capabilities/the-navigator-object/plugins-and-mimetypes.html`
- `navigator.onLine`: `workers/interfaces/WorkerUtils/navigator/006.html`, `workers/WorkerNavigator_onLine.htm`, `workers/WorkerNavigator.any.js`
- `navigator.pdfViewerEnabled`: `html/webappapis/system-state-and-capabilities/the-navigator-object/plugins-and-mimetypes.html`
- `navigator.plugins`: `html/webappapis/system-state-and-capabilities/the-navigator-object/plugins-and-mimetypes.html`
