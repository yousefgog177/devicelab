# ADR 0004: Lite-mode engine base

- Status: proposed (drafted 2026-12-25, needs owner review). Nothing has been built. Every number under "Costs on this PC" is an estimate unless it is marked measured. The M0 spike below produces the numbers this ADR needs before it can be accepted
- Records: which engine components lite mode's native core is built on, and the spike that confirms the choice (plans/02-architecture.md "ADRs", row 4; PLAN.md "Open decisions").
- Scope: browser-environment emulation for testing. Nothing in this ADR concerns hiding automation or detection.

## Context

- **The open decision.** PLAN.md "Open decisions": "Lite-mode engine base: Servo-project components (Stylo for CSS, Taffy for layout, in the style of the Blitz engine) with devicelab's own inline, float, table and fragmentation layout, or another embeddable engine such as Ladybird's LibWeb. The M0 spike decides." PLAN.md M0 asks for "a lite-engine spike [that] proves the native core (CSS engine, layout and Skia painting) working from Node.js, and ADR 4 records the engine base."
- **Priority.** docs/OWNER-QUESTIONS.md item 11 (answered "default", 2026-12-25): the community submission service comes next, then (a) the lite engine spike, "heavy compiling".
- **What the plans already assume.**
  - plans/05-lite-engine.md "The engine base (ADR 4)": Stylo for the cascade and computed values, Taffy for flexbox, grid and block layout, devicelab's own inline, float, table, positioned, multi-column and fragmentation layout, HarfBuzz and ICU for text, Skia for paint, html5ever for parsing, all in one Rust native core under an engine-neutral DOM written in TypeScript. "The M0 spike runs this stack end to end from Node.js on the reference page suite and records its numbers in ADR 4."
  - plans/05 "Architecture": the native core keeps a DOM mirror that a batched mutation ring buffer updates. Stylo's DOM traits (`TDocument`, `TNode`, `TElement`, `TShadowRoot`) are implemented over the mirror (§"Cascade and computed values"). Taffy's `LayoutPartialTree` traits are implemented over the box tree, and Taffy calls back into devicelab's measure functions for inline content, tables and other formatting contexts (§"Layout modes"). Layout runs in each engine's fixed-point units (Blink and WebKit `LayoutUnit` at 1/64 px, Gecko app units at 1/60 px) through a Taffy fork that is generic over a `Unit` type.
  - plans/05 "Performance budgets by layer" and "Parity phases": L2 (M3) asks for WPT CSS agreement ≥ 90% and geometry within 1 CSS px on ≥ 95% of elements; L3 asks for screenshots within threshold on ≥ 80% of reference pages.
  - plans/02-architecture.md: `@devicelab/lite-native` is "the Rust core for style, layout, text and paint". The crates are `crates/lite-core` (the only napi-rs module), `lite-style`, `lite-layout`, `lite-text`, `lite-paint`, `lite-image` ("Crates" table). Node binding: napi-rs 3, ABI-stable across Node lines ("Tech stack"). Prebuilds per target, including `@devicelab/lite-native-win32-x64-msvc`. Size budget: `@devicelab/lite-native` < 40 MB per target ("Size budgets"). C++ components (Skia and others) build with GN and Ninja at the revision in `third_party/pins.json` ("Builds").
  - docs/adr/0001-monorepo-layout-and-tooling.md: "Rust crates (`crates/`) and native packages come later with the lite engine (plans/05); not part of this skeleton." No `crates/` directory exists yet.
- **Research.**
  - research/lite-components.md and research/components/{stylo,taffy,skia,harfbuzz,icu,freetype}.json: one pin for every Chromium-family profile, **Stylo v0.26.0** (`f8f9c17694db`) and **Taffy v0.17.0** (`c74da34971bf`). Firefox profiles may use the in-tree style crate at `FIREFOX_162_0_1_RELEASE`. Skia is **m159** (`9512aca3e71f`) for Chromium 159 and **m149** for Firefox 162. Every platform cell is `needs-build`: no component has been built, and `binding` is "design … not yet validated by a spike".
  - research/prior-art.md: Servo v0.9.0 and Blitz v0.3.0-beta.6 are patterns only ("Blitz is a pattern only: its latest tag is a beta"). WPT on wpt.fyi (wpt `378208ebc4`, 2026-12-18), css/ subtest pass rate: Chrome 159 93.21 %, Ladybird 93.57 %, Servo 57.12 %, Firefox 163.0b5 86.33 %. "Servo's weak css/ score matters for ADR 4. devicelab takes Stylo, the style engine, not Servo's layout. Servo's css/ results measure both together, so they don't isolate Stylo."
  - research/decisions.md D-013: corrections to the prior-art licences, and the finding that prebuilt engine binaries don't match the M1 browser versions, so devicelab builds its pinned components itself.
  - research/components/css-properties.json: 803 Blink entries, 556 Gecko entries, 715 WebKit entries. Servo-only properties are counted separately (`summary.servoOnlyExcluded`). How many Blink properties Stylo parses in its `servo` build (the build an embedder outside Firefox gets) is not recorded anywhere yet.
- **This PC** (checked read-only on 2026-12-25; no build was run):
  - 24 threads, 32 GB RAM (from the task brief). Free disk space: **C: 51 GB of 464 GB (90 % used)**, **D: 50 GB of 489 GB (90 % used)** (measured, `df`).
  - **Already installed:** Node 24.16.0, Python 3.13.14, git 2.54, Visual Studio 2026 (MSVC 14.52) and Visual Studio 2022 (MSVC 14.44).
  - **Not on `PATH`:** `rustup`, `cargo`, `rustc`, `clang-cl`, `ninja`, `gn`.
  - **The Chromium 159 checkout at `C:\src\chromium\src` (ADR 15) already contains:**
    - `third_party/skia` (290 MB), the m159 sources that research pins;
    - HarfBuzz, ICU and FreeType;
    - Chromium's `clang-cl` and `lld-link` (`third_party/llvm-build`);
    - a Rust toolchain, `rustc 1.101.0` with `cargo` (`third_party/rust-toolchain`);
    - `gn` and `ninja` (`buildtools/win`, `third_party/ninja`, `depot_tools`).
  - **Skia's own externals are missing:** `third_party/skia/third_party/externals` is empty. Chromium's `//skia` target pulls in Chromium's Rust font crates (skrifa, read-fonts), so Chromium's own Skia build can't simply be linked into an outside addon.

## Decision (proposed)

### 1. The engine base
Lite mode is built on **Servo-project components assembled by devicelab**, as plans/05 describes:

| Layer | Component | Pin (research) | Role in lite mode |
|---|---|---|---|
| Style | Stylo (`style`, `selectors`, `servo_arc`, `style_traits`), `servo` feature for Chromium and WebKit profiles | v0.26.0 `f8f9c17694db` | Selector matching, cascade, computed values, invalidation |
| Block, flex, grid layout | Taffy, later a fork generic over the layout unit | v0.17.0 `c74da34971bf` | Block, flexbox and grid algorithms, with measure callbacks into devicelab layout |
| Other layout | devicelab (`crates/lite-layout`) | — | Inline, floats, tables, positioned, multi-column, fragmentation |
| Text | HarfBuzz, ICU | Each browser's own version (HarfBuzz 15.1.0, ICU 78.2 for Chromium 159) | Shaping, segmentation, bidi |
| Paint | Skia, through a C shim | m159 `9512aca3e71f` (Chromium profiles) | Display lists, raster, screenshots |
| Parsing | html5ever | not pinned by research | HTML tokenizer and tree builder |
| Binding | napi-rs 3, one module (`crates/lite-core`) | not pinned by research | Node-API surface of `@devicelab/lite-native` |

- **Patterns only.** Blitz and Servo are read as examples of a Stylo, Taffy and paint integration (research/prior-art.md). devicelab does not depend on Blitz's crates. Blitz is a beta, it uses Parley for text and a non-Skia renderer, and it has no engine-unit arithmetic. Code copied from Blitz carries its `MIT OR Apache-2.0` notice.
- **Ladybird's LibWeb is the fallback.** It is examined only if the spike hits one of the triggers in §4. It is not built in M0.

**Why this base.**
- **It fits the architecture already designed.** plans/05 puts the DOM in TypeScript, engine-neutral, and runs scripts on each browser's own JavaScript engine (pinned V8, SpiderMonkey, JavaScriptCore). Only style, layout, text and paint are native, behind a host-call table. Stylo and Taffy are libraries that run over a caller-supplied tree through traits, so they slot into that boundary.
- **LibWeb would not fit that boundary.** As far as can be told without research, LibWeb carries its own DOM, its own bindings and its own JavaScript engine (LibJS), so using it would mean replacing the engine-neutral DOM and the realm-host design (ADR 7) rather than sitting under them. This point comes from general knowledge of the project, not from devicelab research. It is open question 9.
- **Firefox profiles get Firefox's own style engine.** Stylo is Firefox's style system, so Firefox profiles can run the exact style code of the target version (research/components/stylo.json `firefox-162`).
- **Licences.** Every component is permissive or file-level copyleft, compatible with either licence ADR 1 may choose (§5).
- **Known costs, accepted with this choice.**
  - Taffy and Stylo's `servo` build don't match Blink. Taffy computes in `f32`, not `LayoutUnit`. Stylo's `servo` build does not parse every Blink property.
  - devicelab writes the inline, float, table and fragmentation layout itself, which is the largest part of L2.
  - The spike measures the first two of these costs before the owner accepts them.

### 2. The M0 spike: what it must prove
The spike is a throwaway prototype. It answers one question: can this stack be built on this PC and called from Node.js on Windows, and how close does it get to Chrome 159 on simple pages? The spike must show seven things:

| # | Must prove | In scope | Out of scope |
|---|---|---|---|
| P1 | **Build on Windows.** A napi-rs `cdylib` (`lite_m0.node`, target `x86_64-pc-windows-msvc`) builds with Stylo, Taffy, html5ever and a static Skia m159 behind a C shim | Clean and incremental build, release profile, one CRT setting (`/MD`) across Rust and Skia | Other targets, cross-compilation, CI, prebuild packaging |
| P2 | **Called from Node via napi-rs.** Node 24 loads the addon and drives a document through a small API: `createDocument(html, css, viewport)`, `applyMutations(doc, ArrayBuffer)`, `computedStyle(doc, node, prop)`, `layout(doc)` → boxes, `paint(doc)` → RGBA `Buffer` and PNG, `free(doc)` | Main thread and one `worker_threads` worker; zero-copy `Buffer` for pixels | The generated host-call table, realm hosts, `pinned-v8` |
| P3 | **CSS cascade with Stylo.** Stylo's DOM traits over a minimal DOM mirror; a `Stylist` with a UA sheet and author sheets; computed values per element | Type, class, id, attribute, descendant, child and sibling selectors, `:not()`, `:is()`, `:nth-child()`, `:has()`, `@layer`, `@media`, custom properties, `!important`, inheritance, `style` attributes. One class-toggle restyle through `ElementSnapshot` invalidation. Parsing Blink's `html.css` (from `.cache/sources/ua-stylesheets/159.0.8154.112`), with every rejected rule and declaration counted | Per-version feature gating, the Stylo fork, CSSOM serialisation rules per family, animations, shadow DOM |
| P4 | **Block, flex and grid layout with Taffy.** A box tree from computed styles (`display`, anonymous blocks); Taffy's tree traits; a measure callback for text leaves | Block, flex and grid containers; `width`/`height`/`min`/`max`, margins, padding, borders, `gap`, `fr`, `auto` placement. Text leaves as single unwrapped lines, measured with Skia's font metrics (DirectWrite) | Inline formatting, line breaking, floats, tables, positioning, the generic-unit fork, HarfBuzz and ICU |
| P5 | **Skia paint.** A paint walk in CSS 2.2 Appendix E order inside one stacking context; CPU raster into an RGBA surface | Background colours, solid borders, `border-radius`, single-line text, `opacity` | Layers, compositing, images, gradients, filters, GPU raster |
| P6 | **Numbers against Chrome 159.** Computed styles, geometry and screenshots from full mode (`@devicelab/full`, Chrome 159, software rendering) on the same pages and viewport, compared by a script | 30 spike pages: 10 cascade, 10 block, flex and grid, 10 paint | The reference suite (about 400 pages, plans/08). It does not exist in the repository yet |
| P7 | **Stability, size and licences.** Repeated create, paint and free; addon size; licence inventory of the dependency tree | `cargo deny check licenses` against an allow-list | Fuzzing, the 10⁶-sequence property test |

The spike lives in `spikes/lite-m0/`, outside the pnpm and future Cargo workspaces. If ADR 4 is accepted, the code that survives moves into `crates/lite-core`, `crates/lite-style`, `crates/lite-layout` and `crates/lite-paint` (plans/02 "Crates"). This placement is a proposal; see open question 1.

### 3. Pass criteria
The thresholds are proposals (open question 5). The plans/05 L2 and L3 targets are used where they exist. Each check is measured on this PC and recorded in this ADR with the commit it ran at.

| # | Criterion | Pass | Basis |
|---|---|---|---|
| C1 | **Build time**, release, 24 threads | Clean addon build excluding Skia ≤ 20 min; Skia static library ≤ 30 min; incremental rebuild after a one-line change in the spike crate ≤ 90 s | Proposal; plans/02 asks for a warm CI run < 10 min overall |
| C2 | **Addon size**, release, stripped, Skia CPU raster only | `lite_m0.node` ≤ 40 MB | plans/02 "Size budgets" |
| C3 | **Cascade agreement.** For each element on the 10 cascade pages × 60 chosen longhands, Stylo's computed value (normalised: colours to `rgb()`/`rgba()`, lengths to px) equals Chrome 159's `getComputedStyle` | ≥ 95 % of pairs. Every mismatch classified as *not in servo build*, *serialisation* or *cascade bug*, with **zero** cascade bugs on the P3 selector list | L2 asks ≥ 90 % WPT; plans/05 CSS target is 100 % after the fork |
| C4 | **Property coverage** (measured, no threshold). Of the 803 Blink 159 entries in css-properties.json, how many parse in Stylo v0.26.0's `servo` build, and how many more its `gecko`-only definitions would add | Recorded | Sizes the Stylo fork plans/05 assumes |
| C5 | **Geometry**, block, flex and grid pages (no wrapped text) | Border boxes within 1 CSS px of Chrome on ≥ 95 % of elements. Exact-equality rate recorded separately, as the price of `f32` against `LayoutUnit` | L2 (plans/05) |
| C6 | **Screenshots**, paint pages without text | ≥ 80 % of pages within the screenshot threshold of ADR 6 / ADR 5 §3. Text pages are reported but not gated | L3 (plans/05) |
| C7 | **Performance**, indicative only: this PC is not the budget machine | Measured against plans/05: full style of 10,000 elements < 15 ms; layout of 1,000 boxes < 4 ms; 1920×1080 CPU raster < 12 ms; empty napi-rs call < 200 ns; flushing 1,000 mutations < 0.3 ms. A miss up to 3× is recorded. A miss of more than 3× needs an explanation | plans/05 "Performance budgets by layer" |
| C8 | **Stability** | 1,000 create, paint and free cycles with RSS growth < 5 MB; the same document API works from a `worker_threads` worker; no crash | Proposal |
| C9 | **Licences** | `cargo deny check licenses` passes with the allow-list MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, MPL-2.0, ISC, Zlib, Unicode-3.0. Every other licence listed here for review | plans/02 "Supply chain" |

### 4. Decision rule after the spike
- **Accept** this ADR with the measured numbers when C1, C2, C3, C5, C8 and C9 pass. C4, C6 and C7 inform the L2 and L3 plans but don't block.
- **Accept with a recorded risk** when only C6 or C7 misses. File the work under L3, or under performance.
- **Re-open, and run a one-week LibWeb evaluation** before accepting either base, in any of these cases:
  - C3 fails through *cascade bugs* rather than missing properties;
  - Taffy cannot host devicelab's measure callbacks for nested formatting contexts (P4);
  - C1 or P1 fails because Stylo or Skia can't be built on Windows within the two weeks.
  The evaluation would be a build on this PC, a desk study of embedding LibWeb under a foreign DOM and foreign JavaScript engines, and the same 30 pages.
- **C4 result.** A result under about 70 % (a proposal) doesn't change the base. It does go to the owner as a cost: the size of the Stylo fork for Chromium profiles.

### 5. Licences of each component
Licences come from research files where they exist. "Unverified" means no research file confirms the licence. Those come from the plans, or are not recorded at all.

| Component | Version | Licence | Basis | Spike? |
|---|---|---|---|---|
| Stylo | v0.26.0 | MPL-2.0 (file-level copyleft) | research/prior-art.md and stylo.json: declared in `style/Cargo.toml`. **No root licence file; per-file headers not checked** (prior-art.md "Left for the re-run") | yes |
| Taffy | v0.17.0 | MIT | research/prior-art.md: `LICENSE` file found at the pin | yes |
| Skia | m159 `9512aca3e71f` | BSD-3-Clause | research/components/skia.json: `LICENSE` at the revision | yes |
| skcms | bundled with Skia | BSD-3-Clause | plans/05 only: **unverified** | yes (inside Skia) |
| html5ever, markup5ever | — | MIT OR Apache-2.0 | plans/05 only: **unverified** | yes |
| napi-rs 3 | — | MIT | plans/05 only: **unverified** | yes |
| rayon | — | MIT OR Apache-2.0 | plans/05 only: **unverified** | yes (via Stylo) |
| Transitive crates | — | to be listed | C9 output | yes |
| HarfBuzz | 15.1.0 | MIT-Modern-Variant ("Old MIT" in plans/05) | research/components/harfbuzz.json, from README.chromium | no (L2) |
| ICU | 78.2 | MIT, BSD-2-Clause, BSD-3-Clause, HPND-sell-variant, ICU, MIT-0, NAIST-2003, Unicode-3.0 | research/components/icu.json, from README.chromium | no (L2) |
| FreeType | 2.15.0 (Chromium rev) | FTL | research/components/freetype.json, from README.chromium | no |
| Blitz (pattern) | v0.3.0-beta.6 | MIT OR Apache-2.0 | research/prior-art.md: both licence files found | pattern only |
| Servo (pattern) | v0.9.0 | MPL-2.0 | research/prior-art.md | pattern only |
| skia-safe / rust-skia (fallback route, §6) | — | **not recorded by research** | — | only if the fallback is used |
| Ladybird LibWeb (alternative) | 1.0-8fef7d87513 (the wpt.fyi run) | **not recorded by research** (prior-art.json has only its WPT results) | — | no |

- **MPL-2.0 for Stylo.** Changes to Stylo's own files, which plans/05's fork makes, must be published under MPL-2.0. devicelab's own files may keep the licence ADR 1 chooses, MIT or Apache-2.0. A larger work that combines them is allowed.
- **Before acceptance.** The per-file Stylo headers should be checked, because only `style/Cargo.toml` was read.

### 6. Spike plan (10 working days, plus up to 4 days of buffer)

| Day | Work | Checkpoint |
|---|---|---|
| 0 (prep, needs internet) | Install the Rust toolchain (open question 2). Create `spikes/lite-m0/` with a `rust-toolchain.toml`. Add dependencies: `stylo` 0.26.0, `taffy` 0.17.0, `html5ever`, `napi` 3, `napi-derive`, `cc`, `png`. Run `cargo fetch`, then `cargo vendor` so later days build offline. Pick a `CARGO_TARGET_DIR` with room (see costs) | Dependency tree resolved and vendored; download size and crate count recorded |
| 1–2 | **Skia.** A standalone GN build of the m159 copy at `C:\src\chromium\src\third_party\skia`, with Chromium's `gn`, `ninja` and `clang-cl`. Static library, CPU raster only, externals disabled (`skia_use_libpng_*`, `skia_use_libjpeg_turbo_*`, `skia_use_libwebp_*`, `skia_use_expat`, `skia_use_icu`, `skia_use_harfbuzz`, `skia_use_zlib`, `skia_use_fontations`, `skia_enable_pdf` all off; DirectWrite fonts). A C shim of about 20 functions (surface, canvas, rect, rrect, path, paint, font measure and draw, read pixels) compiled by `cc`. A napi-rs hello-world returns a 100×100 PNG to Node | P1 (partial), P2. **Day-2 gate:** if the GN build of the in-tree copy fails on missing externals, switch to the skia-safe route. That route downloads prebuilt binaries or Skia's externals, and its milestone differs from m159, which is recorded as a deviation |
| 3–5 | **Stylo.** A minimal DOM mirror (nodes, attributes, text) fed from html5ever. `TDocument`, `TNode` and `TElement` implementations, using Blitz's DOM crate as the pattern. A `Stylist` with a UA sheet and author sheets. Computed-value queries. A Blink `html.css` parse report. The C4 count (from `longhands.toml` engine annotations and parse attempts over the css-properties.json Blink list). A class-toggle invalidation test | P3; C3 and C4 data |
| 6–7 | **Taffy.** A box tree from computed styles, Taffy's tree traits, and text-leaf measurement through the Skia shim. Geometry output. Reference capture with `@devicelab/full` on Chrome 159 (software rendering, same viewport and DPR) for the 30 pages. A comparison script for styles and boxes | P4, P6; C3, C5 |
| 8 | **Paint.** The paint walk, the Skia raster and PNG output; screenshot comparison against full mode | P5; C6 |
| 9 | A minimal mutation buffer and flush; the C7 benchmarks; the C8 stability loop and worker test | C7, C8 |
| 10 | `cargo deny`, the addon size and build timings (clean and incremental). Write the measured numbers into this ADR and apply the §4 decision rule | C1, C2, C9; ADR ready for owner review |
| 11–14 | Buffer for Skia build problems and the size of the Stylo trait surface. Stop at day 14 whatever the state, and record what was proved | — |

### 7. Costs on this PC
Measured values are marked; everything else is an estimate to be replaced by the spike's own measurements.

| Item | Download | Disk | Time (24 threads) | Note |
|---|---|---|---|---|
| Rust toolchain via rustup, stable, minimal profile, MSVC host | ~250–350 MB (est.) | ~1–1.5 GB (est.) | minutes | Zero if Chromium's `rustc 1.101.0` and `cargo` are usable outside the Chromium build. That is unverified: it is a Chromium-built toolchain |
| MSVC, Windows SDK | 0 | 0 | — | Installed (measured: MSVC 14.52 and 14.44) |
| `clang-cl`, `lld-link`, `gn`, `ninja` | 0 | 0 | — | In the Chromium checkout and depot_tools (measured) |
| Python for Stylo's code generation | 0 | 0 | — | Python 3.13.14 installed (measured). Whether Stylo's build script accepts 3.13 is unverified |
| Crates (Stylo, Taffy, html5ever, napi-rs and dependencies) | ~100–200 MB, ~300–450 crates (est.) | ~1–2 GB in the Cargo registry plus the vendored copy (est.) | — | The only required download if the in-tree Skia build works |
| Skia m159 sources | 0 | 290 MB, already present (measured) | — | `C:\src\chromium\src\third_party\skia` |
| Skia static build | 0 | ~1–2 GB objects, library ~30–60 MB (est.) | ~5–15 min clean (est.) | |
| Skia fallback (skia-safe) | prebuilt binaries ~30–80 MB, or 1–2 GB of Skia externals for a source build (est.) | ~1–3 GB (est.) | 0 (prebuilt) or ~15–30 min (est.) | Only after the day-2 gate. Hard on a limited connection |
| Rust target directory | 0 | debug ~3–6 GB, release ~1.5–3 GB (est.) | clean release ~6–15 min, incremental ~20–90 s (est.); link peak ~4–8 GB RAM (est.) | Stylo is the largest crate |
| Reference capture (full mode, Chrome 159) | 0 | < 100 MB | minutes | Uses the existing full-mode code |
| **Total** | **~0.4–0.6 GB** (in-tree Skia), up to ~2.5 GB with the fallback (est.) | **~8–15 GB** (est.) | Clean build of everything ~15–30 min (est.) | |

- **Disk space.** Both drives are 90 % full, with about 50 GB free each (measured). The spike should keep its target directory and vendored crates on one drive with at least 20 GB free after the build, and should remove the debug target directory when the spike ends.
- **CPU contention.** A Chromium build (16 jobs by default, ADR 15) running at the same time would distort C1 and C7. Spike timings should be taken with no Chromium build running.

## Alternatives considered
- **Ladybird's LibWeb as the whole engine.**
  - **For it:** WPT css/ 93.57 % (research/prior-art.md), close to Chrome's 93.21 %, so it starts far ahead of devicelab's own layout.
  - **Against it:**
    - It brings its own DOM, bindings and JavaScript engine. That conflicts with the engine-neutral DOM and per-browser realm hosts (plans/05, ADR 7).
    - It is C++ rather than Rust, so it would need its own binding and build path outside napi-rs's crate model.
    - Its layout is its own, not any target browser's, so engine-exact arithmetic would still be devicelab's work.
    - Its Windows build status and licence are not recorded by research (unverified).
  - **Verdict:** kept as the fallback behind the §4 triggers.
- **Servo as the whole engine.** WPT css/ 57.12 %. Its layout and script are coupled to its own DOM and SpiderMonkey. Rejected; its style crate is what this ADR takes.
- **Blitz as a dependency.** It assembles Stylo and Taffy already, but its latest tag is a beta (v0.3.0-beta.6), it uses Parley text and a non-Skia renderer, and it has no fixed-point layout units. Used as a pattern only.
- **skia-safe (rust-skia) instead of a C shim over a GN-built Skia.** Faster to start, and it is the day-2 fallback. It pins its own Skia milestone rather than the profile's (m159), it downloads binaries or externals at build time, and its licence is not recorded by research. plans/05 and skia.json already plan a C shim.
- **Writing style and layout from scratch.** No reuse of a shipping cascade. Rejected for the cascade. Layout outside Taffy's three modes is devicelab's work under any option.
- **Extracting Blink or WebKit components.** These are the target engines, but their style and layout are not separable from their DOM and build systems at reasonable cost, and full mode already runs the real browsers. Rejected.

## Consequences
- **If accepted,** `crates/` is created with `lite-core`, `lite-style`, `lite-layout` and `lite-paint` (plans/02), and ADR 1's "crates come later" ends. `third_party/pins.json` gains Stylo, Taffy and Skia entries with the spike's build recipe, and research/components/{stylo,taffy,skia}.json get their first `win-x64` build results (`buildMinutes`, `binaryMB`, `linkMode`).
- **Toolchain.** A Rust toolchain becomes a requirement on the build machine (open question 2). The Skia build depends on a Chromium checkout, or on Skia's externals.
- **The Stylo fork is the main long-term cost** for Chromium and WebKit profiles. C4 sizes it. As MPL-2.0 code, the fork must be published.
- **Taffy's `f32`.** Exact geometry for Chromium profiles needs the generic-unit fork plans/05 describes. C5's exact-match rate shows how far plain Taffy is from `LayoutUnit` results.
- **Firefox profiles** need Firefox's Skia m149, not m159 (research/lite-components.md), so a second Skia build per target follows at L6.
- **What the spike does not show:** it says nothing about inline layout, text shaping, tables, floats or fragmentation. Those remain the largest L2 risk under either base.
- **If the spike triggers §4,** the LibWeb evaluation adds about one week, plus a C++ build of unknown size on this PC (unverified).

## Open questions
1. **Spike location.** `spikes/lite-m0/`, outside the workspaces and promoted later (recommended), or straight into `crates/lite-*`?
2. **Rust toolchain.** Install rustup stable, pinned by `rust-toolchain.toml` (recommended; about 300 MB download, estimated), or try Chromium's bundled `rustc 1.101.0` first to save the download?
3. **Skia route.** A GN build of the in-tree m159 copy with a C shim (recommended: pin-exact, offline), or skia-safe from the start (faster, wrong milestone, needs downloads)?
4. **Reference browser for P6.** Stock Chrome 159 through full mode with software rendering (recommended), or the local devicelab Chromium build (ADR 15)?
5. **Thresholds.** Confirm C1–C9, in particular C3 at 95 %, C5 at 95 % within 1 px and the C4 cost line at 70 %.
6. **Stylo build mode.** Run Chromium profiles on Stylo's `servo` build plus an devicelab fork (plans/05), and accept an MPL-2.0 fork that has to be published and kept up to date?
7. **Generic-unit Taffy fork.** Start it in L2 only if C5's exact-match rate is low, or plan it from the start? Should a generic unit type be proposed upstream to Taffy?
8. **Disk space.** Which drive takes the spike's roughly 15 GB (estimated), given that both C: and D: are 90 % full?
9. **LibWeb trigger.** Accept the §4 rule as the only route to evaluating LibWeb, or spend one desk day on LibWeb's embedding and Windows build during M0 anyway?
10. **Timing.** The owner ordered the submission service first (OWNER-QUESTIONS item 11). Should the spike's day-0 downloads be done ahead of time, while the connection is free?
