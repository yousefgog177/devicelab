# navigator.language and navigator.languages

Track R1 record group `navigator-language` (review: draft). Machine-readable records: [`navigator-language.json`](navigator-language.json). Profile fields: `locale`, `browser.settings.languages`.

## Summary

navigator.language returns a valid BCP 47 tag for a plausible language or the user's most preferred language; navigator.languages returns a frozen array of tags with the most preferred first, whose first entry equals navigator.language. Both return the WebDriver BiDi emulated language when one is set. A languagechange event fires when preferences change.

Sources:
- spec: https://html.spec.whatwg.org/multipage/system-state.html#language-preferences (section 8.10.1.2)

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`navigator.language`](https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-language) | `DOMString` | Window, Worker | no | string; format: valid BCP 47 language tag; equals: WebDriver BiDi emulated language if set, else the user's most preferred (or a plausible) language; derivedFrom: browser.settings.languages[0], locale [spec-rule] | `html/dom/` `html/webappapis/system-state-and-capabilities/` `html/webappapis/system-state-and-capabilities/the-navigator-object/` +2 |
| [`navigator.languages`](https://html.spec.whatwg.org/multipage/system-state.html#dom-navigator-languages) | `FrozenArray<DOMString>` | Window, Worker | no | array; items: valid BCP 47 language tag; invariant: languages[0] === language; frozen: true; derivedFrom: browser.settings.languages [spec-rule] | `html/dom/` `html/webappapis/system-state-and-capabilities/` `html/webappapis/system-state-and-capabilities/the-navigator-object/` |

## Member-level WPT files (filename or text match)

- `navigator.language`: `html/webappapis/system-state-and-capabilities/the-navigator-object/get-navigatorlanguage-manual.html`, `html/webappapis/system-state-and-capabilities/the-navigator-object/navigatorlanguage.html`, `workers/interfaces/WorkerUtils/navigator/language.html`
- `navigator.languages`: `html/webappapis/system-state-and-capabilities/the-navigator-object/navigatorlanguage.html`
