# R12 notes (research sub-agent, first pass 2026-12-20)

## What was searched and fetched
All downloads went through `fetchCached` into `.cache/sources/a11y-roles/` (38 files, ~9 MB):
- Playwright `v1.66.1` (tag commit `4222ebe7f99e30789ee65f29b14ac9f29f7ff9bd`): `packages/injected/src/{roleUtils,roleSelectorEngine,injectedScript}.ts`, `packages/isomorphic/{locatorUtils,stringUtils}.ts`, `packages/playwright-core/src/server/{chromium/crInput,crPage,crDragDrop,crBrowser,firefox/ffInput,ffPage,webkit/wkInput,wkPage,bidi/bidiInput,bidiPage}.ts`. The role code moved from `packages/playwright-core/src/server/injected/` (older releases) to `packages/injected/src/`.
- Chromium `159.0.8154.112` (GitHub mirror `chromium/chromium`, cited as `chromium/src`): `third_party/blink/renderer/core/html/aria_properties.json5`, `modules/accessibility/{ax_node_object,ax_object,inspector_accessibility_agent,inspector_type_builder_helper}.cc`, `build/scripts/make_ax_utilities.py` + `templates/ax_utilities_generated_roles.cc.tmpl`, `ui/accessibility/ax_enums.mojom`, `content/browser/devtools/protocol/input_handler.cc`.
- Firefox `FIREFOX_162_0_1_RELEASE`: `accessible/base/{RoleMap.inc,HTMLMarkupMap.inc,ARIAMap.cpp}`, `accessible/html/{HTMLElementAccessibles,HTMLFormControlAccessible,HTMLTableAccessible,HTMLListAccessible,HTMLSelectAccessible,HTMLLinkAccessible,HTMLImageMapAccessible}.cpp`, `accessible/generic/FormControlAccessible.cpp`. `RoleMap.h`/`HTMLMarkupMap.h` named in the brief do not exist at this tag; they are `.inc` files now (found through the GitHub contents API listing of `accessible/base`).
- W3C editor's drafts (retrieved 2026-12-20, no tags; cached under revision `ed-2026-12-20`): HTML-AAM, Core-AAM, WebDriver BiDi, WebDriver. accname and DOM were read for prose citations only (not cached by the collector; copies were in the session scratchpad and deleted).
- Local package `devtools-protocol` 0.0.1778351 (`json/browser_protocol.json`).
- Existence checks only (HTTP HEAD, nothing stored): Chromium `ui/accessibility/platform/ax_platform_node_{win,auralinux}.cc`, `ax_platform_node_cocoa.mm`, `browser_accessibility_manager.cc`, `ax_mode.h`, `blink_ax_tree_source.cc`; Gecko `accessible/windows/uia/uiaRawElmProvider.cpp`, `windows/msaa/MsaaAccessible.cpp`, `atk/AccessibleWrap.cpp`, `mac/mozAccessible.mm`, `base/nsAccessibilityService.cpp`. `ax_mode.h` lines 36-60 and `accessibility_features.cc` UIA flags were read from a streamed fetch (not stored); cite them as source at the pin.

## What was found (key findings)
1. Playwright 1.66.1 computes roles, names and hidden state for `getByRole` and `ariaSnapshot` in its injected script from DOM + computed style; it does not read the browser accessibility tree, and `page.accessibility` is gone at this tag. Lite-mode locator parity therefore depends on DOM/CSSOM fidelity, not on AX-tree fidelity.
2. `getByRole` name matching: whitespace-normalised, case-insensitive substring by default, case-sensitive full match with `exact: true`; hidden elements skipped unless `includeHidden`; `inert` is not consulted.
3. CDP reports ARIA role names when the internal role maps back through the generated `InternalRoleToAriaRole` (from `aria_properties.json5`), else `internalRole` names; the collector reproduces this mapping and the local probe agrees on every checked case.
4. Engines and Playwright disagree on: `img` (`img` vs CDP `image`), header/footer inside sectioning content (none vs `sectionheader`/`sectionfooter`), unnamed `section` (none vs `generic`), `svg` (`img` vs internal `SvgRoot`), `dl` (none vs internal `DescriptionList` vs HTML-AAM `list`), date/time/colour inputs (`textbox` fallback vs internal roles), single-`th` tables (layout table), `html` (`document` vs `generic`).
5. Gecko's `RoleMap.inc` is a complete per-platform role table (MSAA, IA2, UIA control type, ATK, NSAccessibility role/subrole, Android, name rule) for 143 roles; Chromium's equivalent lives in the platform node files and is not yet extracted.
6. CDP input is trusted (RenderWidgetHost forwarding) but focuses the widget before each injected event; `Input.insertText` produces no key events; WebDriver HTTP-only sessions suppress `beforeunload` prompts (spec); Playwright's capture-phase hit-target listeners swallow mis-hit trusted events.
7. BiDi `locateNodes` accessibility locator: exact role and name equality, no hidden filtering, walks element children (`browsingContext.AccessibilityLocator`).
8. Local Edge 159.0.4402.55: `<input type=checkbox switch>` is `checkbox` (Blink's `HTMLSwitchAttributeEnabled` runtime flag is off in this build); content in `display:contents` stays exposed; `inert`, `aria-hidden`, `content-visibility:hidden`, `visibility:hidden` and `display:none` produce distinct ignored reasons.

## Local probe (dev-win11-local)
- Ran `node tools/collectors/a11y-roles/probe-cdp-axtree.mjs --exe "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" --host dev-win11-local --name edge` against Edge 159.0.4402.55 (installed on this host; the profile pin is 159.0.4402.72), headless (`--headless=new`), temporary profile deleted afterwards. Raw output: `research/accessibility/probes/dev-win11-local/edge-159.0.4402.55/*.json`. It is a prototype of the reference-host probe, recorded as `captured-local-prototype`, and does not count towards R12.1.

## Assumptions
- Chromium source is cited as repo `chromium/src` and downloaded from the GitHub mirror `chromium/chromium` at the same tag (pins.json names both).
- Editor's drafts have no revision; their records use `kind: spec` with the section anchor and `checked: 2026-12-20`; the cache directory is `ed-2026-12-20`.
- Native-role extraction from `NativeRoleIgnoringAria` is a line-based heuristic (if-scope tracking). Roles returned by helpers are recorded as `fn:<Helper>` (e.g. `fn:ButtonRoleType`, `fn:DetermineTableCellRole`) and flagged `conditional`. HTML class names map to tags through a fixed table in the collector (`classToTags`).
- Gecko `HTMLMarkupMap` entries whose role is `0` take roles from the `NativeRole()` of the accessible classes they create (8 extracted files); roles mentioned inside lambda conditions (e.g. `NOTHING` in the `a` creator) are included and the record is flagged `conditional`.
- HTML-AAM ARIA roles are parsed from the cell text ("X role") filtered to Core-AAM role names; where the cell's links disagree with the text (e.g. `details` links `role-map-generic` but says "group role") the links are kept in `mapping.ariaRoleLinks`.
- `input-mechanisms.json` and `tree-captures.json` are hand-curated (generated once from small scripts in the session scratchpad); they are the source of truth, not regenerated by the collector.

## Blocked / gaps (for the living-track re-runs)
- R12.1 tree captures on the reference host pool for Chrome/Edge/Brave (Windows 11) and Chrome/Firefox (Ubuntu 24.04) by every method, incl. UIA, MSAA/IA2 and AT-SPI platform trees: needs reference hosts.
- WebKit/Safari source tables: no Safari tag in `research/pins.json` (needs R2/R5 resolution; request: add a WebKit Safari-branch tag to pins).
- Chromium per-platform role tables (`ax_platform_node_win.cc`, `_auralinux.cc`, `_cocoa.mm`) not extracted yet.
- Gecko input-type roles that depend on frame types (`nsAccessibilityService.cpp`) not extracted.
- Brave: assumed identical to Chromium 159 for accessibility (no brave-core accessibility patches looked for).
- Input-trust, drag, file, dialog and download probes: designed in `input-mechanisms.json`, not run.
- Puppeteer 26.3.0 `aria/` selector source not read (described as using CDP `queryAXTree`; mark for confirmation).
- Request to the WebDriver/R14 owner: the HTTP-only-session `beforeunload` suppression is an automation indicator candidate for R14.
