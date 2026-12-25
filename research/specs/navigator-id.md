# NavigatorID: userAgent, appVersion, platform and the legacy constants

Track R1 record group `navigator-id` (review: draft). Machine-readable records: [`navigator-id.json`](navigator-id.json). Profile fields: `browser.name`, `browser.version`, `browser.userAgent`, `os.name`, `os.version`, `os.arch`.

## Summary

HTML's NavigatorID mixin is constrained by a 'navigator compatibility mode' (Chrome, Gecko or WebKit) that fixes the legacy constants: appCodeName 'Mozilla', appName 'Netscape', product 'Gecko', productSub '20030107' (Chrome/WebKit) or '20100101' (Gecko), vendor 'Google Inc.' (Chrome), '' (Gecko) or 'Apple Computer, Inc.' (WebKit), vendorSub ''. userAgent is the environment default User-Agent value; appVersion is derived from it. taintEnabled() and oscpu exist only in Gecko mode. productSub, vendor and vendorSub are [Exposed=Window] (absent on WorkerNavigator).

Sources:
- spec: https://html.spec.whatwg.org/multipage/system-state.html#client-identification (section 8.10.1.1)

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`navigator.appCodeName`](https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-appcodename) | `DOMString` | Window, Worker | no | string; constant: Mozilla [spec-rule] | `html/dom/` `html/webappapis/system-state-and-capabilities/` `html/webappapis/system-state-and-capabilities/the-navigator-object/` +1 |
| [`navigator.appName`](https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-appname) | `DOMString` | Window, Worker | no | string; constant: Netscape [spec-rule] | `html/dom/` `html/webappapis/system-state-and-capabilities/` `html/webappapis/system-state-and-capabilities/the-navigator-object/` +2 |
| [`navigator.appVersion`](https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-appversion) | `DOMString` | Window, Worker | no | string; algorithm: if userAgent does not start with 'Mozilla/5.0 (' return ''; trail = userAgent after 'Mozilla/'; Chrome/WebKit mode: trail; Gecko mode: '5.0 (Windows)' if tra...; derivedFrom: browser.userAgent.string [spec-rule] | `html/dom/` `html/webappapis/system-state-and-capabilities/` `html/webappapis/system-state-and-capabilities/the-navigator-object/` +2 |
| [`navigator.oscpu`](https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-oscpu) | `DOMString` | Window | no | string; presentOnlyInCompatibilityMode: gecko; examples: ["Windows NT 10.0; Win64; x64","Linux x86_64"]; note: empty string or the platform string [spec-rule] | `html/dom/` `html/webappapis/system-state-and-capabilities/` `html/webappapis/system-state-and-capabilities/the-navigator-object/` |
| [`navigator.platform`](https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-platform) | `DOMString` | Window, Worker | no | string; examples: ["MacIntel","Win32","Linux x86_64","Linux armv81"]; note: a string for the platform the browser runs on, or for privacy a string commonly returned on another platform; derivedFrom: os.name, os.arch [spec-rule] | `html/dom/` `html/webappapis/system-state-and-capabilities/` `html/webappapis/system-state-and-capabilities/the-navigator-object/` +2 |
| [`navigator.product`](https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-product) | `DOMString` | Window, Worker | no | string; constant: Gecko [spec-rule] | `html/dom/` `html/webappapis/system-state-and-capabilities/` `html/webappapis/system-state-and-capabilities/the-navigator-object/` +1 |
| [`navigator.productSub`](https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-productsub) | `DOMString` | Window | no | string; byCompatibilityMode: {"chrome":"20030107","webkit":"20030107","gecko":"20100101"} [spec-rule] | `html/dom/` `html/webappapis/system-state-and-capabilities/` `html/webappapis/system-state-and-capabilities/the-navigator-object/` |
| [`navigator.taintEnabled()`](https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-taintenabled) | `boolean` | Window | no | boolean; constant: false; presentOnlyInCompatibilityMode: gecko [spec-rule] | `html/dom/` `html/webappapis/system-state-and-capabilities/` `html/webappapis/system-state-and-capabilities/the-navigator-object/` |
| [`navigator.userAgent`](https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-useragent) | `DOMString` | Window, Worker | no | string; equals: environment default User-Agent value (the User-Agent request header); derivedFrom: browser.userAgent.string [spec-rule] | `html/dom/` `html/webappapis/system-state-and-capabilities/` `html/webappapis/system-state-and-capabilities/the-navigator-object/` +2 |
| [`navigator.vendor`](https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-vendor) | `DOMString` | Window | no | string; byCompatibilityMode: {"chrome":"Google Inc.","gecko":"","webkit":"Apple Computer, Inc."} [spec-rule] | `html/dom/` `html/webappapis/system-state-and-capabilities/` `html/webappapis/system-state-and-capabilities/the-navigator-object/` |
| [`navigator.vendorSub`](https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-vendorsub) | `DOMString` | Window | no | string; constant:  [spec-rule] | `html/dom/` `html/webappapis/system-state-and-capabilities/` `html/webappapis/system-state-and-capabilities/the-navigator-object/` |

## Member-level WPT files (filename or text match)

- `navigator.appCodeName`: `html/webappapis/system-state-and-capabilities/the-navigator-object/navigator.any.js`, `workers/WorkerNavigator.any.js`
- `navigator.appName`: `html/webappapis/system-state-and-capabilities/the-navigator-object/navigator.any.js`, `workers/interfaces/WorkerUtils/navigator/002.html`, `workers/WorkerNavigator_appName.htm`, `workers/WorkerNavigator.any.js`
- `navigator.appVersion`: `html/webappapis/system-state-and-capabilities/the-navigator-object/navigator.any.js`, `workers/interfaces/WorkerUtils/navigator/003.html`, `workers/WorkerNavigator_appVersion.htm`, `workers/WorkerNavigator.any.js`
- `navigator.oscpu`: `html/webappapis/system-state-and-capabilities/the-navigator-object/navigator.any.js`
- `navigator.platform`: `html/webappapis/system-state-and-capabilities/the-navigator-object/navigator_user_agent.https.tentative.html`, `html/webappapis/system-state-and-capabilities/the-navigator-object/navigator.any.js`, `workers/interfaces/WorkerUtils/navigator/004.html`, `workers/WorkerNavigator_platform.htm`, `workers/WorkerNavigator_userAgentData.https.html`, `workers/WorkerNavigator.any.js`
- `navigator.product`: `html/webappapis/system-state-and-capabilities/the-navigator-object/navigator.any.js`, `workers/WorkerNavigator.any.js`
- `navigator.productSub`: `html/webappapis/system-state-and-capabilities/the-navigator-object/navigator.any.js`
- `navigator.taintEnabled()`: `html/webappapis/system-state-and-capabilities/the-navigator-object/navigator.any.js`
- `navigator.userAgent`: `html/webappapis/system-state-and-capabilities/the-navigator-object/navigator.any.js`, `workers/interfaces/WorkerUtils/navigator/005.html`, `workers/WorkerNavigator_userAgent.htm`, `workers/WorkerNavigator_userAgentData.http.html`, `workers/WorkerNavigator_userAgentData.https.html`, `workers/WorkerNavigator.any.js`
- `navigator.vendor`: `html/webappapis/system-state-and-capabilities/the-navigator-object/navigator.any.js`, `html/webappapis/system-state-and-capabilities/the-navigator-object/protocol-handler-fragment-nosw.https.html`, `html/webappapis/system-state-and-capabilities/the-navigator-object/protocol-handler-fragment.https.html`, `html/webappapis/system-state-and-capabilities/the-navigator-object/protocol-handler-path.https.html`, `html/webappapis/system-state-and-capabilities/the-navigator-object/protocol-handler-query-nosw.https.html`, `html/webappapis/system-state-and-capabilities/the-navigator-object/protocol-handler-query.https.html`
- `navigator.vendorSub`: `html/webappapis/system-state-and-capabilities/the-navigator-object/navigator.any.js`
