# Media queries: matchMedia() and the media features a profile sets

Track R1 record group `media-queries` (review: draft). Machine-readable records: [`media-queries.json`](media-queries.json). Profile fields: `display.ref`, `display.viewport`, `input.pointer`, `input.hover`, `input.touch`, `theme.colorScheme`, `theme.contrast`, `theme.forcedColors`, `theme.reducedMotion`, `theme.reducedTransparency`, `theme.invertedColors`, `performance.refreshRate`.

## Summary

Each media feature's value syntax and type (range or discrete) comes from @webref/css (CSS Media Queries 4/5, Window Management, Compat). Discrete features only match their listed keywords; range features take the listed value type. The profile fixes width/height (viewport), device-width/height (screen), resolution and -webkit-device-pixel-ratio (devicePixelRatio), color/color-gamut/dynamic-range (display part), pointer/hover/any-* (input), prefers-* and forced-colors/inverted-colors (theme), update (refresh).

Sources:
- dataset: https://www.npmjs.com/package/@webref/css

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`@media (-webkit-device-pixel-ratio)`](https://compat.spec.whatwg.org/#descdef-media--webkit-device-pixel-ratio) | `<number>` | Window | no | range; syntax: <number> [spec-rule] | `compat/` |
| [`@media (any-hover)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-any-hover) | `none \| hover` | Window | no | discrete; syntax: none \| hover; enum: ["none","hover"] [spec-rule] | `css/mediaqueries/` |
| [`@media (any-pointer)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-any-pointer) | `none \| coarse \| fine` | Window | no | discrete; syntax: none \| coarse \| fine; enum: ["none","coarse","fine"] [spec-rule] | `css/mediaqueries/` |
| [`@media (aspect-ratio)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-aspect-ratio) | `<ratio>` | Window | no | range; syntax: <ratio> [spec-rule] | `css/mediaqueries/` |
| [`@media (color-gamut)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-color-gamut) | `srgb \| p3 \| rec2020` | Window | no | discrete; syntax: srgb \| p3 \| rec2020; enum: ["srgb","p3","rec2020"] [spec-rule] | `css/mediaqueries/` |
| [`@media (color-index)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-color-index) | `<integer>` | Window | no | range; syntax: <integer> [spec-rule] | `css/mediaqueries/` |
| [`@media (color)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-color) | `<integer>` | Window | no | range; syntax: <integer> [spec-rule] | `css/mediaqueries/` |
| [`@media (device-aspect-ratio)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-device-aspect-ratio) | `<ratio>` | Window | no | range; syntax: <ratio> [spec-rule] | `css/mediaqueries/` |
| [`@media (device-height)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-device-height) | `<length>` | Window | no | range; syntax: <length> [spec-rule] | `css/mediaqueries/` |
| [`@media (device-width)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-device-width) | `<length>` | Window | no | range; syntax: <length> [spec-rule] | `css/mediaqueries/` |
| [`@media (display-mode)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-display-mode) | `application \| fullscreen \| standalone \| minimal-ui \| browser \| picture-in-picture` | Window | no | discrete; syntax: application \| fullscreen \| standalone \| minimal-ui \| browser \| picture-in-picture; enum: ["application","fullscreen","standalone","minimal-ui","browser","picture-in-picture"] [spec-rule] | `css/mediaqueries/` |
| [`@media (display-state)`](https://w3c.github.io/window-management/#descdef-media-display-state) | `normal \| minimized \| maximized \| fullscreen` | Window | no | discrete; syntax: normal \| minimized \| maximized \| fullscreen; enum: ["normal","minimized","maximized","fullscreen"] [spec-rule] | `window-management/` |
| [`@media (dynamic-range)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-dynamic-range) | `standard \| high` | Window | no | discrete; syntax: standard \| high; enum: ["standard","high"] [spec-rule] | `css/mediaqueries/` |
| [`@media (forced-colors)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-forced-colors) | `none \| active` | Window | no | discrete; syntax: none \| active; enum: ["none","active"] [spec-rule] | `css/mediaqueries/` |
| [`@media (grid)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-grid) | `<mq-boolean>` | Window | no | discrete; syntax: <mq-boolean> [spec-rule] | `css/mediaqueries/` |
| [`@media (height)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-height) | `<length>` | Window | no | range; syntax: <length> [spec-rule] | `css/mediaqueries/` |
| [`@media (horizontal-viewport-segments)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-horizontal-viewport-segments) | `<integer>` | Window | no | range; syntax: <integer> [spec-rule] | `css/mediaqueries/` |
| [`@media (hover)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-hover) | `none \| hover` | Window | no | discrete; syntax: none \| hover; enum: ["none","hover"] [spec-rule] | `css/mediaqueries/` |
| [`@media (inverted-colors)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-inverted-colors) | `none \| inverted` | Window | no | discrete; syntax: none \| inverted; enum: ["none","inverted"] [spec-rule] | `css/mediaqueries/` |
| [`@media (monochrome)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-monochrome) | `<integer>` | Window | no | range; syntax: <integer> [spec-rule] | `css/mediaqueries/` |
| [`@media (orientation)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-orientation) | `portrait \| landscape` | Window | no | discrete; syntax: portrait \| landscape; enum: ["portrait","landscape"] [spec-rule] | `css/mediaqueries/` |
| [`@media (overflow-block)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-overflow-block) | `none \| scroll \| paged` | Window | no | discrete; syntax: none \| scroll \| paged; enum: ["none","scroll","paged"] [spec-rule] | `css/mediaqueries/` |
| [`@media (overflow-inline)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-overflow-inline) | `none \| scroll` | Window | no | discrete; syntax: none \| scroll; enum: ["none","scroll"] [spec-rule] | `css/mediaqueries/` |
| [`@media (pointer)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-pointer) | `none \| coarse \| fine` | Window | no | discrete; syntax: none \| coarse \| fine; enum: ["none","coarse","fine"] [spec-rule] | `css/mediaqueries/` |
| [`@media (prefers-color-scheme)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-prefers-color-scheme) | `light \| dark` | Window | no | discrete; syntax: light \| dark; enum: ["light","dark"] [spec-rule] | `css/mediaqueries/` |
| [`@media (prefers-contrast)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-prefers-contrast) | `no-preference \| less \| more \| custom` | Window | no | discrete; syntax: no-preference \| less \| more \| custom; enum: ["no-preference","less","more","custom"] [spec-rule] | `css/mediaqueries/` |
| [`@media (prefers-reduced-data)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-prefers-reduced-data) | `no-preference \| reduce` | Window | no | discrete; syntax: no-preference \| reduce; enum: ["no-preference","reduce"] [spec-rule] | `css/mediaqueries/` |
| [`@media (prefers-reduced-motion)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-prefers-reduced-motion) | `no-preference \| reduce` | Window | no | discrete; syntax: no-preference \| reduce; enum: ["no-preference","reduce"] [spec-rule] | `css/mediaqueries/` |
| [`@media (prefers-reduced-transparency)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-prefers-reduced-transparency) | `no-preference \| reduce` | Window | no | discrete; syntax: no-preference \| reduce; enum: ["no-preference","reduce"] [spec-rule] | `css/mediaqueries/` |
| [`@media (resolution)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-resolution) | `<resolution> \| infinite` | Window | no | range; syntax: <resolution> \| infinite [spec-rule] | `css/mediaqueries/` |
| [`@media (scan)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-scan) | `interlace \| progressive` | Window | no | discrete; syntax: interlace \| progressive; enum: ["interlace","progressive"] [spec-rule] | `css/mediaqueries/` |
| [`@media (scripting)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-scripting) | `none \| initial-only \| enabled` | Window | no | discrete; syntax: none \| initial-only \| enabled; enum: ["none","initial-only","enabled"] [spec-rule] | `css/mediaqueries/` |
| [`@media (update)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-update) | `none \| slow \| fast` | Window | no | discrete; syntax: none \| slow \| fast; enum: ["none","slow","fast"] [spec-rule] | `css/mediaqueries/` |
| [`@media (vertical-viewport-segments)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-vertical-viewport-segments) | `<integer>` | Window | no | range; syntax: <integer> [spec-rule] | `css/mediaqueries/` |
| [`@media (video-color-gamut)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-video-color-gamut) | `srgb \| p3 \| rec2020` | Window | no | discrete; syntax: srgb \| p3 \| rec2020; enum: ["srgb","p3","rec2020"] [spec-rule] | `css/mediaqueries/` |
| [`@media (video-dynamic-range)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-video-dynamic-range) | `standard \| high` | Window | no | discrete; syntax: standard \| high; enum: ["standard","high"] [spec-rule] | `css/mediaqueries/` |
| [`@media (width)`](https://drafts.csswg.org/mediaqueries-5/#descdef-media-width) | `<length>` | Window | no | range; syntax: <length> [spec-rule] | `css/mediaqueries/` |
| [`window.matchMedia()`](https://drafts.csswg.org/cssom-view-1/#dom-window-matchmedia) | `MediaQueryList` | Window | no | object; interface: MediaQueryList [idl-only] | `css/cssom-view/` |

## Member-level WPT files (filename or text match)

- `@media (aspect-ratio)`: `css/mediaqueries/aspect-ratio-001.html`, `css/mediaqueries/aspect-ratio-002.html`, `css/mediaqueries/aspect-ratio-003.html`, `css/mediaqueries/aspect-ratio-004.html`, `css/mediaqueries/aspect-ratio-005.html`, `css/mediaqueries/aspect-ratio-006.html`, +6 more
- `@media (color)`: `css/mediaqueries/forced-colors.html`, `css/mediaqueries/inverted-colors.html`, `css/mediaqueries/preferences-colorScheme.tentative.https.html`, `css/mediaqueries/prefers-color-scheme-svg-as-image.html`, `css/mediaqueries/prefers-color-scheme-svg-image-normal-with-meta-dark.html`, `css/mediaqueries/prefers-color-scheme-svg-image-normal-with-meta-light.html`, +3 more
- `@media (device-aspect-ratio)`: `css/mediaqueries/device-aspect-ratio-002.html`, `css/mediaqueries/device-aspect-ratio-003.html`, `css/mediaqueries/device-aspect-ratio-004.html`, `css/mediaqueries/device-aspect-ratio-006.html`
- `@media (display-mode)`: `css/mediaqueries/display-mode.html`, `css/mediaqueries/display-mode.tentative.html`
- `@media (dynamic-range)`: `css/mediaqueries/dynamic-range.html`
- `@media (forced-colors)`: `css/mediaqueries/forced-colors.html`
- `@media (inverted-colors)`: `css/mediaqueries/inverted-colors.html`
- `@media (prefers-color-scheme)`: `css/mediaqueries/prefers-color-scheme-svg-as-image.html`, `css/mediaqueries/prefers-color-scheme-svg-image-normal-with-meta-dark.html`, `css/mediaqueries/prefers-color-scheme-svg-image-normal-with-meta-light.html`, `css/mediaqueries/prefers-color-scheme-svg-image-normal.html`, `css/mediaqueries/prefers-color-scheme-svg-image.html`, `css/mediaqueries/prefers-color-scheme.html`
- `@media (prefers-contrast)`: `css/mediaqueries/prefers-contrast.html`
- `@media (prefers-reduced-data)`: `css/mediaqueries/prefers-reduced-data.html`
- `@media (prefers-reduced-motion)`: `css/mediaqueries/prefers-reduced-motion.html`
- `@media (prefers-reduced-transparency)`: `css/mediaqueries/prefers-reduced-transparency.html`
- `@media (resolution)`: `css/mediaqueries/mq-calc-resolution.html`
- `@media (scripting)`: `css/mediaqueries/scripting-print-noscript.html`, `css/mediaqueries/scripting-print-script.html`, `css/mediaqueries/scripting.html`
- `@media (update)`: `css/mediaqueries/update-media-feature.html`
- `@media (width)`: `css/mediaqueries/min-width-001.xht`, `css/mediaqueries/min-width-tables-001.html`
- `window.matchMedia()`: `css/cssom-view/matchMedia-display-none-iframe.html`, `css/cssom-view/matchMedia.html`
