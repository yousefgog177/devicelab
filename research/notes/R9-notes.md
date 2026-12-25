# R9 notes (first pass, 2026-12-20)

## Collectors run
| Collector | Output | Notes |
|---|---|---|
| `fonts-inventory` | `research/os/fonts/dev-win11-local.json` | Probe on this host. Pure-JS sfnt/TTC reader for the name, OS/2 and head tables and table checksums; SHA-256 per file. Raw registry font list and OS info are in `research/os/probes/dev-win11-local/`. 545 files, 376 faces, 202 families. |
| `font-defaults` | `research/os/font-defaults.json` | Chromium `locale_settings_{win,mac,linux}.grd` and `prefs_tab_helper.cc`; Firefox `all.js` (tracks `#if` blocks); WebKit `UnifiedWebPreferences.yaml` and `SettingsBaseCocoa.mm`. |
| `icu-versions` | `research/os/icu-versions.json` | Chromium ICU deps repo at the DEPS revision (`README.chromium`, `icuver.txt`, `zoneinfo64.txt`, `common/` listing); Firefox `intl/icu`, `intl/tzdata` and `config/external/icu/data`. |
| `keyboard-layouts` | `research/os/keyboard-layouts.json` | xkeyboard-config `xkeyboard-config-2.49` (symbols for 20 layouts plus latin, level3 and kpdl; `keycodes/evdev`), xorgproto `xorgproto-2026.1` `keysymdef.h`, Chromium `dom_code_data.inc`. |

Hand-built from collector outputs: `research/os/font-sets/{dev-win11-local,windows-11-26100,windows-11-26200,ubuntu-24.04}.json` (the plan's R9 sample shape) and `research/os/harvest-status.json` (8 required harvests).

## Findings
- ICU/CLDR/tz: Chrome 159 and Brave 1.101 have ICU 78.2, CLDR 48 and tz 2026f. Firefox 162 has ICU 78.3, CLDR 48 and tz 2026f; its `intl/tzdata` overrides the 2026a in `intl/icu/source`. Firefox embeds `icudt78l.dat` via `icu_data.S`.
- Chromium on Windows defaults monospace to Consolas, not Courier New, when ClearType is on (`ShouldUseAlternateDefaultFixedFont`). The dev host has `FontSmoothingType` = 2 (ClearType), raw output in `research/os/probes/dev-win11-local/font-smoothing.txt`.
- Gecko leaves `font.name.*.x-western` empty and sets `font.name-list.*` per platform. On Linux the list entries are generic names, so fontconfig decides.
- WebKit macOS common-script defaults come from `UnifiedWebPreferences.yaml` (Times/Helvetica/Courier/Apple Chancery/Papyrus), not from `SettingsBaseCocoa.mm`, which sets only CJK/Hangul there.
- The dev host is Windows 11 Pro build 26300.10251 (26H2), which is not an M1 build. The registry ProductName reads "Windows 10 Pro" while `os.version()` reports "Windows 11 Pro"; both values are in `research/os/probes/dev-win11-local/os-info.json`.

## Assumptions
- The 20 layouts are the defaults for large browser-locale markets: en-US, en-GB, de-DE, fr-FR, es-ES, es-419, it-IT, pt-PT, pt-BR, ru-RU, uk-UA, pl-PL, tr-TR, ja-JP (JIS), ko-KR, de-CH, sv-SE, nl-NL, fr-BE and fr-CA. No public dataset of keyboard-layout usage share was found, so this list is an assumption to review.
- Levels are mapped as none/Shift/AltGr/Shift+AltGr, assuming four-level key types with `level3(ralt_switch)`. CapsLock is not expanded per key type.
- The XKB include merge is per level: a later include overrides a level unless it is NoSymbol. `replace` replaces the whole key. Only Group1 is read.
- Edge font defaults and ICU are assumed equal to Chromium's (marked unverified).

## Blocked / left
- **R9.1 is blocked:** native theme, system colours, forced colours, focus and selection colours, font fallback, speech voices, IME and wheel behaviour all need the harvest probe in full mode on Windows 11 26100/26200 and Ubuntu 24.04 reference hosts. None was run. `harvest-status.json` lists the probes. Reference-image font inventories (`fonts-inventory` on clean 26100/26200 images, plus add-ons) also need those hosts.
- The Linux walk for `fonts-inventory` (fontconfig dirs plus `fc-match` per generic and script) is not implemented. The collector currently refuses to run off Windows.
- Windows (ToUnicodeEx over KLIDs) and macOS (UCKeyTranslate) keyboard maps are needs-probe.
- Safari's ICU and tz come from the OS (libicucore), so they need a probe per macOS build.
- Display names for `.fon` files with no registry entry need an NE FONTDIR parser.
- Chromium's per-UI-locale font `.xtb` overrides were not collected.
