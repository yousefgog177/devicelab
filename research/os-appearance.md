# OS appearance, fonts, input and Intl data (R9, first pass 2026-12-20)

This pass covers the parts that can be read from source or observed on the development host. The native-theme harvest, the font sets of the M1 reference images, speech voices and IME behaviour all need probe runs on reference hosts. They are listed as `needs-probe` in `research/os/harvest-status.json`, and no results are invented for them.

## Records
| File | Schema | Producer |
|---|---|---|
| `research/os/fonts/dev-win11-local.json` | `font-inventory.schema.json` | collector `fonts-inventory` (probe on this host) |
| `research/os/font-defaults.json` | `font-defaults.schema.json` | collector `font-defaults` |
| `research/os/font-sets/<os>.json` | `os-font-set.schema.json` (the plan's R9 sample) | from the two above |
| `research/os/icu-versions.json` | `icu-versions.schema.json` | collector `icu-versions` |
| `research/os/keyboard-layouts.json` | `keyboard-layout.schema.json` | collector `keyboard-layouts` |
| `research/os/harvest-status.json` | `os-harvest-status.schema.json` | first-pass list of required harvest probes |
| `research/os/probes/dev-win11-local/` | raw probe output | registry font list, OS info, font-smoothing setting |

## Fonts

### Font inventory on the development host (not a reference host)
`fonts-inventory` walks `%WINDIR%\Fonts` and the per-user font folder. It hashes every file (SHA-256) and parses the sfnt tables with a small pure-JS reader: the `name` table (family, subfamily, full name, version, PostScript name, typographic family), the OS/2 weight, width, fsType, fsSelection and vendor ID, the `head` revision and checksum adjustment, and every table's checksum. TrueType collections are parsed face by face. Bitmap `.fon` files (NE format) are listed with their hash, and with their registry names where the registry has them.

The host is `dev-win11-local`: Windows 11 Pro, build 26300.10251, DisplayVersion 26H2. It is a development machine, not one of the M1 builds 26100/26200. Results: 545 files (338 `.ttf`, 15 `.ttc`, 192 `.fon`), 376 sfnt faces, 202 families and 390 MB. Faces the browsers use by default:

| Family | File | name-table version | SHA-256 (prefix) |
|---|---|---|---|
| Times New Roman | times.ttf | Version 7.13 | `0bf1b21b27b3` |
| Arial | arial.ttf | Version 7.07 | `edfbd22a3d08` |
| Courier New | cour.ttf | Version 6.95 | `e4a66a025971` |
| Consolas | consola.ttf | Version 7.01 | `cf00b507b328` |
| Segoe UI | segoeui.ttf | Version 5.72 | `704eada12961` |
| Segoe UI Variable | SegUIVar.ttf | Version 2.03 | `27ca1ab4bd5a` |
| Segoe UI Emoji | seguiemj.ttf | Version 1.70 | `451df9bb5546` |
| Cambria Math | cambria.ttc | Version 6.99 | `84e70ccc1664` |
| Comic Sans MS | comic.ttf | Version 5.15 | `fc7fbc3fb456` |
| Impact | impact.ttf | Version 5.11 | `d8bbdb72e3f9` |
| Yu Gothic | YuGothR.ttc | Version 1.95 | `cd24b5617c1e` |
| Malgun Gothic | malgun.ttf | Version 6.69 | `7a183cf1c6c5` |
| Microsoft YaHei | msyh.ttc | Version 6.31 | `d79c55e68b11` |

Many localised `.fon` variants have no registry entry, so they are recorded without a display name. Parsing the NE FONTDIR resource would name them; that is left for the re-run.

### Default generic families, from source
| Engine / OS | serif | sans-serif | monospace | cursive | fantasy | math | emoji |
|---|---|---|---|---|---|---|---|
| Blink / Windows | Times New Roman | Arial | Courier New, or **Consolas when ClearType is on** | Comic Sans MS | Impact | Cambria Math | — |
| Blink / macOS | Times | Helvetica | Menlo | Apple Chancery | Papyrus | STIX Two Math | — |
| Blink / Linux | Times New Roman | Arial | Monospace (fontconfig alias) | Comic Sans MS | Impact | Latin Modern Math | — |
| Gecko / Windows | Times New Roman | Arial | Consolas | Comic Sans MS | — | — | Segoe UI Emoji, Twemoji Mozilla |
| Gecko / macOS | Times, Times New Roman | Helvetica, Arial | Menlo | Apple Chancery | — | — | Apple Color Emoji |
| Gecko / Linux | serif | sans-serif | monospace (fontconfig decides) | cursive | — | — | Noto Color Emoji, Twemoji Mozilla |
| WebKit / macOS | Times | Helvetica | Courier | Apple Chancery | Papyrus | — | Apple Color Emoji (pictograph) |
| WebKit / iOS | Times | Helvetica | Courier | Snell Roundhand | Papyrus | — | AppleColorEmoji |

Sources:
- **Blink:** `chrome/app/resources/locale_settings_{win,mac,linux}.grd`.
- **Blink's ClearType rule:** `ShouldUseAlternateDefaultFixedFont` in `chrome/browser/ui/prefs/prefs_tab_helper.cc`. It switches a Courier default to `IDS_FIXED_FONT_FAMILY_ALT_WIN` (Consolas) when `SPI_GETFONTSMOOTHINGTYPE` is `FE_FONTSMOOTHINGCLEARTYPE`. On the dev host `FontSmoothingType` is 2 (ClearType), so Chrome there would default to Consolas. Each reference image needs the same check.
- **Gecko:** the `font.name-list.*` prefs inside `#ifdef XP_WIN` / `XP_MACOSX` / Linux blocks in `modules/libpref/init/all.js`. `font.name.*.x-western` is empty, and `font.default.x-western` is `serif`.
- **WebKit:** `UnifiedWebPreferences.yaml` `defaultValue.WebKit` for the common script, and `SettingsBaseCocoa.mm` for CJK and Hangul per-script defaults.
- Per-script defaults (Japanese, Korean, Han, Cyrillic, Arabic, Devanagari and others) for every engine are in `font-defaults.json`. Chromium's per-UI-locale `.xtb` overrides were not collected.

Edge may override Chromium's resources. Edge's defaults are recorded as unverified until a probe on a reference host reads `edge://settings/fonts`.

## ICU, CLDR and tzdata (R9.2)
| Browser | ICU | Data version | CLDR | tzdata | Where the data lives |
|---|---|---|---|---|---|
| Chrome 159.0.8154.112 | 78.2 (`chromium/deps/icu` @ `d3c612f44146`, README `78-2`) | 78.2.0.0 | 48 | **2026f** | `third_party/icu/common/icudtl.dat` (also `icudtb.dat`); flavour directories android, cast, chromeos, flutter, flutter_desktop, ios |
| Edge 159.0.4402.72 | assumed same as Chrome 159 (`status: unverified`) | | | | needs a probe |
| Brave 1.101.67 (Chromium 159.0.8154.113) | 78.2 (same ICU revision) | 78.2.0.0 | 48 | 2026f | as Chrome |
| Firefox 162.0.1 | **78.3** | 78.3.0.0 | 48 | **2026f** (`intl/tzdata`, ICU-23594; it overrides the 2026a still in `intl/icu/source`) | `config/external/icu/data/icudt78l.dat`, embedded through `icu_data.S` |
| Safari | OS ICU (libicucore) | | | | needs a probe per macOS build |

A realm host must load the ICU data file of its browser version: Chromium's `icudtl.dat` at the DEPS ICU revision, or Firefox's `icudt78l.dat` built with `intl/tzdata`. The engine's Intl output then matches, including time-zone rules. Chromium and Firefox use the same tzdata (2026f) and CLDR (48) at these pins. Their ICU patch versions differ (78.2 and 78.3).

## Keyboard layouts (R9.3)
`keyboard-layouts` reads xkeyboard-config `xkeyboard-config-2.49` and resolves each layout's default variant through its includes (latin, level3, kpdl, ...). It maps XKB key names to DOM `code` values in two steps: names to X keycodes through `keycodes/evdev`, then keycodes to `code` through Chromium's `ui/events/keycodes/dom/dom_code_data.inc`. Keysyms become `key` values through xorgproto `xorgproto-2026.1` `keysymdef.h` and Unicode keysyms. Dead keys are recorded as `{key: "Dead", dead: <name>}`.

Twenty layouts are covered at four levels (none, Shift, AltGr, Shift+AltGr), each with 47–49 alphanumeric keys: en-US (us), en-GB (gb), de-DE (de), fr-FR (fr), es-ES (es), es-419 (latam), it-IT (it), pt-PT (pt), pt-BR (br), ru-RU (ru, winkeys), uk-UA (ua, unicode), pl-PL (pl), tr-TR (tr), ja-JP-jis (jp, 106), ko-KR (kr, kr106), de-CH (ch), sv-SE (se), nl-NL (nl), fr-BE (be), fr-CA (ca). Two examples: de `Backquote` is a dead circumflex / `°` / `′` / `″`; fr `Digit1` is `&` / `1` / `¹` / `¡`.

Windows (KLID / kbd DLL) and macOS (`uchr`) maps for the same 20 layouts are `needs-probe`. Each record describes the probe: ToUnicodeEx over the Windows scancodes in `dom_code_data.inc`, and UCKeyTranslate over the macOS keycodes. CapsLock behaviour per key type and IME composition are not expanded yet.

The 20 layouts were chosen by assumption: the default layouts of large browser-locale markets. No public usage-share dataset for keyboard layouts was found (see notes).

## Native theme, colours, voices (R9.1)
Not observable from source alone in this pass. `harvest-status.json` lists eight harvests: Windows 11 26100 and 26200 × Chrome, Edge and Brave, and Ubuntu 24.04 × Chrome and Firefox. Each lists what it captures: control and scrollbar renderings and metrics, system colours in light and dark, forced-colours contrast themes, focus and selection colours, theme engine per control, font fallback, emoji font, speech voices, keyboard maps and IME, and wheel behaviour. All are `needs-probe`.
