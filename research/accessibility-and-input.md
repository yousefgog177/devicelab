# Accessibility and input (track R12, first pass 2026-12-20)

Status: draft, written by the R12 research sub-agent. Every statement below points to a record under `research/accessibility/` or to a pinned source. Pins: Chromium `159.0.8154.112`, Firefox `FIREFOX_162_0_1_RELEASE`, Playwright `v1.66.1` (commit `4222ebe7f99e30789ee65f29b14ac9f29f7ff9bd`), devtools-protocol `0.0.1778351`; W3C editor's drafts retrieved 2026-12-20. WebKit is not covered at source level because `research/pins.json` has no Safari/WebKit tag yet (see notes).

## 1. Records written

| File | Contents | Producer |
|---|---|---|
| `accessibility/playwright-role-engine.json` | Playwright implicit role per HTML element and input type, valid role list, state-option role lists (checked, pressed, selected, expanded, level, disabled), name-from-content role lists, global ARIA attributes, ignored tags, `getByRole` option-to-selector rules | collector `a11y-roles` |
| `accessibility/chromium-ax-roles.json` | Blink ARIA role table (`aria_properties.json5`: internal roles, nameFrom, superclasses, implicit values), native element roles from `AXNodeObject::NativeRoleIgnoringAria`, the `ax::mojom::Role` enum | collector |
| `accessibility/gecko-roles.json` | `RoleMap.inc` (per Gecko role: MSAA, IA2, UIA control type, ATK, NSAccessibility role/subrole, Android class, name rule), `ARIAMap.cpp` (ARIA role to Gecko role), `HTMLMarkupMap.inc` (element to accessible class and role), `NativeRole()` of the HTML accessible classes | collector |
| `accessibility/aam-mappings.json` | HTML-AAM element mappings and Core-AAM role mappings (ARIA, computed role, MSAA+IA2, UIA, ATK/AT-SPI, AX API) | collector |
| `accessibility/role-comparison.json` | Derived: per element, Playwright role vs Chromium internal role and the role name CDP reports vs Gecko role vs HTML-AAM, with agreement flags | collector |
| `accessibility/cdp-accessibility-domain.json` | CDP `Accessibility` domain commands, events and types (incl. `AXPropertyName` with the ignored reasons) | collector |
| `accessibility/automation-input-surface.json` | CDP input, file, dialog and download commands/events; WebDriver BiDi `input.*`, `browsingContext.*` prompt/download/locate commands, `browser.setDownloadBehavior` and `setFileDialogBehavior`; WebDriver classic endpoints; the protocol calls Playwright makes per engine | collector |
| `accessibility/input-mechanisms.json` | Hand-curated: 20 input/interaction mechanisms with trust basis, page-visible side effects and the probe that confirms them | this pass |
| `accessibility/tree-captures.json` | Reference suite (6 pages, 169 probe points) and the capture plan: one record per M1 browser × OS × capture method (`needs-probe`), plus one local prototype capture | this pass |
| `accessibility/reference-suite/*.html` | The reference pages, every probe point marked `data-ax="<id>"` | this pass |
| `accessibility/probes/dev-win11-local/edge-159.0.4402.55/*.json` | Raw output of the CDP prototype probe on this dev host | `tools/collectors/a11y-roles/probe-cdp-axtree.mjs` |

## 2. How each browser builds its accessibility tree

### Chromium (Blink + browser process)
- The renderer keeps an `AXObjectCacheImpl` of `AXObject`/`AXNodeObject`s built from DOM and layout; `BlinkAXTreeSource` serializes it to a `ui::AXTree` that the browser process mirrors (`third_party/blink/renderer/modules/accessibility/blink_ax_tree_source.cc`, `ui/accessibility/platform/browser_accessibility_manager.cc` at the pin).
- The tree is only built when an accessibility mode is on. `ui/accessibility/ax_mode.h` (lines 36-60): `kNativeAPIs` means a platform AT client is present, `kWebContents` makes the renderer generate the tree ("the minimum mode required in order for web contents to be accessible"), `kInlineTextBoxes` adds line/word boxes. CDP `Accessibility.enable` attaches an AX cache for the inspected document (`inspector_accessibility_agent.cc`).
- Role computation: an explicit `role` attribute is resolved through the generated `AriaRoleToInternalRole` table, whose input is `third_party/blink/renderer/core/html/aria_properties.json5` (build rule `make_core_generated_ax_utilities`, script `make_ax_utilities.py`); otherwise `AXNodeObject::NativeRoleIgnoringAria()` maps the element (`ax_node_object.cc` lines 2413-2930). Extracted: 128 native element entries (incl. per-`input` type and MathML) and 144 ARIA role entries (abstract ones included).
- Native roles without an ARIA counterpart stay internal (`kDate`, `kDateTime`, `kInputTime`, `kColorWell`, `kLabelText`, `kLegend`, `kAbbr`, `kFigcaption`, `kLayoutTable`, `kDisclosureTriangle`, `kDisclosureTriangleGrouped`, `kIframe`, `kAudio`, `kVideo`, `kRuby`, `kMathML*`, ...). Tables go through a data-table heuristic (`IsDataTable()` → `kTable` or `kLayoutTable`), `<li>` can become `kNone` (`ShouldIgnoreListItem`), `<summary>` becomes a disclosure triangle, `<input type=checkbox switch>` becomes `kSwitch` only when `RuntimeEnabledFeatures::HTMLSwitchAttributeEnabled()`.
- Platform exposure is in `ui/accessibility/platform/`: `ax_platform_node_win.cc` (MSAA/IA2 and UIA), `ax_platform_node_auralinux.cc` (ATK → AT-SPI), `ax_platform_node_cocoa.mm` (NSAccessibility). These per-platform role tables are not yet extracted (gap, see notes).

### Gecko
- `nsAccessibilityService` creates a `LocalAccessible` per DOM node from `HTMLMarkupMap.inc` (element → creator function and role) and the ARIA map (`ARIAMap.cpp`, `sWAIRoleMaps`, binary-searched, alphabetical); unmapped ARIA roles are exposed through the `xml-roles` object attribute (comment in `ARIAMap.cpp` lines 25-36). Content processes send the tree to the parent as a cache of `RemoteAccessible`s.
- `RoleMap.inc` is the single table that maps each Gecko role to every platform: `ROLE(geckoRole, stringRole, ariaRole, atkRole, macRole, macSubrole, msaaRole, ia2Role, androidClass, iosIsElement, uiaControlType, nameRule)` (header comment lines 6-9). Extracted: 143 roles. Example: `PUSHBUTTON` → `ATK_ROLE_PUSH_BUTTON`, `NSAccessibilityButtonRole`, `ROLE_SYSTEM_PUSHBUTTON`, `UIA_ButtonControlTypeId`, name rule `eNameFromSubtreeRule` (lines 423-434). This is directly usable as lite mode's platform-role table for a Firefox profile.
- Platform layers: `accessible/windows/msaa` (MSAA/IA2), `accessible/windows/uia` (native UIA provider, `uiaRawElmProvider.cpp`), `accessible/atk`, `accessible/mac` (all present at the pin).
- Differences visible in the extraction: `<header>/<footer>` map to `HTMLHeaderOrFooterAccessible` whose `NativeRole()` picks `LANDMARK`, `SECTION_HEADER` or `SECTION_FOOTER` by context; `<section>` → `REGION` or `SECTION`; `<form>` → `FORM` or `FORM_LANDMARK`; input roles largely come from the frame type and the form-control classes (`CheckboxAccessible`, `HTMLButtonAccessible`, `HTMLRadioButtonAccessible`, date/time editors), so per-type input roles need the probe.

### WebKit
Not source-read in this pass: Safari/WebKit has no pinned tag in `research/pins.json`. The planned extraction is `Source/WebCore/accessibility/AccessibilityObject.cpp` (ARIA role map), `AccessibilityNodeObject.cpp` (native roles) and `Source/WebCore/accessibility/mac/WebAccessibilityObjectWrapperMac.mm` (AX API roles) at the Safari-branch tag once R2/R5 resolve it. Playwright's own comment records one WebKit difference: `<svg>` gets no role in Safari but still has a computed name (`roleUtils.ts` lines 162-165).

## 3. Role-based locators

### Playwright `getByRole` (v1.66.1)
- `getByRole(role, options)` compiles to `internal:role=<role>[checked=..][disabled=..][selected=..][expanded=..][include-hidden=..][level=..][name="..."i|s][description=..][pressed=..]` (`packages/isomorphic/locatorUtils.ts` lines 69-90). Strings get suffix `i` (default) or `s` (`exact: true`) (`stringUtils.ts` line 125).
- The engine (`packages/injected/src/roleSelectorEngine.ts`) runs in the page's utility world and walks `querySelectorAll('*')` of the scope and every open shadow root. For each element: computed role must equal the requested role; state options are checked with `getAriaSelected/Checked/Pressed/Expanded/Level/Disabled`; elements hidden for ARIA are dropped unless `includeHidden`; the accessible name (whitespace-normalised: U+200B and U+00AD removed, runs collapsed, trimmed) is matched case-insensitively as a substring (`internal:role` turns `=`+`i` into `*=`) or, with `exact: true`, case-sensitively and in full. Regex names are matched with the regex.
- Role computation is Playwright's own (`roleUtils.ts`): explicit role = first token found in Playwright's 83-role `validRoles` list; `none`/`presentation` fall back to the implicit role when the element is focusable or has a global ARIA attribute (ARIA 1.2 conflict resolution); presentation is inherited into `li`, `td/th/tr`, `thead/tbody/tfoot`, `dt/dd` from a presentational parent. Implicit roles come from the 62-entry `kImplicitRoleByTagName` table (plus `inputTypeToRole`; 77 implicit-role records in all) (HTML-AAM based), with Chromium-compatible choices for `<svg>` (`img`), `<input type=file>` (`button`) and single-cell `<th>`.
- Hidden for ARIA (`isElementHiddenForAria`): `style`, `script`, `noscript`, `template`; `display:none` or `aria-hidden="true"` on self or ancestor; `visibility` not visible (except `option` in `select` and `slot`); `display:contents` with no visible child; light-DOM children of a shadow host that are not slotted. Not implemented per its own comment: children of "children presentational" roles. `inert` is not consulted.
- Consequence for devicelab: **role locators do not read the browser's accessibility tree at all.** Playwright 1.66.1 no longer has `page.accessibility` (no `crAccessibility.ts`/`ffAccessibility.ts`/`wkAccessibility.ts` at the tag); `page.ariaSnapshot()` is computed by the same injected code. Lite mode passes `getByRole` and `ariaSnapshot` if its DOM, `getComputedStyle`, shadow DOM, `checkVisibility`-equivalent style and `elementsFromPoint` behave like the browser's; matching the browser AX tree matters for the CDP domain, WebDriver computed role/label, BiDi `locateNodes` and the platform APIs.

### Other role/name query paths
| Path | Where computed | Matching |
|---|---|---|
| CDP `Accessibility.queryAXTree(accessibleName, role)` | Browser AX tree | exact name, role name as reported by `AXObject::RoleName`; walks `ChildrenIncludingIgnored`; a shadow root as start node is replaced by its host (`inspector_accessibility_agent.cc` lines 430-505) |
| WebDriver `GET /session/{id}/element/{id}/computedrole` and `/computedlabel` | Browser AX tree | returns the computed role and label of one element (`automation-input-surface.json`, `webdriver:get-computed-role`, `get-computed-label`) |
| WebDriver BiDi `browsingContext.locateNodes` with `{type:"accessibility", value:{role?, name?}}` | Browser computed role and accessible name | exact equality on each given field; recursive walk over element children of the start nodes; no hidden filter and no substring matching (spec "collect nodes using accessibility attributes") |
| Puppeteer `aria/` selectors | unverified: Puppeteer 26.3.0 source not read in this pass (expected to use CDP `queryAXTree`) | — |

## 4. CDP Accessibility domain (devtools-protocol 0.0.1778351)
- Whole domain is experimental. Commands: `enable`, `disable`, `getPartialAXTree`, `getFullAXTree(depth?, frameId?)`, `getRootAXNode`, `getAXNodeAndAncestors`, `getChildAXNodes`, `queryAXTree`; events `loadComplete`, `nodesUpdated` (`cdp-accessibility-domain.json`).
- `getFullAXTree` is a breadth-first walk from the root over unignored children, adding ignored-but-included nodes with `follow_ignored` (`WalkAXNodesToDepth`, lines 102-130), so the result contains ignored nodes with `ignored: true` and `ignoredReasons`.
- `AXNode.role` is `{type:"role"}` with the ARIA name when the internal role maps back to an ARIA role, else `{type:"internalRole"}` with the enum name without `k`; `chromeRole` always carries the numeric internal role (`inspector_type_builder_helper.cc` lines 234-246; `AXObject::RoleName`, `ax_object.cc` lines 9175-9188). The back-mapping is the generated `InternalRoleToAriaRole`: non-abstract, non-deprecated roles map their first internal role (default `k` + capitalised name) and any additional internal roles back to the ARIA name (`make_ax_utilities.py` lines 183-243, template `ax_utilities_generated_roles.cc.tmpl` lines 66-92). The collector reproduces this to predict CDP role names (`role-comparison.json`, field `chromium.cdpRoleNames`); the local probe confirmed the predictions it could check (e.g. `<img>` → `image`, `<ul>` → `list`, `<input type=date>` → internal `Date`).
- Ignored reasons are the tail of `AXPropertyName`: `activeFullscreenElement, activeModalDialog, activeAriaModalDialog, ariaHiddenElement, ariaHiddenSubtree, emptyAlt, emptyText, inertElement, inertSubtree, labelContainer, labelFor, notRendered, notVisible, presentationalRole, probablyPresentational, inactiveCarouselTabContent, uninteresting`.

## 5. Platform APIs and the AAM mappings
- Core-AAM gives, per ARIA role, the MSAA+IA2 role, UIA control type, ATK/AT-SPI role and AX API role/subrole (97 role tables extracted); HTML-AAM gives the same per HTML element (146 element tables, incl. variants such as `header-ancestorbody`, `img-empty-alt`, `select-combobox`). Example (Core-AAM `button`): `ROLE_SYSTEM_PUSHBUTTON`, UIA `Button`, ATK `ROLE_PUSH_BUTTON`, `AXButton` with no subrole.
- Accessible name computation is accname (steps in order: hidden-not-referenced, `aria-labelledby` (referenced hidden nodes are included), embedded control, `aria-label`, host-language label (`label`, `alt`, `caption`, `legend`, ...), name from content (incl. `::before`/`::after` and `::marker`, shadow roots and slots), text node, recursion, tooltip (`title`)); ids `comp_*` in https://w3c.github.io/accname/.
- For lite mode, the platform tree a screen-reader model sees is (role per engine) × (engine's platform table): Gecko's is `RoleMap.inc` (extracted); Chromium's is in `ax_platform_node_win.cc`/`_auralinux.cc`/`_cocoa.mm` (to extract); the AAM tables are the spec baseline to diff both against.

## 6. Where the engines disagree (desk extraction + local Edge prototype)
From `role-comparison.json` (77 elements with a Playwright role; 44 agree exactly with the CDP role name, 71 agree with HTML-AAM) and the local Edge 159.0.4402.55 CDP capture (`probes/dev-win11-local/...`):

| Element / case | Playwright | Chromium CDP role | HTML-AAM |
|---|---|---|---|
| `<html>` | `document` | `generic` (collector prediction from `kGenericContainer`) | `generic` |
| `<img alt="x">` | `img` | `image` | `img`/`image` |
| `<header>`/`<footer>` inside `<article>` | none | `sectionheader`/`sectionfooter` | `sectionheader`/`sectionfooter` |
| `<section>` without a name | none | `generic` | `generic` |
| `<svg>` | `img` | internal `SvgRoot` (name kept) | see comments (SVG-AAM) |
| `<dl>` | none | internal `DescriptionList` | `list` |
| `<input type=date/time/month/week/datetime-local/color>` | `textbox` (fallback) | internal `Date`/`InputTime`/`DateTime`/`ColorWell` | no corresponding role |
| `<label>`, `<legend>`, `<abbr>`, `<figcaption>` | none | internal `LabelText`/`Legend`/`Abbr`/`Figcaption` | none / `caption` |
| single-row table with one `<th>` | none | `LayoutTable` + `LayoutTableCell` | — |
| `<input type=checkbox switch>` | `checkbox` | `checkbox` (switch flag off in Edge 159) | — |
| `<summary>` | none | internal `DisclosureTriangle(Grouped)` | no corresponding role |
| `<a>` without href | none | ignored (`uninteresting`) | `generic` |
| `<div aria-live=polite>`, `contenteditable` div | none | `generic` | `generic` |

Lite mode therefore needs two role functions: Playwright's (for locators and `ariaSnapshot`, already JavaScript) and the engine's (for CDP/WebDriver/BiDi/platform trees), selected by profile browser.

## 7. Input automation
Records: `input-mechanisms.json`; protocol surface: `automation-input-surface.json`.
- **Trusted events.** DOM: `isTrusted` is false for anything dispatched with `dispatchEvent()` and true only for user-agent-dispatched events (`click()` is the legacy exception) (https://dom.spec.whatwg.org/#dom-event-istrusted). WebDriver requires that actions it generates "have the isTrusted attribute set to true" and recommends creating them in the browser implementation (https://w3c.github.io/webdriver/#actions). CDP `Input.dispatchMouseEvent/KeyEvent/TouchEvent` forward a `blink::WebInputEvent` through `RenderWidgetHost::ForwardMouseEvent`/`ForwardKeyboardEventWithCommands` into the normal renderer pipeline, tagged with the browser-internal modifier `kFromDebugger` (`content/browser/devtools/protocol/input_handler.cc` lines 94-99, 760-810, 840-860).
- **Side effects a page can observe.** the CDP input injector calls `widget_host_->Focus()` before forwarding each injected event (lines 725, 765, 790, 821), so a background tab or unfocused window gains focus; `Input.insertText` commits text through `ImeCommitText` with no key events; `imeSetComposition` drives composition events without the `keydown` 229 events a real Windows IME emits (needs probe); WebDriver HTTP-only sessions never show `beforeunload` prompts (spec, user prompts section); Playwright adds capture-phase `window` listeners for `mousemove, pointerdown/up, mousedown/up, click, auxclick, dblclick, contextmenu, touchstart/end/cancel` in its utility world and, if the first trusted event of an action hits another element, calls `preventDefault/stopPropagation/stopImmediatePropagation` and retries (`injectedScript.ts` lines 209-212, 1153-1215, 1502-1510).
- **Per engine (from Playwright's own calls):** Chromium uses CDP `Input.*`, `Input.setInterceptDrags`/`dragIntercepted`/`dispatchDragEvent` for drag and drop, `DOM.setFileInputFiles` + `Page.setInterceptFileChooserDialog`, `Page.javascriptDialogOpening` + `handleJavaScriptDialog`, `Browser.setDownloadBehavior` (`allowAndName`/`deny`, events enabled). Stock Firefox (and Chromium via BiDi) uses `input.performActions`, `input.setFiles`, `input.fileDialogOpened`, `browsingContext.userPromptOpened/handleUserPrompt`, `browsingContext.downloadWillBegin/downloadEnd`. Playwright's patched Firefox (Juggler) and WebKit use their own `Page.dispatch*`/`Input.dispatch*` methods.
- **Hit testing.** Browser side: CDP `DOM.getNodeForLocation`, `getContentQuads`, `scrollIntoViewIfNeeded`. Playwright side: `expectHitTarget` checks `elementsFromPoint`/`elementFromPoint` through each shadow root with workarounds for `display:contents` (crbug 1342092) and WebKit's shadow-host ordering.
- **OS-level input** (uinput, SendInput, CGEventPost) and devicelab's IME engines (TSF TIP, IBus, InputMethodKit) are R13 mechanisms; R12's input-trust probe compares each protocol path above with the OS path.

## 7a. Planned probes (needs-probe)
- **Tree-capture probe** (`tree-captures.json`): for each reference page and each M1 browser × OS (Chrome/Edge/Brave on Windows 11; Chrome/Firefox on Ubuntu 24.04), capture CDP `getFullAXTree` + per-element `getPartialAXTree` (Chromium family), Playwright `ariaSnapshot` and `getByRole` round trips, WebDriver computed role/label, BiDi `locateNodes` accessibility, and the platform tree (UIA and MSAA/IA2 on Windows, AT-SPI on Linux). Headed and headless, ordinary and automation-default sessions. Output per `data-ax` id; diff across methods and browsers.
- **Input-trust probe** (`input-mechanisms.json`): listener page logs `isTrusted`, event order, pointer fields (`pointerId`, `pressure`, `width/height`, `movementX/Y`), `detail`, `timeStamp` deltas, `sourceCapabilities` and focus for each protocol path, against OS-level injection on the same host.
- **Drag, file, dialog and download probes** as described in each record.

## 8. Open questions for the living track
1. Extract Chromium's per-platform role tables (`ax_platform_node_win.cc` IA2/UIA, `_auralinux.cc` ATK, `_cocoa.mm`) into records comparable with Gecko's `RoleMap.inc`.
2. WebKit at a pinned Safari-branch tag.
3. Gecko native roles that come from frame types (input types) — needs probe or `nsAccessibilityService.cpp` reading.
4. Firefox ignored-node semantics and name computation differences (no CDP; via BiDi/WebDriver and AT-SPI captures).
5. Whether the Playwright utility-world hit-target listeners are observable from the main world beyond swallowed events (probe).
