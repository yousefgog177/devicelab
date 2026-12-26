# R7 notes (first pass, 2026-12-20)

## Collectors run
| Collector | Output | Inputs (all cached under `.cache/sources/<collector>/`) |
|---|---|---|
| `deps-map` | `research/components/deps-map.json` (106 records) | Chromium `DEPS` and `README.chromium` at 159.0.8154.112 and 159.0.8154.113. Dependency repos at the DEPS revisions on googlesource: `v8-version.h`, `SkMilestone.h`, ICU/flac/libjpeg/libyuv `README.chromium`, ffmpeg `RELEASE`, dav1d `meson.build`. Chromium `third_party/rust/chromium_crates_io/Cargo.lock`. Firefox moz.yaml files, NSS `TAG-INFO`/`nss.h`, ICU `uvernum.h`, Skia `SkMilestone.h`, ffvpx `README_MOZILLA` and `Cargo.lock`. WebKit `Source/ThirdParty` tree page and `SkMilestone.h`. brave-core `package.json`. |
| `ua-stylesheets` | `research/components/ua-stylesheets.json` (45 sheets plus a display diff) | Blink `core/html/resources/*.css` and `core/css/*.css` (directory listing from googlesource `?format=JSON`), Gecko `layout/style/res/*.css`, WebKit `Source/WebCore/css/*.css` (listings from GitHub tree pages) |
| `css-properties` | `research/components/css-properties.json` (one record per property name, plus a summary) | `css_properties.json5`, Gecko `servo/components/style/properties/{longhands,shorthands}.toml` + `data.py`, WebKit `CSSProperties.json` |
| `lite-components` | `research/components/<27 names>.json` and `index.json` | `deps-map.json`, licence files at DEPS revisions on googlesource, upstream release asset pages |

## Findings
- Gecko's property definitions moved from `longhands/*.mako.rs` to `longhands.toml`/`shorthands.toml` (437 longhand and 94 shorthand sections at FIREFOX_162_0_1_RELEASE). Inheritance comes from the style struct's `inherited` flag in `data.py`. Gecko aliases may carry a pref gate (`"flow-tolerance:layout.css.display-grid-lanes.enabled"`).
- Blink's `css_properties.json5` has no CSS-syntax initial values, only C++ `default_value`. Its animation info is only the `interpolable` flag.
- Brave 1.101.67 builds Chromium 159.0.8154.113. Every DEPS revision the collector reads is identical to Chrome's 159.0.8154.112.
- Edge's stable release notes list Edge versions (159.0.4402.55/.70/.72) but not the Chromium build.
- Firefox 162 vendors Skia m149, against Chromium's m159. Both trees use HarfBuzz 15.1.0, the jxl crate 0.8.0 and tzdata 2026f, with ICU 78.3 in Firefox and 78.2 in Chromium.
- Upstream binaries: rusty_v8 v158.1.0 (V8 15.8.62.23) covers all six targets plus musl, but Chrome 159 uses V8 15.9.128.73. mozjs-sys v153.9.0-0 (ESR) covers the six gnu targets. Dawn's tip releases cover win-x64, mac x64/arm64 and linux-x64. wgpu-native v29.0.1.1 covers the six targets, but Firefox uses wgpu 30. Cronet on Maven is Android-only (500.x). None matches an M1 revision.

## Assumptions
- WebKit tag `WebKit-7625.2.8.18.3` is reused from the R11 notes, which picked the highest `WebKit-*` tag. Its mapping to a Safari release is unconfirmed.
- Edge is mapped to Chromium 159 at the Chrome pin with `status: unverified`.
- The bindings in the component records restate the design in plans/01-research.md and plans/05-lite-engine.md. They are not validated.
- The display diff compares only bare-element selectors outside at-rules. Nested `@supports` blocks, such as Blink's `meter`/`progress`, are not captured.
- Licences for javascriptcore, neqo and jxl are marked `unverified`. The ffmpeg licence is the Chromium README's list (`partial`).

## Blocked / left
- **R7.1 is blocked:** no build spike was run (multi-hour native builds on six or eight targets). The plan per component is in `build.plannedSpike`.
- The Gecko `layout/style/res` listing from the GitHub tree page was truncated. The re-run should use `git ls-tree` on a blobless clone.
- Upstream version numbers for Firefox components whose `moz.yaml` gives only a commit: dav1d, libvpx, libaom, opus, libwebp, freetype and angle.
- Chromium per-component licence for ANGLE/Dawn/Skia was taken from the upstream LICENSE text, as a heuristic SPDX.
- WebKit `Source/ThirdParty` versions (ANGLE, libwebrtc) were not extracted, and Safari is not in M1.
- Requests to `api.github.com` returned 403 (anonymous rate limit, probably shared with other jobs on the connection), so GitHub tree HTML pages were used for directory listings.
