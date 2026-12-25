# Sub-plan 12: OS appearance, fonts, browser settings and device APIs

## Goal
Everything that makes the same browser version look and behave differently on Windows, macOS, Linux, ChromeOS, Android or iOS, plus the user-level browser settings and the device APIs that change what a page sees. Each item comes from data captured on the real OS, is applied by one mechanism per engine, appears in the applied report with that mechanism and its evidence, and is driven from tests through the `env` API.

## Contents
1. The harvest probe
2. Identity values
3. Native theme
4. Fonts and text
5. Keyboard, IME and pointer input
6. Intl, ICU and time-zone data
7. CPU architecture details
8. Browser settings
9. Device and peripheral APIs
10. Phases and acceptance

---

## 1. The harvest probe

### Expected behaviour
Most OS-appearance data isn't documented anywhere, so it is captured from the real browser on the real OS. The harvest probe runs in full mode on a reference host of each profile's OS and browser version and records every value lite mode and the profile parts need, in a versioned, diffable form.

### What it records
| Area | Records |
|---|---|
| Scrollbars | Thickness, style (classic or overlay), arrows, auto-hide behaviour, and the content-box width they take, for `scrollbar-width: auto`, `thin` and `none` and for `scrollbar-gutter: stable` |
| Form controls | Intrinsic size, padding, border and baseline of every control type (`button`, every `input` type, `select` single and multiple, `textarea`, `progress`, `meter`, `details` marker) in every state (default, hover, focus, focus-visible, active, disabled, checked, indeterminate, invalid, read-only), at every zoom step and device pixel ratio in the profile set |
| System colours | The computed value of every CSS system colour, `AccentColor` and `AccentColorText`, in light, dark and each contrast theme |
| Fonts | The family each generic (`serif`, `sans-serif`, `monospace`, `cursive`, `fantasy`, `system-ui`, `ui-serif`, `ui-sans-serif`, `ui-monospace`, `ui-rounded`, `emoji`, `math`, `fangsong`) resolves to, and the fallback font chosen for a sample string of every Unicode script |
| Text metrics | Advances, line heights and `measureText` results for a reference corpus, used to check font files and the glyph service |
| Media and speech | The speech-synthesis voice list, `canPlayType`, Media Capabilities and WebCodecs answers |
| Keyboard | `navigator.keyboard.getLayoutMap()` and the `key` produced by every `code` under each modifier combination |
| Renders | Screenshots of form controls, focus rings, selection, carets and text, at each device pixel ratio |
| Automation | `navigator.webdriver` in every realm and the visible automation indicators, per automation mode |

### Architecture
```text
reference host (OS = profile OS, browser = profile browser and version)
┌─────────────────────────────────────────────────────────────────────────────┐
│ devicelab harvest <profile>                                                   │
│   ├─ launches full mode with the profile                                     │
│   ├─ loads harvest pages from a local server: controls.html, colors.html,    │
│   │   fonts.html, keyboard.html, media.html, renders.html                    │
│   ├─ each page writes JSON results to the instrumentation channel            │
│   ├─ the keyboard page is driven by the OS-level virtual keyboard (section 5)│
│   └─ renders are captured with the browser's own screenshot command          │
└──────────────────────────────┬──────────────────────────────────────────────┘
                               ▼
reference/harvest/<os>/<browser>/<version>/
    theme.json  colors.json  fonts.json  metrics.json  media.json  keyboard.json  automation.json
    renders/<scene>@<dpr>.png  manifest.json (hashes, host, driver, run id)
                               ▼
harvest diff (version N-1 → N) ─▶ review queue ─▶ approved records ─▶ theme/fonts/os parts
```

### Record format
```json
{
  "run": "harvest/2027-01-14/win11-chrome-132",
  "host": { "id": "pool-win-07", "os": "windows-11-26100", "gpu": "nvidia-rtx-3060", "driver": "566.36" },
  "browser": { "name": "chrome", "version": "132.0.6834.83" },
  "controls": {
    "input[type=checkbox]": {
      "default": { "width": 13, "height": 13, "margin": [3, 3, 3, 4], "baseline": 13 },
      "dpr": 1.25
    },
    "select": { "default": { "height": 21, "paddingInline": [4, 4], "arrowWidth": 20 } }
  },
  "scrollbar": { "style": "classic", "thickness": 15, "arrows": true, "takesContentWidth": true }
}
```

### Usage
```bash
devicelab harvest win11-chrome-stable                       # on a Windows 11 reference host
devicelab harvest win11-chrome-stable --only controls,colors
devicelab harvest diff chrome 131 132 --os windows-11-26100 # what changed between versions
```
- `@devicelab/profiles` builds `theme`, `fonts` and `os` parts from approved records.
- `ThemeProvider` and `FontProvider` in lite mode read them directly.

### Performance
- A complete harvest of one browser version on one OS finishes in ≤ 15 minutes, with control renders at four device pixel ratios.

### Testing and acceptance
- Repeating a harvest on the same host and version gives byte-identical JSON records (100%).
- Every harvest record is reviewed and approved before it reaches a part.

---

## 2. Identity values

### Expected behaviour
Every identity value a page reads matches the profile's browser version, OS version and CPU exactly, and they agree with each other: the UA string, user-agent client hints (headers and `navigator.userAgentData`), `navigator.platform`, `navigator.oscpu`, `navigator.vendor`, `navigator.appVersion` and `navigator.userAgent` in every realm, and the headers on every request.

### Rules per family
**Chromium (Chrome, Edge, Brave), reduced user agent:**
| OS | Platform token in the UA string | `navigator.platform` | `Sec-CH-UA-Platform` |
|---|---|---|---|
| Windows | `Windows NT 10.0; Win64; x64` (Windows 10 and 11 alike) | `Win32` | `"Windows"` |
| macOS | `Macintosh; Intel Mac OS X 10_15_7` (frozen, Apple silicon included) | `MacIntel` | `"macOS"` |
| Linux | `X11; Linux x86_64` | `Linux x86_64` | `"Linux"` |
| ChromeOS | `X11; CrOS x86_64 14541.0.0` | `Linux x86_64` | `"Chrome OS"` |
| Android | `Linux; Android 10; K` | `Linux armv81` | `"Android"` |

- The UA string carries the major version with `0.0.0` as the minor parts (`Chrome/132.0.0.0`); Edge appends `Edg/132.0.0.0`.
- **Client hints:** low-entropy hints (`Sec-CH-UA`, `Sec-CH-UA-Mobile`, `Sec-CH-UA-Platform`) go on every request; high-entropy hints (`architecture`, `bitness`, `formFactors`, `fullVersionList`, `model`, `platformVersion`, `wow64`) are sent after `Accept-CH` or `Critical-CH` opt-in and returned by `getHighEntropyValues()`.
- **`platformVersion`:** on Windows it reflects the OS's Universal API contract version, so Windows 11 reports `13.0.0` or higher and Windows 10 reports lower values; on macOS the real OS version; on Android the Android version.
- **Brand list and GREASE:** the brand list holds the browser's brands plus one GREASE brand. Chromium derives the GREASE brand's punctuation, its version and the order of the list from the major version, so every release has one fixed list. devicelab runs that algorithm, ported from Chromium's source and checked against Chromium's own unit-test expectations for every version.

**Firefox:** `Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:<v>.0) Gecko/20100101 Firefox/<v>.0`; `navigator.oscpu` carries the platform token; `navigator.vendor` is the empty string; no client hints.

**Safari:** `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/<v> Safari/605.1.15`, with iOS and iPadOS forms per device; `navigator.vendor` is `Apple Computer, Inc.`; no client hints.

### Mechanisms
| Family | Full mode | Lite mode |
|---|---|---|
| Chromium | The devicelab Chromium build reads the identity section of the profile config at the point where Chromium builds its user-agent metadata, so every realm and every request carries the values natively | Navigator objects and request headers generated from the same data |
| Firefox | Preferences in the session profile: `general.useragent.override`, `general.platform.override`, `general.oscpu.override`, `general.appversion.override` | Same data |
| Safari | The session runs Safari of the profile's version on a host of the profile's OS, so the values are Safari's own | Same data |

### Usage
```ts
const env = await launch('win11-edge-stable-rtx3060-1440p');
const page = await env.newPage();
await page.evaluate(() => navigator.userAgentData.getHighEntropyValues(['platformVersion', 'architecture', 'fullVersionList']));
// { platform: 'Windows', platformVersion: '15.0.0', architecture: 'x86', fullVersionList: [ ...brands... ] }
env.report().field('browser.userAgent');
// { status, mechanism: 'native-hook', verifiedBy: 'probe', value: { string: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) …Edg/132.0.0.0' } }
```
```bash
devicelab identity show win11-edge-stable-rtx3060-1440p      # UA string, every hint, every navigator value
```

### Testing and acceptance
- The probe reads every identity value in the page, an iframe and every worker type, and the network lab records the request headers; 100% match with the profile in both engines.
- The ported brand-list algorithm matches Chromium's unit-test expectations for every version in the profile set.

---

## 3. Native theme

### Expected behaviour
Scrollbars, form controls, system colours, focus rings, selection and carets look, size and behave as they do for the profile's browser on the profile's OS, in both engines: layout (sizes, padding, baselines, the width a scrollbar takes) matches to the CSS pixel, and painting matches the OS-matched reference render.

### What differs per OS and family
| Item | Windows 11 | macOS | Linux | Android | iOS |
|---|---|---|---|---|---|
| Chromium form controls | Chromium's own drawn controls with Windows-specific details (focus ring, accent) | Chromium's own drawn controls with macOS details | Chromium's own drawn controls | Chromium's own drawn controls, touch-sized | — |
| Chromium scrollbars | Windows style per version (the harvest records classic or Fluent-style per version) | Overlay or always-visible, following the macOS "Show scroll bars" setting | Chromium's Linux scrollbars | Overlay | — |
| Firefox controls | Firefox's own drawn non-native theme | Same theme with macOS details | Same theme | Same theme | — |
| Safari controls | — | WebKit's macOS control rendering with AppKit appearance | — | — | WebKit's iOS control rendering |
| System colours | Windows colours; contrast themes drive `forced-colors` | macOS appearance colours | Browser defaults | Browser defaults | iOS appearance colours |
| Accent colour | Windows accent setting | macOS accent setting | Browser default | Material You dynamic colour where the browser reads it | iOS tint |

### Components
| Component | Role | Source and version tracking | Licence | Platforms |
|---|---|---|---|---|
| Harvested theme data | Sizes, colours, states, renders | `reference/harvest/` per OS and browser version | devicelab data | All |
| Chromium native-theme painters | Paint Chromium's controls and scrollbars | Ported from Chromium's `ui/native_theme/` and Blink's theme painters at each version, onto lite's Skia | BSD-3 | All hosts |
| Firefox non-native theme | Paint Firefox's controls | Ported from Gecko's `widget/` theme code at each version, onto lite's Skia | MPL-2.0 | All hosts |
| macOS control renderer | Paints Safari's macOS controls with AppKit | A function in the devicelab macOS helper process that renders each control with the session's appearance and returns the bitmap | devicelab | macOS helper reached from any host |
| WebKit iOS theme painter | Paints Safari's iOS controls | Ported from WebKit's iOS render theme, onto lite's Skia | BSD-2 / LGPL | All hosts |
| `ThemeProvider` | Lite interface: metrics, colours, paint calls | `@devicelab/lite-native` | devicelab | All |

### Architecture (lite mode)
```text
layout ──▶ ThemeProvider.metrics(control, state, zoom, dpr) ──▶ harvested sizes, padding, baselines
paint  ──▶ ThemeProvider.paint(control, state, rect, dpr)
              ├─ chromium profile ─▶ ported Chromium painter on Skia
              ├─ firefox profile  ─▶ ported Gecko painter on Skia
              ├─ safari macOS     ─▶ macOS helper (AppKit) ─▶ bitmap ─▶ cached per (control, state, size, dpr, appearance)
              └─ safari iOS       ─▶ ported WebKit iOS painter on Skia
style  ──▶ ThemeProvider.systemColor(name, scheme, contrast) ──▶ harvested colours
```

### Full mode
The grid places the session on a host of the profile's OS with the profile's appearance settings applied to the session's OS user (light or dark, accent colour, contrast theme, scrollbar setting), so the browser draws its own native theme. Media features are emulated on top for runtime changes: Chromium `Emulation.setEmulatedMedia` for `prefers-color-scheme`, `prefers-contrast`, `prefers-reduced-motion`, `prefers-reduced-transparency` and `forced-colors`; Firefox's `ui.*` preferences.

### System colours and media features
- CSS system colours (`Canvas`, `CanvasText`, `LinkText`, `VisitedText`, `ActiveText`, `ButtonFace`, `ButtonText`, `ButtonBorder`, `Field`, `FieldText`, `Highlight`, `HighlightText`, `SelectedItem`, `SelectedItemText`, `Mark`, `MarkText`, `GrayText`, `AccentColor`, `AccentColorText`) from the harvest per scheme and contrast theme.
- `forced-colors: active` with the Windows contrast themes (Aquatic, Desert, Dusk, Night sky), each a harvested colour set.
- Media features: `prefers-color-scheme`, `prefers-contrast`, `prefers-reduced-motion`, `prefers-reduced-transparency`, `inverted-colors`, `prefers-reduced-data`, `forced-colors`.
- Default text size and minimum font size from the browser settings (section 8).

### Usage
```ts
const env = await launch('win11-chrome-stable-1080p', { engine: 'lite' });
await env.update({ theme: { forcedColors: 'active', contrastTheme: 'night-sky' } });
const page = await env.newPage();
await page.setContent('<button>OK</button>');
await page.screenshot({ path: 'button-night-sky.png' });
env.report().field('theme');   // mechanism: 'data' for colours and metrics, 'real-component' for the ported painters
```
```bash
devicelab theme show theme/windows-11-chromium --control select --state focus
devicelab theme render theme/windows-11-chromium --all-controls --dpr 1.25 --out out/controls/
```

### Performance
- Metrics lookups ≤ 1 µs (hash table); painting a control ≤ 50 µs on Skia; macOS-helper control bitmaps are cached, so each distinct (control, state, size, dpr, appearance) is rendered once per session pool.

### Testing and acceptance
- Lite layout of the form-control suite matches the OS-matched reference within 1 CSS pixel for 100% of controls and states.
- Lite control renders match the harvested renders within the screenshot threshold (SSIM ≥ 0.99) for every control, state and device pixel ratio.
- System colours match the harvest exactly in every scheme and contrast theme.

---

## 4. Fonts and text

### Expected behaviour
Every profile has exactly the fonts its OS version installs, matched, shaped and rasterized as on that OS, so text advances, line breaks, element geometry and glyph pixels match the real device on any host.

### Font set data
- **Per OS version:** every installed font file with its family, style, weight, width, version and SHA-256; the default family per generic per browser; the fallback chain per script per browser; the emoji font.
- **Add-on sets:** office suites, language packs, developer tools, as separate parts a profile adds with `fonts.addOns`.
- **Font files:** the complete font set of every OS version (Windows, macOS, iOS, Linux, ChromeOS, Android) ships with devicelab as content-addressed font packs, checked against a manifest of file hashes per OS version, so every profile has exactly the right release of every font.

Manifest format (`fonts/manifests/<os-build>.json`):
```json
{
  "os": "windows-11-26100",
  "files": [
    { "path": "arial.ttf", "sha256": "3f1c…", "family": "Arial", "style": "normal", "weight": 400, "version": "7.00" },
    { "path": "seguiemj.ttf", "sha256": "a92d…", "family": "Segoe UI Emoji", "style": "normal", "weight": 400, "version": "1.60", "color": "COLRv1" }
  ],
  "generics": { "chromium": { "serif": "Times New Roman", "sans-serif": "Arial", "monospace": "Consolas", "system-ui": "Segoe UI" } },
  "fallback": { "chromium": { "Hani-ja": ["Yu Gothic UI", "Meiryo"], "Arab": ["Segoe UI", "Arial"], "Zsye": ["Segoe UI Emoji"] } }
}
```

### Matching and shaping
- **Matching:** CSS font matching (Fonts 4 algorithm) over the profile's font set, with the browser family's own generic mapping and per-script fallback chains from the manifest.
- **Shaping:** HarfBuzz with the exact font files, OpenType features, variable-font axes, and colour fonts (COLRv1, SVG, sbix/CBDT bitmaps).
- **Segmentation:** ICU line, word and grapheme breaking and bidi at the browser version's ICU version, with hyphenation dictionaries per language.
- **Web fonts:** `@font-face` loading with `font-display` timing on the shared clock; the `FontFace` API and `document.fonts`.

### Rasterization
Glyphs are rasterized by the profile OS's own rasterizer, on any host, through Skia's remote glyph cache.

| OS | Rasterizer | Parameters applied |
|---|---|---|
| Windows | DirectWrite through Skia's DirectWrite font manager | Rendering mode, antialiasing mode (grayscale or ClearType), gamma, enhanced contrast, ClearType level, pixel geometry, grid fitting, as the browser sets them for each text context |
| macOS, iOS | Core Text through Skia's Core Text font manager | Font smoothing (stem dilation), grayscale antialiasing, subpixel positioning |
| Linux, ChromeOS, Android | FreeType through Skia's fontconfig and custom font managers | Hinting level (none, slight, medium, full), autohinter, LCD filter, subpixel rendering, stem darkening, from the profile's fontconfig settings |

```text
lite session (any host)                                  glyph service (host of the profile's OS)
┌────────────────────────────────┐   strike requests   ┌───────────────────────────────────────────┐
│ Skia (strike client)           │ ──────────────────▶ │ Skia strike server                         │
│  text blob ─▶ needs glyph g at │                     │  font manager: DirectWrite / Core Text /   │
│  size s, params p, font f      │ ◀────────────────── │  FreeType, with the profile's font files   │
│  ◀─ glyph mask + metrics       │   glyph images,     │  and the OS's rendering parameters         │
└────────────────────────────────┘   metrics, paths    └───────────────────────────────────────────┘
          │
          ▼
  local strike cache (content-addressed by font hash, size, params) ─ shared across sessions and CI runs
```
- Skia's remote glyph cache (`SkStrikeServer` and `SkStrikeClient`) is the mechanism Chromium uses to rasterize glyphs outside the process that draws them. devicelab runs the strike server on hosts of each OS in the grid, and lite's Skia is the strike client.
- Every glyph mask is cached by (font file hash, size, transform, rendering parameters), and prewarmed caches for the reference corpus and the top 10,000 glyph-size pairs per OS ship as data packs, so most sessions rasterize with no network round trip.

### Font APIs
- `document.fonts.check()`, `document.fonts.load()`, `FontFace` loading and `font-display` timing answer from the profile's font set.
- **Local Font Access:** `window.queryLocalFonts()` (permission `local-fonts`) returns `FontData` objects (`postscriptName`, `fullName`, `family`, `style`) for every font in the profile's set, and `blob()` returns the font file bytes from the font pack.

### Full mode
The grid places the session on a host of the profile's OS build with its font set installed and the profile's add-ons and extra fonts installed for the session's OS user, so the browser matches, shapes and rasterizes with the OS itself.

### Usage
```ts
const env = await launch('win11-chrome-stable-1080p', { engine: 'lite' });
const page = await env.newPage();
await page.setContent('<p style="font-family: system-ui">Hello, 世界 👋</p>');
await page.evaluate(async () => (await window.queryLocalFonts()).length);   // 412 after granting local-fonts
env.report().field('fonts');
// { mechanism: 'real-component', glyphService: 'win11-26100@pool-win-03', cacheHitRate: 0.997, manifest: 'windows-11-26100' }
```
```bash
devicelab fonts verify                         # hash-check installed font packs against manifests
devicelab fonts pack install windows-11-26100  # fetch and verify a font pack
devicelab fonts resolve win11-chrome-stable-1080p --text "Hello, 世界" --family system-ui   # which font renders each run
devicelab glyphs prewarm windows-11-26100 --corpus reference/text-corpus/
```

### Performance
| Operation | Budget |
|---|---|
| Font match for a text run | ≤ 5 µs (cached) |
| Shaping 1,000 characters | ≤ 0.3 ms |
| Glyph from local strike cache | ≤ 2 µs |
| Glyph from the glyph service (cold) | ≤ 20 ms round trip, batched per frame |
| Strike cache hit rate on the reference suite | ≥ 99% after prewarm |

### Testing and acceptance
- Lite text geometry matches full mode within 1 CSS pixel on the typography suite for every M1 profile.
- Glyph masks from the glyph service are byte-identical to masks rasterized by the browser on the same OS for the glyph corpus.
- Text renders match the OS-matched reference within the screenshot threshold on every host.
- Every font file in every pack matches its manifest hash.

---

## 5. Keyboard, IME and pointer input

### Keyboard layouts
**Expected behaviour:** `KeyboardEvent.code` identifies the physical key (UI Events KeyboardEvent `code` values: `KeyA`, `Semicolon`, `IntlBackslash`…); `KeyboardEvent.key` is what the profile's layout produces for it under the current modifiers, including dead keys (`key: "Dead"`) and their compositions; `navigator.keyboard.getLayoutMap()` (Chromium) returns `code → key` for the writing-system keys; `navigator.keyboard.lock()` (Chromium) captures system keys in fullscreen; shortcuts follow the OS (Meta-based on macOS, Ctrl-based elsewhere, macOS editing commands such as Ctrl+A and Ctrl+E in text fields).

**Mechanism:** input reaches the browser through an OS-level virtual keyboard that sends scan codes, and the session's OS user has the profile's layout active, so the OS's own layout tables produce `key`:
| Host OS | Virtual keyboard | Layout selection |
|---|---|---|
| Linux | `uinput` virtual keyboard device | XKB layout and variant set on the session's display server |
| Windows | `SendInput` with `KEYEVENTF_SCANCODE` into the session's desktop | Keyboard layout installed and activated for the session's OS user |
| macOS | `CGEventPost` with virtual key codes | Input source selected through the Text Input Sources API for the session's OS user |

Lite mode maps scan code → `code` → `key` through the same layout tables, harvested per OS, including dead-key sequences and AltGr levels.

### IME composition
**Expected behaviour:** for Chinese, Japanese, Korean and other input methods, the page sees `keydown` with `key: "Process"` (`keyCode` 229) and `isComposing`, `compositionstart`, `compositionupdate` with the preedit text, `beforeinput` with `inputType: "insertCompositionText"`, `input`, and `compositionend` with the committed text, in the browser's own order; the candidate window appears at the caret, reported through the rectangle the browser gives the IME.

**Mechanism:** devicelab installs its own scriptable input method on each host OS, and tests drive it:
| Host OS | devicelab input method | How the caret rectangle is read |
|---|---|---|
| Windows | A Text Services Framework text input processor | `ITfContextView::GetTextExt` |
| macOS | An InputMethodKit input method | `firstRectForCharacterRange` on the client |
| Linux | An IBus engine | The `SetCursorLocation` call from the client |

The input method receives commands (`compose`, `select candidate`, `commit`, `cancel`) from the session, sets preedit text and selection through the OS's own IME interfaces, draws a candidate window at the reported caret rectangle, and logs every exchange. Lite mode produces the same event sequence and reports the caret rectangle from its own layout.

### Pointer, touch and pen
**Expected behaviour:** `maxTouchPoints`, pointer types, pen pressure, tilt and twist, wheel `deltaMode` and line height per OS and browser, scroll acceleration, double-click timing, context-menu triggers (right click, Shift+F10, long press on touch profiles).

**Mechanism:**
| Host OS | Pointer, touch and pen injection |
|---|---|
| Windows | The synthetic pointer API (`CreateSyntheticPointerDevice`, `InjectSyntheticPointerInput`) for touch and pen; `SendInput` for mouse and wheel |
| Linux | `uinput` devices for a mouse, a multi-touch touchscreen (type-B slots) and a pen tablet |
| macOS | `CGEventPost` mouse, scroll and gesture events |
| Android, iOS | Device-farm devices and the emulator's and simulator's input injection |

Lite mode hit-tests against its own layout and dispatches pointer, touch, mouse, wheel and gesture events with the OS's timing constants (double-click interval, wheel line height, scroll acceleration curve) from the harvest.

### Usage
```ts
const env = await launch('win11-chrome-stable-1080p', { overrides: { input: { keyboardLayout: 'de-DE' } } });
const page = await env.newPage();
await page.keyboard.press('KeyY');                    // QWERTZ: key === 'z'
await page.keyboard.press('Quote', { dead: true });   // dead key, then…
await page.keyboard.press('KeyA');                    // …'ä'

await env.ime.use('ja-JP');
await page.click('#search');
await env.ime.compose('nihon');                       // preedit "にほん"
await env.ime.selectCandidate(1);                     // "日本"
await env.ime.commit();
env.ime.log();                                        // every composition event, and the candidate window rect

await page.touchscreen.pinch({ x: 400, y: 300 }, 1.5);
await page.pen.draw([[10, 10], [200, 120]], { pressure: 0.6, tiltX: 20 });
```

### Testing and acceptance
- For the 20 most-used layouts, every `code` under every modifier produces the same `key` in both engines as in the real OS (100%).
- The IME suite produces identical event sequences in both engines, and the candidate window rectangle agrees within 1 CSS pixel.
- Pointer event sequences on the interaction suite are identical in both engines.

---

## 6. Intl, ICU and time-zone data

### Expected behaviour
`Intl` output, `Date` formatting, time-zone offsets, collation, segmentation and number formatting are exactly those of the profile's browser version.

### Data per family
| Family | ICU | CLDR | Time-zone data |
|---|---|---|---|
| Chromium | Bundled in Chromium's tree; data in `icudtl.dat` next to the browser binary | The version that ICU release bundles | Compiled into `icudtl.dat` |
| Firefox | Bundled in Gecko's `intl/icu/`; data built into the browser | Bundled | Gecko's `intl/tzdata/` update applied to its ICU |
| Safari | The OS's ICU (`libicucore`), published by Apple as source | The OS's | The OS's |

### Mechanism
Each lite realm host links ICU at the target's exact version and loads the target's own data:
- **V8 (Chromium profiles):** the pinned V8 links the ICU revision from that Chromium version's `DEPS` and loads the `icudtl.dat` file extracted from the same Chrome build.
- **SpiderMonkey (Firefox profiles):** linked with Gecko's ICU and data at that Firefox version, including its time-zone update.
- **JavaScriptCore (Safari profiles):** linked with ICU built from Apple's published ICU source for the profile's OS version.
- Time-zone resource files (`zoneinfo64.res`, `timezoneTypes.res`, `metaZones.res`, `windowsZones.res`) come from the same build; the realm host points ICU's `ICU_TIMEZONE_FILES_DIR` at the version's directory so the tz data matches exactly.
- **OS regional settings** that browsers read (hour cycle, first day of week, measurement system) come from the profile's `regional` section: as ICU locale extensions (`-u-hc-`, `-u-fw-`, `-u-ms-`) in lite mode, and as the session OS user's regional settings in full mode.

### Usage
```ts
const env = await launch('win11-firefox-stable-1080p', { engine: 'lite' });
env.intl.versions();   // { icu: '76.1', cldr: '46', tzdata: '2025a', unicode: '16.0' }
const page = await env.newPage();
await page.evaluate(() => new Intl.DateTimeFormat('de-DE', { dateStyle: 'full', timeZone: 'Europe/Berlin' }).format(0));
```
```bash
devicelab intl show chrome 132     # ICU, CLDR, tzdata and Unicode versions with their sources
```

### Testing and acceptance
- test262's `intl402` suite and a date-and-time corpus give identical output in lite mode and full mode for every M1 profile (100%).
- `env.intl.versions()` equals the browser version's recorded ICU, CLDR and tzdata versions.

---

## 7. CPU architecture details

### Expected behaviour
WebAssembly features whose results depend on hardware give the profile's architecture's results. Relaxed SIMD defines a set of results per instruction, and each architecture's engine picks one:
| Instruction | What varies |
|---|---|
| `f32x4.relaxed_madd`, `f64x2.relaxed_madd`, `relaxed_nmadd` | Fused or unfused multiply-add (rounding of the intermediate product) |
| `i8x16.relaxed_swizzle` | Result for out-of-range lane indices |
| `i32x4.relaxed_trunc_*` | Result for NaN and out-of-range inputs |
| `*.relaxed_laneselect` | Whether the whole mask lane or only its top bit selects |
| `f32x4.relaxed_min`, `relaxed_max` | Result for NaN and signed-zero inputs |
| `i16x8.relaxed_dot_i8x16_i7x16_s`, `relaxed_dot_..._add_s` | Saturation and treatment of the top bit |
| `i16x8.relaxed_q15mulr_s` | Result for the overflow case |

### Mechanism
The results each engine produces on x64 and on Arm are recorded per instruction and input class by running the relaxed-SIMD test corpus on real hosts of each architecture. The realm host's code generator emits, for each relaxed instruction, an instruction sequence that produces the profile architecture's recorded result on the host's architecture (for example a fused multiply-add on an x64 host for an Arm profile, and explicit lane masking for swizzle indices), so the page computes exactly what it would on the target device.

### Usage
```ts
const env = await launch('android-chrome-stable-pixel8', { engine: 'lite' });   // Arm profile on an x64 host
const page = await env.newPage();
await page.evaluate(runRelaxedSimdCase);   // returns the Arm result
env.report().field('cpu.wasmRelaxedSimd');  // { mechanism: 'implementation', architecture: 'arm64', verifiedBy: 'parity' }
```

### Testing and acceptance
- The relaxed-SIMD parity suite, with cases for every instruction and input class, matches the target architecture's recorded results on both x64 and Arm hosts (100%).

---

## 8. Browser settings

### Expected behaviour
The `browser.settings` section covers user-level settings that change what pages see. Each is applied by the browser's own preference, policy or switch in full mode, and lite mode reproduces the behaviour the setting causes.

### Settings
| Setting | Chromium (Chrome, Edge, Brave) | Firefox | Safari | Lite mode behaviour |
|---|---|---|---|---|
| Third-party cookies and storage partitioning | `BlockThirdPartyCookies` policy | `network.cookie.cookieBehavior` | Cross-site tracking prevention setting of the session's OS user | Cookie and storage layer applies the browser version's partitioning keys and blocking rules |
| Tracking protection | Edge: `TrackingPrevention` policy (off, basic, balanced, strict) | `browser.contentblocking.category` (standard, strict, custom) | Intelligent Tracking Prevention as shipped | Tracker lists and storage rules of that browser and version |
| Brave Shields and farbling | Shields preferences in the session profile | — | — | Brave's farbling algorithm: a per-session, per-site seed perturbs canvas readback, audio output, hardware values and lists exactly as Brave's source does |
| Page zoom | `partition.default_zoom_level` in `Preferences` | Default-zoom content preference | Page zoom setting | Layout scale; `devicePixelRatio` and `resize` change as in Chromium and Firefox |
| Default and minimum font sizes | `webkit.webprefs.default_font_size`, `minimum_font_size` | `font.size.variable.*`, `font.minimum-size.*` | Advanced settings | Style defaults |
| Default encoding | `webkit.webprefs.default_charset` | `intl.charset.fallback.override` | — | Parser fallback encoding |
| Autoplay | `--autoplay-policy` | `media.autoplay.default` | Per-website autoplay setting | Media element autoplay rules |
| Pop-up blocking | `DefaultPopupsSetting` policy | `dom.disable_open_during_load` | Pop-up setting | `window.open` user-activation rules |
| Global Privacy Control | Brave default on | `privacy.globalprivacycontrol.enabled` | — | `Sec-GPC` header and `navigator.globalPrivacyControl` |
| Do Not Track | `enable_do_not_track` | `privacy.donottrackheader.enabled` | — | `DNT` header and `navigator.doNotTrack` |
| Languages | `intl.accept_languages` | `intl.accept_languages` | Session OS user's language list | `navigator.languages` and `Accept-Language` |
| Spell-check languages | `spellcheck.dictionaries` | `spellchecker.dictionary` | OS spell-check languages | Spell-check list |
| Energy saver and memory saver | The browser's energy-saver and memory-saver preferences | — | Low Power Mode of the session's host | Timer throttling and tab-discard model of that browser version |

### Usage
```json
"browser": { "name": "brave", "version": "stable",
  "settings": { "shields": { "level": "standard", "fingerprinting": "standard" }, "zoom": 1.25, "globalPrivacyControl": true } }
```
```ts
const env = await launch('win11-brave-stable-1080p');
await env.update({ browser: { settings: { zoom: 1.5 } } });   // devicePixelRatio and layout change; resize fires
env.report().field('browser.settings.shields');               // mechanism: 'native-hook' in full, 'implementation' in lite
```
```bash
devicelab settings list brave 132            # every setting this version has, with its mechanism
```

### Testing and acceptance
- For every setting and browser, a contract test observes the page-visible effect in both engines, and the effects agree (100%).
- Brave farbling in lite mode produces the same perturbed outputs as Brave for the same seed on the farbling suite.

---

## 9. Device and peripheral APIs

### Principles
- Each device is described in the profile's `devices` section and driven from tests through `env`.
- Full mode presents devices to the browser at the OS level, so the browser's own device stack runs unmodified, or through the browser's own device-automation commands where the browser defines them.
- Lite mode implements the same device model behind the same `env` API, so a test drives both engines identically.
- Every device appears in the applied report with its mechanism.

### Summary
| API | Full mode | Lite mode |
|---|---|---|
| WebAuthn and passkeys | Chromium: CDP `WebAuthn` virtual authenticators; Firefox and Safari: WebDriver virtual-authenticator commands | The same authenticator model |
| Geolocation | Chromium: `Emulation.setGeolocationOverride`; Firefox: BiDi `emulation.setGeolocationOverride`; iOS Simulator: `xcrun simctl location` | Profile-driven positions and routes |
| Orientation, motion and generic sensors | Chromium: `Emulation.setSensorOverrideEnabled` and `setSensorOverrideReadings`; others: WebDriver virtual-sensor commands | Profile-driven readings |
| Compute Pressure | Chromium: `Emulation.setPressureSourceOverrideEnabled` and `setPressureStateOverride` | Profile-driven states |
| Idle Detection | Chromium: `Emulation.setIdleOverride` | Profile-driven state |
| Cameras and microphones | OS-level virtual cameras and microphones fed from media files | Device list and streams from the same files |
| Speakers and output selection | OS-level virtual audio sinks | Device list; captured output |
| Screens and orientation | DeviceLab Chromium build's display enumeration; virtual displays on the host | Profile-driven `getScreenDetails()`, orientation and fullscreen on a chosen screen |
| Web Bluetooth | WebDriver BiDi Bluetooth simulation | The same model |
| Gamepads | OS-level virtual HID gamepads | Scripted pads with the standard mapping |
| WebUSB, Web Serial | Virtual USB devices over USB/IP; serial ports as virtual USB CDC-ACM devices | Scripted devices with descriptors and transfer handlers |
| WebHID | OS-level virtual HID devices | Scripted devices |
| Web NFC | Chrome on Android devices with an NFC tag emulator | Scripted NDEF tags |
| WebXR | The WebXR Test API's simulated devices | The same model |
| Web Speech | Recognition from audio through the virtual microphone; the OS voices | Recognition from audio files with a local speech model; the profile's voices |
| Battery | The devicelab Chromium build's battery source | Profile-driven level and charging state |
| Notifications | A session notification server captures every notification | Captured notification log |
| Clipboard | The session's own OS clipboard | Virtual clipboard |
| File System Access and file choosers | File-chooser interception in the instrumentation layer | Virtual file system with picker responses |

### 9.1 WebAuthn and passkeys
**Expected behaviour:** `navigator.credentials.create()` and `.get()` with `publicKey` options run against a virtual authenticator: registration and assertion, resident (discoverable) keys, user verification, user presence, large blobs, `credBlob`, `minPinLength`, the PRF extension, conditional mediation (passkey autofill) and hybrid transport.

**Mechanism (full):** Chromium: `WebAuthn.enable`, `WebAuthn.addVirtualAuthenticator` with `protocol` (`ctap2`, `u2f`), `ctap2Version`, `transport` (`usb`, `nfc`, `ble`, `cable`, `internal`), `hasResidentKey`, `hasUserVerification`, `hasLargeBlob`, `hasCredBlob`, `hasMinPinLength`, `hasPrf`, `automaticPresenceSimulation`, `isUserVerified`; credentials with `addCredential`, `getCredentials`, `removeCredential`, `setUserVerified`; events `credentialAdded` and `credentialAsserted`. Firefox and Safari: the WebDriver extension commands from the WebAuthn spec (Add Virtual Authenticator, Add Credential, Get Credentials, Remove Credential, Set User Verified).

**Mechanism (lite):** a CTAP2 authenticator model in `@devicelab/lite` producing real COSE keys, attestation objects and signatures, with the same options.

**Usage:**
```ts
const auth = await env.webauthn.addAuthenticator({ transport: 'internal', residentKey: true, userVerification: true, prf: true });
await page.click('#register');
const [cred] = await auth.credentials();          // { id, rpId: 'app.test', userHandle, signCount: 0 }
await auth.setUserVerified(false);
await page.click('#login');                        // assertion fails user verification, as on a real device
```

### 9.2 Geolocation
**Expected behaviour:** `getCurrentPosition` and `watchPosition` return the profile's position with its accuracy, follow scripted routes with timing on the shared clock, and report `PERMISSION_DENIED` and `POSITION_UNAVAILABLE` when the test sets those states.

**Usage:**
```ts
await env.devices.geolocation.set({ latitude: 52.52, longitude: 13.405, accuracy: 25 });
await env.devices.geolocation.route('fixtures/berlin-walk.gpx', { speed: 1.4 });   // positions advance with the clock
await env.devices.geolocation.fail('unavailable');
```

### 9.3 Orientation, motion and generic sensors
**Expected behaviour:** `Accelerometer`, `LinearAccelerationSensor`, `GravitySensor`, `Gyroscope`, `Magnetometer`, `AbsoluteOrientationSensor`, `RelativeOrientationSensor` and `AmbientLightSensor` deliver readings at their requested frequency; `devicemotion` and `deviceorientation` events derive from the same virtual sensors.

**Mechanism (full):** Chromium: `Emulation.setSensorOverrideEnabled({ enabled, type, metadata })` and `Emulation.setSensorOverrideReadings({ type, reading })`; other browsers: the WebDriver Create, Update and Delete Virtual Sensor commands.

**Usage:**
```ts
await env.devices.sensors.set('accelerometer', { x: 0, y: 9.81, z: 0 });
await env.devices.sensors.play('fixtures/phone-shake.json');   // timed readings
await env.devices.sensors.remove('gyroscope');                  // sensor becomes unavailable: NotReadableError
```

### 9.4 Compute Pressure and Idle Detection
- **Compute Pressure:** `PressureObserver` receives `nominal`, `fair`, `serious` and `critical` states. Full mode: `Emulation.setPressureSourceOverrideEnabled` and `Emulation.setPressureStateOverride`.
- **Idle Detection:** `IdleDetector` reports `userState` (`active`, `idle`) and `screenState` (`locked`, `unlocked`). Full mode: `Emulation.setIdleOverride({ isUserActive, isScreenUnlocked })`.
```ts
await env.devices.pressure.set('cpu', 'serious');
await env.devices.idle.set({ user: 'idle', screen: 'locked' });
```

### 9.5 Cameras and microphones
**Expected behaviour:** `enumerateDevices()` lists the profile's devices with their labels (after permission) and group IDs; `getUserMedia` returns tracks with the device's capabilities (resolutions, frame rates, facing mode, sample rates, channel counts); constraints are satisfied or rejected with `OverconstrainedError` as the device would; `devicechange` fires when devices come and go.

**Mechanism (full):** OS-level virtual devices that every browser sees as hardware, fed by devicelab's media feeder from files (Y4M, MJPEG, WAV, or generated test patterns):
| Host OS | Virtual camera | Virtual microphone |
|---|---|---|
| Linux | `v4l2loopback` device per camera, with the camera's name and formats | PipeWire virtual source node |
| Windows | Media Foundation virtual camera (`MFCreateVirtualCamera`) | A virtual audio endpoint driver built from Microsoft's SysVAD sample |
| macOS | Core Media I/O camera extension | An audio server plug-in |

**Usage:**
```ts
const cam = env.devices.camera('integrated-hd');
await cam.play('fixtures/scan.y4m', { loop: true });
await env.devices.microphone('array').play('fixtures/hello.wav');
await env.devices.unplug('camera', 'integrated-hd');   // devicechange fires; the track ends
```

### 9.6 Speakers and output selection
`HTMLMediaElement.setSinkId()`, `AudioContext.setSinkId()` and `selectAudioOutput()` see the profile's output devices, presented as virtual sinks (PipeWire sinks, SysVAD-based endpoints, audio server plug-in devices). The test captures what each sink played:
```ts
const out = env.devices.speaker('headphones');
await page.click('#play');
const wav = await out.capture({ seconds: 2 });   // PCM written to that sink
```

### 9.7 Screens and orientation
**Expected behaviour:** `window.getScreenDetails()` (permission `window-management`) returns every screen with position, size, available area, scale, colour depth, `isPrimary`, `isInternal` and label; `screenschange` and `currentscreenchange` fire as the arrangement changes; `requestFullscreen({ screen })` targets a chosen screen; `screen.orientation` and `lock()` follow the profile.

**Mechanism (full):** the devicelab Chromium build reads the screen list natively; for other browsers, the host presents virtual displays (Indirect Display Driver monitors on Windows, `xrandr` outputs on the session's X server on Linux), arranged as the profile says.

**Usage:**
```ts
await env.update({ display: { screens: [{ ref: 'display/1440p-125pct', primary: true }, { ref: 'display/1080p-100pct', x: 2048, y: 0 }] } });
await page.evaluate(async () => (await getScreenDetails()).screens.length);   // 2
```

### 9.8 Web Bluetooth
**Expected behaviour:** `navigator.bluetooth.requestDevice()` opens a chooser that lists the profile's peripherals matching the filters; GATT connections, services, characteristics, reads, writes and notifications behave as the simulated peripheral defines.

**Mechanism (full):** WebDriver BiDi Bluetooth simulation: `bluetooth.simulateAdapter`, `bluetooth.simulatePreconnectedPeripheral`, `bluetooth.simulateAdvertisement`, `bluetooth.handleRequestDevicePrompt`, and the GATT simulation commands for services, characteristics and their responses.

**Usage:**
```ts
const hr = await env.devices.bluetooth.addPeripheral({ name: 'HR Strap', address: '09:09:09:09:09:01',
  services: [{ uuid: 'heart_rate', characteristics: [{ uuid: 'heart_rate_measurement', notify: true }] }] });
env.devices.bluetooth.onChooser(prompt => prompt.select(hr));
await page.click('#connect');
await hr.notify('heart_rate_measurement', new Uint8Array([0, 72]));
```

### 9.9 Gamepads
**Expected behaviour:** `navigator.getGamepads()` returns pads with the standard mapping, buttons and axes; `gamepadconnected` and `gamepaddisconnected` fire; `vibrationActuator.playEffect()` resolves.

**Mechanism (full):** OS-level virtual HID gamepads with the real controller's vendor ID, product ID and report descriptor: `uhid` on Linux, the Virtual HID Framework on Windows, a DriverKit HID device on macOS.

**Usage:**
```ts
const pad = await env.devices.gamepad('gamepad/xbox-series');
await pad.press('A'); await pad.axis('leftStickX', 0.8);
pad.rumbleLog();   // every playEffect call
```

### 9.10 WebUSB, Web Serial and WebHID
**Expected behaviour:** `requestDevice`/`requestPort` choosers list the profile's devices by filter; WebUSB opens, selects configurations, claims interfaces and performs control, bulk, interrupt and isochronous transfers; Web Serial opens ports with the device's `usbVendorId` and `usbProductId`, signals and baud rates; WebHID sends and receives reports and feature reports.

**Mechanism (full):**
- **USB and serial:** devicelab's device emulator implements each device's descriptors and endpoints and exports it over USB/IP; the host attaches it with the kernel's USB/IP client (`vhci_hcd` on Linux, the usbip-win2 driver on Windows). Serial devices are USB CDC-ACM devices on the same path, so the OS creates a real serial port with the device's USB IDs.
- **HID:** virtual HID devices with the device's report descriptor (`uhid` on Linux, the Virtual HID Framework on Windows, DriverKit on macOS).
- Choosers are answered by the instrumentation layer (Chromium's `DeviceAccess` events for device prompts).

**Usage:**
```ts
const board = await env.devices.usb.attach({ vendorId: 0x2341, productId: 0x0043, product: 'Uno',
  interfaces: [{ class: 0xff, endpoints: [{ address: 0x81, type: 'bulk' }] }],
  onTransferOut: (ep, data) => board.transferIn(0x81, echo(data)) });
const scale = await env.devices.serial.attach({ vendorId: 0x0403, productId: 0x6001, onWrite: d => scale.write(weight()) });
const keypad = await env.devices.hid.attach({ reportDescriptor: 'fixtures/keypad.desc' });
env.devices.onChooser('usb', c => c.select(board));
```

### 9.11 Web NFC
`NDEFReader.scan()` and `write()` on Chrome for Android, against NFC tag emulator boards mounted on device-farm phones and programmed by the test; lite mode delivers scripted NDEF records.
```ts
await env.devices.nfc.present({ records: [{ recordType: 'url', data: 'https://app.test/item/42' }] });
```

### 9.12 WebXR
**Expected behaviour:** `navigator.xr.isSessionSupported()` and `requestSession('immersive-vr' | 'immersive-ar')` run against a simulated headset with the profile's resolution, field of view, refresh rate and controllers; poses, input sources, hit tests and anchors follow the test's script.

**Mechanism (full):** the WebXR Test API (`navigator.xr.test.simulateDeviceConnection()` returning a `FakeXRDevice`), enabled in the devicelab Chromium build.

**Usage:**
```ts
const hmd = await env.devices.xr.headset('xr/quest-3');
await hmd.setViewerPose({ position: [0, 1.6, 0], orientation: [0, 0, 0, 1] });
await hmd.controller('right').press('trigger');
```

### 9.13 Web Speech
- **Synthesis:** `speechSynthesis.getVoices()` returns the profile OS's voice list from the harvest; `speak()` produces audio captured on the virtual speaker, with `boundary` and `end` events on the shared clock.
- **Recognition:** in full mode, audio files play into the virtual microphone and the browser's own recognizer handles them; in lite mode, recognition runs a local speech-to-text model (whisper.cpp) over the same audio and produces `result` events with transcripts and confidence.
```ts
await env.devices.speech.recognize('fixtures/order-coffee.wav');
await page.waitForFunction(() => window.lastTranscript?.includes('coffee'));
env.devices.speech.spoken();   // every utterance passed to speechSynthesis.speak()
```

### 9.14 Battery
`navigator.getBattery()` (Chromium) returns the profile's `level`, `charging`, `chargingTime` and `dischargingTime`; changes fire `levelchange`, `chargingchange` and the time events. Full mode: the devicelab Chromium build's battery source reads the values natively.
```ts
await env.devices.battery.set({ level: 0.15, charging: false, dischargingTime: 1800 });
```

### 9.15 Notifications and clipboard
- **Notifications:** on Linux hosts the session runs devicelab's own `org.freedesktop.Notifications` D-Bus server, which every browser on Linux uses to show notifications; it records title, body, icon, actions and tag, and the test clicks or closes them. Lite mode keeps the same log.
- **Clipboard:** each session has its own display server and therefore its own OS clipboard; the test reads and writes it, including rich formats (`text/html`, `image/png`) and the permission states of the async Clipboard API.
```ts
const n = await env.notifications.next();      // { title: 'New message', body: '…', actions: ['Reply'] }
await n.click('Reply');
await env.clipboard.write({ 'text/plain': 'pasted text' });
await page.keyboard.press('ControlOrMeta+KeyV');
```

### 9.16 File System Access and file choosers
`showOpenFilePicker()`, `showSaveFilePicker()`, `showDirectoryPicker()` and `<input type=file>` open choosers that the test answers with files or directories from a virtual file system, through the instrumentation layer's file-chooser interception (CDP `Page.setInterceptFileChooserDialog` with `Page.fileChooserOpened`; BiDi `input.fileDialogOpened` with `input.setFiles`). Writes through `FileSystemWritableFileStream` land in the virtual file system for assertions.
```ts
env.files.onPicker(p => p.respond(['fixtures/report.csv']));
env.files.onSavePicker(p => p.respond('out/export.csv'));
await page.click('#export');
expect(await env.files.read('out/export.csv')).toContain('total');
```

### Performance
| Operation | Budget |
|---|---|
| Add or remove a virtual device | ≤ 200 ms (OS-level), ≤ 1 ms (lite) |
| Sensor reading delivery | At the requested frequency, ≤ 2 ms jitter under the real clock, exact under the virtual clock |
| Camera frame delivery | At the device's frame rate, ≤ 1 dropped frame per 1,000 |
| WebAuthn assertion with a virtual authenticator | ≤ 20 ms |

### Testing and acceptance
- Every device API has contract tests that run identically in both engines and produce the same page-visible results and event sequences (100%).
- Every OS-level virtual device is recognised by the browser's own device stack on its host OS, confirmed by the device's own enumeration API in the page.
- Every device appears in the applied report with its mechanism and evidence.

---

## 10. Phases and acceptance

### Phases
- **M1:** identity values and media features for the M1 profiles; font sets, font packs and font-hash manifests for Windows 11 and the Linux profiles.
- **M2:** the harvest probe on Windows and Linux hosts; browser settings in full mode; device APIs in full mode.
- **M3:** native-theme and font data in lite mode; the glyph service; ICU and time-zone data matching in every realm host.
- **L4:** device APIs in lite mode; keyboard layouts, the devicelab input methods and pointer injection.
- **After v1.0:** the harvest probe on macOS, ChromeOS, Android and iOS hosts as those profile families arrive.

### Exit criteria
- For every M1 profile, harvested native-theme and font data exist and lite-mode layout of the form-control suite matches the OS-matched reference within 1 CSS pixel.
- Lite-mode text geometry matches full mode within 1 CSS pixel on the typography suite for every M1 profile, and text rasterization matches the OS-matched reference within the screenshot threshold on every host.
- Identity values, Intl output and relaxed-SIMD results match the profile's browser and architecture exactly in both engines.
- Every browser setting and every device API behaves identically in both engines on its contract tests and is listed in every report with its mechanism.
