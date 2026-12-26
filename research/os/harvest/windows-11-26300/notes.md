# Harvest notes: Windows 11 build 26300, Edge 159 (2026-12-26)

The first run of the harvest probe (plans/12 section 1), on the development host `dev-win11-local`. This host runs Windows 11 Pro build 26300.10251 (26H2). It is not a reference host, and 26300 is not one of the M1 builds (26100, 26200). Every value is labelled `measured` and `unverified`.

## What was run
| File | Role |
|---|---|
| `research/os/harvest/os-fonts.mjs` | Decides which font families ship with Windows and writes `os-font-families.json` |
| `research/os/harvest/harvest.html` | Harvest page: computed system colours, control boxes and baselines, scrollbar widths, focus ring |
| `research/os/harvest/run.mjs` | Runner: starts Edge with a fresh temporary profile and drives the page over CDP. It also reads fonts (`CSS.getPlatformFontsForNode`) and pixel samples (screenshots) |
| `research/os/harvest/windows-11-26300/edge-159/harvest.json` | Harvest record: collector header, provenance `measured`, browser 159.0.4402.78, OS build 26300.10251, date, `review: draft` |
| `research/os/harvest/windows-11-26300/os-font-families.json` | Font families that ship with Windows on this host. Left-out fonts are counted, never named |

Conditions:
- Edge 159.0.4402.78 in `--headless=new` mode, with graphics backend d3d11, at 1280×1000 and device pixel ratio 1. Focus emulation was on.
- `prefers-color-scheme` was emulated light and then dark, with the root `color-scheme` set to match. `forced-colors` was emulated `none`, plus one `active` pass per scheme.
- No system setting was changed. The host's settings were read from the registry, read only: apps use dark mode, the accent colour is `#d0000c` (not the Windows default `#0078d4`), and high contrast is off.

Repeatability:
- Two headless runs wrote byte-identical records (only the output path differed).
- A headed run (`--headed`) gave identical values.
- Every browser was closed, and every temporary profile directory was removed.

## Which fonts count as shipping with Windows
A file in `%WINDIR%\Fonts` ships with Windows when `fsutil hardlink list` shows a hard link into `%WINDIR%\WinSxS`. Such a link means the servicing stack installed the file (Features on Demand included). Files copied in by an application installer have no such link.

On this host:
- 157 of 353 sfnt files qualify, holding 103 family names (legacy and typographic names).
- 196 files were left out. They hold 127 family names, mostly office-suite fonts plus a few developer and design fonts.

The run keeps only those 103 families. Edge reports a localised family name when the element's language has one: with `lang=zh-TW` it reports 微軟正黑體 for Microsoft JhengHei. For that reason the PostScript name of a shipped face is matched first. No harvested sample used a left-out font (`excludedFaces: 0`).

The method leans conservative. Cascadia Code and Cascadia Mono are in the font folder without a WinSxS link here, so they are left out even if some Windows builds ship them.

## What the parts got
- **`theme/windows-11-26300-chromium`** (new). It has measured values for:
  - `systemColors`: the light scheme, 19 CSS Color 4 keywords plus 23 deprecated ones.
  - `colorSchemes`: light and dark.
  - `accentColor`: `rgb(0, 117, 255)`.
  - `scrollbarWidth`: 15.
  - `scrollbar`: classic (it takes layout width), 15 px thick, 10 px for `thin`, 0 for `none`, 15 for `gutter: stable`. Arrows are drawn and the thumb shows without hover.
  - `focusAndSelection`: the focus ring is `auto`, 1 px, `rgb(16, 16, 16)`, offset 0. The active selection paints `#3367d1`.
  - `controls`: 27 control types with their DOM-reachable states.

  `contrastThemes` stays missing (needs-probe).
- **`fonts/windows-11-26300`** (refreshed). It gains measured values:
  - `generics.chromium.emoji` is Segoe UI Emoji.
  - `generics.chromium.system-ui` is Segoe UI.
  - `fallback.chromium` covers 60 script samples (ISO 15924; Han per language), each resolved to at least one shipped font.

  The harvest's resolved family for standard, serif, sans-serif, monospace, cursive, fantasy and math is now a second source, and all seven agree. That includes the ClearType-inferred monospace default (Consolas), so the inferred value is now cross-checked.
- **`profiles/composed/example-win11-edge-rtx5070ti-1440p-full.json`** now uses `theme/windows-11-26300-chromium` instead of the 26200 theme. Its rules run clean, and the earlier `theme.match-os-build` mismatch is gone.

## Differences from the generated 26100/26200 preview parts
The preview theme parts (`windows-11-26100-chromium`, `windows-11-26200-chromium`) define only `os` and `family`. Every appearance value is listed missing. So no measured value conflicts with a preview value; everything above is new. The preview fonts parts carry the same public defaults as 26300 (identical `generics` and `perScript`). They lack `monospace` (no ClearType reading for those builds), `emoji`, `system-ui` and `fallback`.

Different builds are expected to differ. The points below are either expected or look like errors in what the previews assume:

1. **Likely generation error: the accent colour.** The generator, and plans/12's table ("Accent colour: Windows accent setting"), describe `accentColor` as the OS default accent colour. Edge 159 does not read the OS accent. With the host accent set to `#d0000c`:
   - `AccentColor` stays `rgb(0, 117, 255)` (Chromium's `#0075ff`) in both schemes, and `AccentColorText` stays black.
   - Default control fills (progress, range, checked checkbox) paint `#0075ff` in light and `#99c8ff` in dark.
   - `Highlight` is `rgb(0, 120, 212)` in light, not the host accent.

   The value is therefore the browser's constant, not an OS read, and the preview parts' missing entry points the probe at an OS value that Chromium does not use. The pipeline now records `accentColor` only when it cannot be the host's own accent. A unit test covers the case where the two coincide.
2. **Selection is not painted with `Highlight`.** The active selection paints `#3367d1` in light and `#0438a2` in dark, while `Highlight` computes to `rgb(0, 120, 212)` and `rgb(25, 103, 210)`. A lite renderer that paints selection from the `Highlight` system colour would be wrong. `focusAndSelection.selection` holds the painted colour.
3. **Forced colours.** The emulated `forced-colors: active` palettes are recorded in the harvest record, not in `contrastThemes`:
   - Light uses Canvas `#fff`, LinkText `#00009f`, GrayText `#600000`, Highlight `#37006e`. That is the legacy High Contrast White set.
   - Dark uses Canvas `#000`, LinkText `#ff0`, GrayText `#3ff23f`, Highlight `#1aebff`, which resembles Night sky.

   These are Chromium's built-in emulation palettes, not the Windows 11 contrast themes, which need the OS user switched to each theme. `AccentColor` stays `#0075ff` under forced colours.
4. **Minor generator quirk.** The preview theme parts copy the probe text of the first harvest-status record into every missing entry. For example, `windows-11-26200-chromium` says "with chrome-159" even though its subject is chrome-159, edge-159 and brave-1.101. This is cosmetic.
5. **Edge font defaults.** `research/os/font-defaults.json` lists edge-159 as unverified for Chromium's Windows defaults. Measured Edge 159 agrees on every generic. It also agrees on the per-script standard family where an installed candidate exists: Japanese Yu Gothic (Meiryo is not installed), Korean Malgun Gothic, Simplified Chinese Microsoft YaHei and Traditional Chinese Microsoft JhengHei.
6. **Not generation errors, but gaps the previews cannot close.** Several Chromium per-script defaults name fonts from optional Windows supplemental font features that this host lacks:
   - Japanese serif: Yu Mincho, MS PMincho.
   - Korean serif, cursive and monospace: Batang, Gungsuh, GulimChe.
   - Simplified Chinese cursive: KaiTi.
   - Traditional Chinese serif, cursive and monospace: PMingLiU, DFKai-SB, MingLiU.

   Whether a reference image of 26100 or 26200 has them decides those families.
7. **`families` of `fonts/windows-11-26300` is a development-machine inventory.** By the WinSxS method above, 196 of its 353 sfnt files were installed by applications, not Windows. The part's provenance note already says this. Filtering `families` and `files` with `os-font-families.json` would make it an OS set; that change is not made here.
8. **Unsupported generics.** `ui-serif`, `ui-sans-serif`, `ui-monospace`, `ui-rounded` and `fangsong` are not supported by Edge 159 on Windows and resolve to the standard font (Times New Roman). The `emoji` generic with Latin text also uses Times New Roman. These are kept in the harvest record only.
9. **Device pixel ratio.** Only the date and time inputs change size with device pixel ratio. For example, `input[type=date]` is 116.328 px wide at DPR 1, 118.328 at 1.25, 119.328 at 1.5 and 122.328 at 2; `time`, `month`, `week` and `datetime-local` move the same way. The part holds DPR 1. The other ratios are in `controlsDprDiff`. Control metrics are identical in the dark scheme.

## Not measured, and why
- **Contrast themes (Aquatic, Desert, Dusk, Night sky):** each needs the OS user switched to that theme. This run never changes system settings.
- **Hover and active control states:** they need pointer input. **Browser zoom steps** were not run either.
- **Inactive selection:** needs the window to lose focus. **Caret width:** the caret blinks and is not in computed style.
- **Control renders for the lite painters,** text metrics, media, speech voices, keyboard maps and automation: these are other harvest pages of plans/12 section 1.
- **The OS default accent colour itself:** this host's accent is not the default. It is not needed for Chromium, which ignores it (point 1 above).
- **Reference-host confirmation:** this is the development host, so every value stays `unverified`.
