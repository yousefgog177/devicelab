# User-Agent Client Hints (navigator.userAgentData)

Track R1 record group `ua-client-hints` (review: draft). Machine-readable records: [`ua-client-hints.json`](ua-client-hints.json). Profile fields: `browser.name`, `browser.version`, `browser.userAgent.clientHints`, `os.name`, `os.version`, `os.build`, `os.arch`.

## Summary

navigator.userAgentData is [SecureContext] on Navigator and WorkerNavigator. brands is created with the significant version and should include one GREASE brand (arbitrary brand of ASCII alpha, spaces and GREASE characters, at most 20 bytes) in randomized order; mobile is the user agent's mobileness; platform is the platform brand. getHighEntropyValues() always returns brands, mobile and platform and adds the requested hints (architecture, bitness, formFactors, fullVersionList, model, platformVersion, uaFullVersion, wow64) only when the document may use ch-ua-high-entropy-values. Architecture must be bucketed to 'x86' or 'arm'; platformVersion is '' for Linux; on Windows it comes from Windows.Foundation.UniversalApiContract. A WebDriver BiDi emulated client hints value overrides each property.

Sources:
- spec: https://wicg.github.io/ua-client-hints/#create-brands (section 4.1.2)
- spec: https://wicg.github.io/ua-client-hints/#user-agent-model (section 2)
- spec: https://wicg.github.io/ua-client-hints/#getters (section 4.1.5-4.1.6)

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`navigator.userAgentData`](https://wicg.github.io/ua-client-hints/#dom-navigatorua-useragentdata) | `NavigatorUAData` | Window, Worker | yes | object; interface: NavigatorUAData [idl-only] | `ua-client-hints/` |
| [`NavigatorUABrandVersion.brand`](https://wicg.github.io/ua-client-hints/#dom-navigatoruabrandversion-brand) | `DOMString` | via NavigatorUAData.brands |  | string [idl-only] | `ua-client-hints/` |
| [`NavigatorUABrandVersion.version`](https://wicg.github.io/ua-client-hints/#dom-navigatoruabrandversion-version) | `DOMString` | via NavigatorUAData.brands |  | string [idl-only] | `ua-client-hints/` |
| [`NavigatorUAData.brands`](https://wicg.github.io/ua-client-hints/#dom-navigatoruadata-brands) | `FrozenArray<NavigatorUABrandVersion>` | Window, Worker | no | array; items: NavigatorUABrandVersion {brand, version}; versionType: significant version; grease: {"count":1,"brandMaxBytes":20,"brandChars":"ASCII alpha and SP, with GREASE characters ' ()-./:;=?_' interleaved","orderRandomized":true}; sameArrayPerGlobal: true [spec-rule] | `ua-client-hints/` |
| [`NavigatorUAData.getHighEntropyValues()`](https://wicg.github.io/ua-client-hints/#dom-navigatoruadata-gethighentropyvalues) | `Promise<UADataValues>` | Window, Worker | no | promise; promise: true; interface: UADataValues; alwaysIncludes: ["brands","mobile","platform"]; hints: ["architecture","bitness","formFactors","fullVersionList","model","platformVersion","uaFullVersion","wow64"] [spec-rule] | `ua-client-hints/` |
| [`NavigatorUAData.mobile`](https://wicg.github.io/ua-client-hints/#dom-navigatoruadata-mobile) | `boolean` | Window, Worker | no | boolean; equals: user agent mobileness [spec-rule] | `ua-client-hints/` |
| [`NavigatorUAData.platform`](https://wicg.github.io/ua-client-hints/#dom-navigatoruadata-platform) | `DOMString` | Window, Worker | no | string; equals: platform brand (OS commercial name); examples: ["Windows","macOS","Linux","Android","iOS","Chrome OS"]; derivedFrom: os.name [spec-rule] | `ua-client-hints/` |
| [`NavigatorUAData.toJSON()`](https://wicg.github.io/ua-client-hints/#dom-navigatoruadata-tojson) | `UALowEntropyJSON` | Window, Worker | no | object; interface: UALowEntropyJSON [idl-only] | `ua-client-hints/` |
| [`UADataValues.architecture`](https://wicg.github.io/ua-client-hints/#dom-uadatavalues-architecture) | `DOMString` | via NavigatorUAData.getHighEntropyValues() |  | string; enum: ["x86","arm",""]; note: must be bucketed; UAs should return '' or a fictitious value unless binary downloads per architecture are likely; derivedFrom: os.arch [spec-rule] | `ua-client-hints/` |
| [`UADataValues.bitness`](https://wicg.github.io/ua-client-hints/#dom-uadatavalues-bitness) | `DOMString` | via NavigatorUAData.getHighEntropyValues() |  | string; examples: ["32","64",""]; derivedFrom: os.arch [spec-rule] | `ua-client-hints/` |
| [`UADataValues.brands`](https://wicg.github.io/ua-client-hints/#dom-uadatavalues-brands) | `sequence<NavigatorUABrandVersion>` | via NavigatorUAData.getHighEntropyValues() |  | array; items: NavigatorUABrandVersion [idl-only] | `ua-client-hints/` |
| [`UADataValues.formFactors`](https://wicg.github.io/ua-client-hints/#dom-uadatavalues-formfactors) | `sequence<DOMString>` | via NavigatorUAData.getHighEntropyValues() |  | array; items: DOMString [idl-only] | `ua-client-hints/` |
| [`UADataValues.fullVersionList`](https://wicg.github.io/ua-client-hints/#dom-uadatavalues-fullversionlist) | `sequence<NavigatorUABrandVersion>` | via NavigatorUAData.getHighEntropyValues() |  | array; items: NavigatorUABrandVersion; versionType: full version; note: same brands (including GREASE) with full versions [spec-rule] | `ua-client-hints/` |
| [`UADataValues.mobile`](https://wicg.github.io/ua-client-hints/#dom-uadatavalues-mobile) | `boolean` | via NavigatorUAData.getHighEntropyValues() |  | boolean [idl-only] | `ua-client-hints/` |
| [`UADataValues.model`](https://wicg.github.io/ua-client-hints/#dom-uadatavalues-model) | `DOMString` | via NavigatorUAData.getHighEntropyValues() |  | string; rule: should be '' when mobileness is false [spec-rule] | `ua-client-hints/` |
| [`UADataValues.platform`](https://wicg.github.io/ua-client-hints/#dom-uadatavalues-platform) | `DOMString` | via NavigatorUAData.getHighEntropyValues() |  | string [idl-only] | `ua-client-hints/` |
| [`UADataValues.platformVersion`](https://wicg.github.io/ua-client-hints/#dom-uadatavalues-platformversion) | `DOMString` | via NavigatorUAData.getHighEntropyValues() |  | string; algorithm: get the platform version: '' for Linux/Fuchsia; Windows 10+: Windows.Foundation.UniversalApiContract version as a unified platform version string; macOS: maj...; derivedFrom: os.name, os.version, os.build [spec-rule] | `ua-client-hints/` |
| [`UADataValues.uaFullVersion`](https://wicg.github.io/ua-client-hints/#dom-uadatavalues-uafullversion) | `DOMString` | via NavigatorUAData.getHighEntropyValues() |  | string [idl-only] | `ua-client-hints/` |
| [`UADataValues.wow64`](https://wicg.github.io/ua-client-hints/#dom-uadatavalues-wow64) | `boolean` | via NavigatorUAData.getHighEntropyValues() |  | boolean; equals: 32-bit binary on 64-bit Windows [spec-rule] | `ua-client-hints/` |
| [`UALowEntropyJSON.brands`](https://wicg.github.io/ua-client-hints/#dom-ualowentropyjson-brands) | `sequence<NavigatorUABrandVersion>` | via NavigatorUAData.toJSON() |  | array; items: NavigatorUABrandVersion [idl-only] | `ua-client-hints/` |
| [`UALowEntropyJSON.mobile`](https://wicg.github.io/ua-client-hints/#dom-ualowentropyjson-mobile) | `boolean` | via NavigatorUAData.toJSON() |  | boolean [idl-only] | `ua-client-hints/` |
| [`UALowEntropyJSON.platform`](https://wicg.github.io/ua-client-hints/#dom-ualowentropyjson-platform) | `DOMString` | via NavigatorUAData.toJSON() |  | string [idl-only] | `ua-client-hints/` |

## Member-level WPT files (filename or text match)

- `navigator.userAgentData`: `ua-client-hints/idlharness.https.any.js`, `ua-client-hints/useragentdata.https.any.js`
- `NavigatorUABrandVersion.brand`: `ua-client-hints/useragentdata.https.any.js`
- `NavigatorUABrandVersion.version`: `ua-client-hints/useragentdata.https.any.js`
- `NavigatorUAData.brands`: `ua-client-hints/useragentdata.https.any.js`
- `NavigatorUAData.getHighEntropyValues()`: `ua-client-hints/useragentdata.https.any.js`
- `NavigatorUAData.mobile`: `ua-client-hints/useragentdata.https.any.js`
- `NavigatorUAData.platform`: `ua-client-hints/useragentdata.https.any.js`
- `NavigatorUAData.toJSON()`: `ua-client-hints/useragentdata.https.any.js`
- `UADataValues.architecture`: `ua-client-hints/useragentdata.https.any.js`
- `UADataValues.brands`: `ua-client-hints/useragentdata.https.any.js`
- `UADataValues.mobile`: `ua-client-hints/useragentdata.https.any.js`
- `UADataValues.platform`: `ua-client-hints/useragentdata.https.any.js`
- `UADataValues.platformVersion`: `ua-client-hints/useragentdata.https.any.js`
- `UADataValues.wow64`: `ua-client-hints/useragentdata.https.any.js`
- `UALowEntropyJSON.brands`: `ua-client-hints/useragentdata.https.any.js`
- `UALowEntropyJSON.mobile`: `ua-client-hints/useragentdata.https.any.js`
- `UALowEntropyJSON.platform`: `ua-client-hints/useragentdata.https.any.js`
