# Sub-plan 1: Research

## Goal
Build the knowledge base that devicelab's chosen components and mechanisms need: what the specs require, how each browser and OS behaves, how each real browser component is built and embedded, how each browser is configured and automated, and which data sources supply each profile value. Research output is data and decisions, written so the profile pipeline, both engines, the network lab, the instrumentation layer and the validation suite read it directly. Every claim a package depends on exists as a machine-readable record as well as prose.

## How to read this plan
Each track (R1–R14) has the same parts:
- **Questions:** what the track answers for the technique devicelab uses.
- **Methods and tools:** how the answers are obtained, including the collector scripts that extract data from browser sources and the probes that observe behaviour in full mode.
- **Sources:** where the evidence comes from.
- **Output:** the files the track writes, with their schema and a sample record.
- **Usage:** which package reads each output, how, and what it does with it.
- **Exit checks:** measurable conditions for the track to be complete.

## Research operations

### Roles
| Role | Who | Responsibility |
|---|---|---|
| Track owner | One engineer per track | Writes the brief, reviews every record, signs off the exit checks |
| Research sub-agent | One per track | Searches sources, writes notes and records with citations |
| Cross-check sub-agent | One per track | Re-derives every claim from an independent source and flags conflicts |
| Collector scripts | `tools/collectors/` | Extract tables from browser source trees per version, deterministically |
| Probe runs | Full mode on reference hosts | Observe behaviour that no source documents |
| Reviewer | Track owner or a second engineer | Approves records and records decisions in `research/decisions.md` |

### Sub-agent briefs
Every track starts with a brief in `research/briefs/R<n>.md`:
```markdown
# R8 brief
Questions: (numbered list, each answerable with a record)
Scope: browsers × versions × OSes in the profile set
Sources, in order of authority: spec > browser source at a pinned revision > vendor docs > datasets > articles
Output files and schemas: research/network/*.json (schema: research/schemas/network-knob.schema.json)
Method rules: every claim carries a source; tables a collector can extract are extracted by the collector
Done when: exit checks R8.1–R8.6 pass
```
The research sub-agent receives the brief, the schemas and the list of existing records, and returns new records plus a notes file. The cross-check sub-agent receives the questions and the schemas without the first agent's answers, so its verdicts are independent.

### Citation format
Every record carries a `sources` array. Each entry is one of:
```json
{ "kind": "spec", "url": "https://fetch.spec.whatwg.org/#concept-request-mode", "section": "2.2.5", "checked": "2027-01-12" }
{ "kind": "source", "repo": "chromium/src", "path": "net/base/net_error_list.h", "revision": "c1a2b3d", "lines": "112-118", "checked": "2027-01-12" }
{ "kind": "probe", "run": "harvest/2027-01-14/win11-chrome-132/probe-0042.json", "host": "pool-win-07" }
{ "kind": "dataset", "name": "gpuinfo.org", "url": "https://vulkan.gpuinfo.org/displayreport.php?id=12345", "retrieved": "2027-01-10" }
{ "kind": "vendor-doc", "url": "https://learn.microsoft.com/...", "retrieved": "2027-01-10" }
```
Source revisions are commit hashes or release tags, so every claim can be re-checked against exactly the code it describes.

### Review workflow
```text
 brief ──▶ research sub-agent ──▶ records + notes ──┐
                                                     ├──▶ diff tool ──▶ conflicts ──▶ reviewer ──▶ merged records
 brief ──▶ cross-check sub-agent ──▶ verdicts ───────┘                                    │
                                                                                          ▼
                                                                          research/decisions.md (ADR inputs)
```
- `devicelab research review R8` opens a terminal diff of every new or changed record with its sources and the cross-check verdict; the reviewer approves, corrects or rejects each.
- A record with an open conflict stays in `research/pending/`, and profiles that depend on it are held in review until it's resolved.
- Decisions go into `research/decisions.md` with the date, the evidence and the ADR they feed.

### Keeping tracks alive
- R2, R5, R8, R9, R10, R11, R12 and R14 are **living tracks**: they re-run on every browser release (stable, and beta two weeks ahead), every OS feature release, and every release of a component devicelab embeds.
- The release watcher (`tools/release-watch`) polls Chrome for Testing's JSON endpoints, Mozilla's product-details JSON, Apple's Safari release notes, Microsoft Edge's release feed, Brave's GitHub releases, Node.js releases, and the repositories of every embedded component. Each new release opens a research job.
- The job re-runs every collector at the new revision, diffs the output against the previous version, and opens one review item per changed record. Unchanged records get a new `checked` date automatically.
- Probe-based records are re-captured on the reference host pool within 48 hours of a stable release.

### Usage
- Maintainers run `devicelab research run R2 --browser chrome --version 133` to re-run a track for one release, and `devicelab research status` to see open review items per track.
- Every package that consumes research data imports it through `@devicelab/data-pipeline`, which serves records in the `approved` review state.

---

## R1. Web platform specs

### Questions
- For each API in the profile surface: every value it exposes, the spec rules for it (ranges, rounding, clamping, exposure in windows and workers, `[SecureContext]`), and the web-platform-tests directories that test it.
- For each processing model lite mode implements (event loop, navigation, fetch, cascade, layout): the exact algorithm steps, so implementation and parity tests cite them.

### Scope
- WHATWG HTML: the event loop and "update the rendering", timers and their clamping, navigation and session history, the back/forward cache, browsing contexts and agent clusters, Canvas 2D, OffscreenCanvas, ImageBitmap, Path2D, workers and worklets, forms and constraint validation, dialogs, `popover`, drag and drop.
- DOM, Fetch, URL, Encoding, Streams, Storage, IndexedDB, Service Workers, the Cache API, Web Locks, Broadcast Channel.
- CSS: Cascade 5 and 6 (layers, scope), Selectors 4, Values and Units 4, Media Queries 4 and 5, CSSOM and CSSOM View, Flexbox, Grid (including subgrid and masonry work), Box Alignment, Positioned Layout, Anchor Positioning, Multi-column, Fragmentation, Writing Modes, Text 3 and 4, Fonts 4 and 5, Color 4 and 5, Containment and container queries, Transforms, Animations, Transitions, Web Animations, Scroll-driven Animations, View Transitions, Scroll Snap, Overflow, Masking, Filter Effects, Compositing and Blending.
- Graphics: Khronos WebGL 1.0 and 2.0 and the extension registry; W3C WebGPU and WGSL; WebCodecs; Media Capabilities; Media Source Extensions; Encrypted Media Extensions; Web Audio.
- Device and identity APIs: `hardwareConcurrency`, Device Memory, User-Agent Client Hints, Screen Orientation, Window Management, Compute Pressure, Idle Detection, Generic Sensors, Geolocation, Media Capture, WebAuthn, Web Bluetooth, WebUSB, WebHID, Web Serial, Gamepad, Keyboard Map, Local Font Access, Network Information, Battery Status.
- Security model: Secure Contexts, Permissions and Permissions Policy, CSP 3, Mixed Content, Referrer Policy, COOP, COEP, CORP, CORS, Private Network Access, storage partitioning, CHIPS, HSTS.
- Performance and observation: High Resolution Time, Performance Timeline, Resource Timing, Navigation Timing, Server Timing, Long Tasks, Long Animation Frames, Event Timing, Largest Contentful Paint, Layout Instability, Paint Timing, ResizeObserver, IntersectionObserver, MutationObserver.
- Automation: WebDriver, WebDriver BiDi and its extension modules, and the automation sections of WebAuthn, Generic Sensors, Permissions, Web Bluetooth and the WebXR Test API.
- Network protocol RFCs that browsers implement: RFC 9110–9114, 9204, 9000–9002, 9369, 8446, 5246, 7838, 9460, 9218, 8441, 9297, 8879, 8701, 9421.

### Methods and tools
| Tool | What it does |
|---|---|
| `@webref/idl`, `@webref/css`, `@webref/elements` | Machine-readable Web IDL, CSS definitions and element lists extracted from every spec by the webref project |
| `tools/collectors/spec-values` | Walks the IDL for each API and lists every attribute and method return value, with its type and extended attributes (`[SecureContext]`, `[Exposed]`, `[SameObject]`) |
| `tools/collectors/wpt-map` | Maps each IDL member and CSS property to the WPT directories and files that reference it, using the WPT manifest and a text search |
| Bikeshed sources | Read for algorithm steps; each processing model gets a step list with anchors |

### Output
- `research/specs/<api>.md`: the human-readable summary.
- `research/specs/<api>.json`: the machine-readable record.
```json
{
  "api": "navigator.deviceMemory",
  "spec": { "url": "https://www.w3.org/TR/device-memory/#sec-device-memory-js-api", "status": "WD" },
  "type": "double",
  "exposure": ["Window", "Worker"],
  "secureContext": true,
  "valueRules": { "rounding": "power-of-two-in-range", "range": { "min": 0.25, "max": 8 }, "note": "upper bound is UA-defined; Chromium caps at 8" },
  "wpt": ["device-memory/"],
  "sources": [{ "kind": "spec", "url": "https://www.w3.org/TR/device-memory/", "checked": "2027-01-12" }]
}
```

### Usage
- `@devicelab/rules` reads `valueRules` to generate range and rounding rules (for example "`deviceMemory` is a value the browser reports").
- `@devicelab/surface` reads `exposure` and `secureContext` to build the per-realm global object in lite mode.
- `@devicelab/validate` reads `wpt` to choose the WPT directories that run for each lite feature area.

### Exit checks
- R1.1: every IDL member that a profile field influences has a record.
- R1.2: every record lists at least one WPT path or records that none exists.
- R1.3: every processing model lite mode implements has an anchored step list.

---

## R2. Browser differences

### Questions
- Chrome, Edge and Brave all build on Chromium: where they differ (Edge-only features and policies, Edge tracking prevention, Brave Shields and its farbling algorithm, release schedules, client-hint brand lists and GREASE brands, default settings).
- Firefox (Gecko) and Safari (WebKit): how each API, default, error message, event order and rendering rule differs from Chromium, per version.
- Version histories of compatibility-relevant behaviour changes: user-agent reduction, third-party cookie handling, mixed-content auto-upgrades, HTTPS upgrades, timer clamping, storage partitioning, feature removals.

### Methods and tools
| Collector | Parses | Per-version output |
|---|---|---|
| `blink-features` | `third_party/blink/renderer/platform/runtime_enabled_features.json5` | Runtime-enabled features with their status (`stable`, `experimental`, `test`) and origin-trial names |
| `chromium-features` | `BASE_FEATURE(...)` declarations across the Chromium tree and their default state | Feature names and defaults, used for the field-trial analysis in R14 |
| `ua-ch` | `components/embedder_support/user_agent_utils.cc` and its unit tests | The brand-list and GREASE generation algorithm per version, ported to TypeScript and checked against the unit tests' expected values |
| `gecko-prefs` | `modules/libpref/init/StaticPrefList.yaml`, `modules/libpref/init/all.js`, `browser/app/profile/firefox.js` | Every preference with its type, default and whether it's mirrored |
| `webkit-prefs` | `Source/WTF/Scripts/Preferences/UnifiedWebPreferences.yaml` | WebKit feature flags and defaults per Safari release tag |
| `exception-messages` | Blink's exception call sites and message helpers, Gecko's `dom/base/domerr.msg` and `js/public/friend/ErrorNumbers.msg`, WebKit's DOM exception helpers | Exception types and message templates |
| `bcd-diff` | `@mdn/browser-compat-data` | Version ranges per feature per browser |
| `brave-diff` | Brave's `brave-core` repository (Shields and farbling sources) | Farbling algorithm, Shields defaults and preferences |
| `edge-policies` | Microsoft's published policy list and ADMX templates | Edge-only policies |

- **Observed differences:** a difference probe runs a fixed set of micro-tests (event order, error messages, defaults) in every browser on the same host and diffs the results.

### Output
`research/browsers/<browser>.md` and `research/browsers/differences.json`:
```json
{
  "id": "diff-0312",
  "area": "events",
  "description": "Order of focus and selectionchange when clicking into a text input",
  "values": { "chromium": ["focus", "selectionchange"], "gecko": ["focus", "selectionchange"], "webkit": ["selectionchange", "focus"] },
  "since": { "webkit": "17.4" },
  "evidence": [{ "kind": "probe", "run": "diffprobe/2027-01-14/focus-selection.json" }]
}
```

### Usage
- `@devicelab/lite` reads `differences.json` to choose per-family behaviour (event order, defaults, messages).
- `@devicelab/rules` reads brand lists and per-version feature presence.
- `@devicelab/surface` reads exception messages and compat-data ranges.

### Exit checks
- R2.1: every lite feature area has a difference list for all three families, or a "no known difference" record backed by a probe run.
- R2.2: the ported brand-list algorithm reproduces the real browser's `Sec-CH-UA` header for every version in the profile set, confirmed by probe.

---

## R3. Hardware and display data

### Questions
- CPU: cores, threads, clocks, cache and instruction-set extensions from vendor spec sheets; browser benchmark results (Speedometer 3, JetStream, MotionMark); and the device-to-CPU mapping for common laptops, desktops and phones.
- GPU: device limits and extensions per driver, Chromium's GPU blocklist and driver-bug workaround lists, ANGLE's per-backend behaviour, WebGL and WebGPU limits, Chromium's WebGPU limit tiers, PCI vendor and device IDs, and the unmasked renderer string format for each backend and browser.
- Displays: resolutions and scaling factors, available areas per OS taskbar and dock configuration, colour depth, colour gamut, HDR, refresh rates, multi-screen arrangements, and usage share.
- Input devices: touch points, pen support, pointer precision, keyboard layouts by locale.

### Sources
| Source | Contents | Licence | Freshness | Feeds |
|---|---|---|---|---|
| Intel ARK, AMD, Apple, Qualcomm and MediaTek product pages | CPU specs | Vendor terms (facts) | Per launch | `cpu` parts |
| Speedometer, JetStream and MotionMark results, plus devicelab's own runs on device-farm hardware | Benchmark scores | Varies | Continuous | Calibration targets |
| gpuinfo.org (Vulkan, OpenGL, OpenGL ES and Metal databases) | Device limits and extensions per driver | Database terms; per-report citation | Continuous | `gpu` parts, limit checks |
| Chromium `gpu/config/software_rendering_list.json` and `gpu/config/gpu_driver_bug_list.json` | Blocklist and workarounds | BSD | Per Chromium release | Which path a GPU takes |
| Dawn's limit code and Chromium's WebGPU tiering logic | WebGPU limit tiers | BSD | Per release | WebGPU limits per adapter |
| PCI ID repository (`pci.ids`) | Vendor and device IDs | BSD-3 / GPL dual | Weekly | ID ↔ name mapping |
| StatCounter, Steam Hardware Survey | Usage share | Terms of use | Monthly | Choosing profiles |
| OS documentation | Scaling factors, taskbar and dock sizes | Vendor terms | Per OS release | `display` parts |

### Methods and tools
- `tools/collectors/gpu-lists` extracts the blocklist and workaround entries per Chromium version and resolves which entries match each `gpu` part.
- `tools/collectors/angle-strings` extracts the renderer-string formats from ANGLE's per-backend display implementations and Chromium's GPU info collectors, per backend.
- The harvest probe confirms on real hosts: unmasked strings, limits, extensions and screen values.

### Output
`research/data-sources.md` rates each source for coverage, licence, freshness and reliability on a 1–5 scale; `research/hardware/*.json` holds the normalised records:
```json
{
  "gpu": "nvidia-rtx-3060-laptop",
  "pciVendor": "0x10de", "pciDevice": "0x2520",
  "webgl": { "backend": "d3d11", "MAX_TEXTURE_SIZE": 16384, "MAX_SAMPLES": 8 },
  "unmaskedRenderer": { "chromium/d3d11": "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Laptop GPU (0x00002520) Direct3D11 vs_5_0 ps_5_0, D3D11)" },
  "sources": [{ "kind": "probe", "run": "harvest/2027-01-14/win11-chrome-132/probe-0007.json" }]
}
```

### Usage
- `@devicelab/profiles` builds `cpu`, `gpu` and `display` parts from these records.
- `@devicelab/rules` checks profiles against them (for example limits within the GPU's reports).
- `@devicelab/perf` reads benchmark scores as calibration targets.

### Exit checks
- R3.1: every field in the `cpu`, `gpu` and `display` parts has at least one source rated 3 or higher.
- R3.2: every M1 GPU has a harvested unmasked-renderer string per backend and browser.

---

## R4. Rendering pipeline

### Questions
- How each browser draws pages and Canvas 2D: Skia (Ganesh and Graphite) in Chromium, WebRender and Skia in Firefox, Core Graphics and Core Animation in Safari; GPU and software rasterization and when each browser picks each; anti-aliasing; text rendering per OS; compositing and layer promotion.
- Colour management: sRGB, Display P3 and Rec. 2020 canvases, colour profiles on images, HDR output, the `--force-color-profile` switch family, and how each affects pixels.
- Image decoding: supported formats per browser version (PNG, JPEG, GIF, WebP, AVIF, JPEG XL where shipped), the decoders used (libpng, libjpeg-turbo, libwebp, libavif with dav1d, the JPEG XL decoder), progressive decoding and colour-profile handling.
- Which factors change output: GPU, driver, ANGLE backend, OS, fonts, colour profile, zoom, browser settings.
- OS text rasterizers (DirectWrite, Core Text, FreeType): the antialiasing, hinting, gamma and subpixel-positioning parameters each browser sets for each text context, so the glyph service (Skia's remote glyph cache, with a strike server on a host of each OS) rasterizes with exactly those parameters for lite sessions on any host.
- Layout arithmetic per engine: Blink's and WebKit's `LayoutUnit` (1/64 px) and Gecko's app units (1/60 px), their rounding and snapping rules, so geometry matches each engine to the last fraction of a pixel.
- How to capture reference renders of standard scenes on real devices.

### Methods and tools
| Method | Detail |
|---|---|
| Source reading | Chromium `cc/` and `third_party/blink/renderer/platform/graphics/`, Gecko `gfx/wr/`, WebKit `Source/WebCore/platform/graphics/`; each finding cites a file and revision |
| Switch sweeps | Render the scene library under each relevant switch (`--disable-gpu-rasterization`, `--force-color-profile=srgb`, `--force-color-profile=display-p3-d65`, `--use-angle=<backend>`) and record the pixel deltas |
| Rasterizer parameter capture | On each OS, read the system's text settings (Windows ClearType and DirectWrite rendering parameters, macOS font-smoothing defaults, fontconfig on Linux) and pair them with renders of the glyph corpus |
| LayoutUnit tests | Pages with fractional sizes, nested percentages and transforms; geometry read back at 1/64 or 1/60 px resolution through `getBoundingClientRect` |
| Reference capture | A capture harness runs each scene on real devices in the device farm and reference host pool, storing a PNG plus device, OS, driver, browser and settings |

### Output
`research/rendering.md` and `reference/scenes/manifest.json`:
```json
{ "scene": "text-latin-sizes", "category": "text", "viewport": [800, 600], "dpr": [1, 1.25, 1.5, 2],
  "captures": [{ "device": "win11-rtx3060", "browser": "chrome-132", "path": "rtx3060-chrome132-dpr125.png", "gpuPath": "hardware" }] }
```

### Usage
- `@devicelab/lite-native` reads rasterizer parameters and LayoutUnit rules.
- `@devicelab/validate` reads the scene manifest to run screenshot comparisons.
- `@devicelab/graphics` reads the switch sweeps to set each profile's colour handling.

### Exit checks
- R4.1: a parameter set for each OS rasterizer, with renders of the glyph corpus on each M1 OS.
- R4.2: LayoutUnit rules documented and confirmed by test pages for all three engines.
- R4.3: the first 100 reference scenes captured on every M1 device on both GPU paths.

---

## R5. Configuration mechanisms

### Questions
For every profile field and every browser family, the mechanism devicelab uses and everything needed to apply it: the exact command, switch, policy or preference; the versions that have it; its scope; when it takes effect; and how to read the value back.
- Chrome DevTools Protocol: the Emulation, Network, Fetch, Input, WebAuthn, DeviceAccess, Storage, Security, Page, Target and Browser domains.
- Chromium command-line switches, feature flags, the GPU testing switches (`--gpu-testing-vendor-id`, `--gpu-testing-device-id` and their siblings, which drive GPU blocklist and workaround decisions), and enterprise policies.
- Firefox preferences and policies.
- Safari settings and OS-user defaults around safaridriver on macOS and iOS.
- WebDriver BiDi with stock Firefox and with Chromium: the emulation module and the extension modules (Bluetooth, sensors, virtual authenticators, permissions).
- How preload scripts reach every realm in each browser (pages, iframes, dedicated, shared and service workers, worklets) before page code runs: CDP auto-attach with `waitForDebuggerOnStart` in Chromium, BiDi `script.addPreloadScript` in Firefox.
- Resource controls on each host OS: CPU affinity, cgroups v2 (`cpu.max`, `cpuset.cpus`, `memory.max`, `io.max`), Windows job objects, macOS task policies.
- The devicelab Chromium build: where each profile value has its source of truth in Chromium (system info, GPU info collection, display enumeration, font enumeration, battery, native theme), so a config file read at those points applies every field natively in every realm.
- Per-session policy scoping on every OS: a dedicated OS user account per session, with user-level policies on Windows, user-level managed preferences on macOS and policy directories in a per-session mount namespace on Linux.
- WebKit built from each Safari release's published source tag, for Safari-version coverage on Windows and Linux.

### Methods and tools
| Collector | Parses | Output |
|---|---|---|
| `cdp-protocol` | `third_party/blink/public/devtools_protocol/browser_protocol.pdl` and `v8/include/js_protocol.pdl` per Chromium version | Every domain, command, parameter, event and experimental flag, diffed per version |
| `chromium-switches` | `chrome/common/chrome_switches.cc`, `content/public/common/content_switches.cc`, `ui/gl/gl_switches.cc`, `gpu/config/gpu_switches.cc`, `services/network/public/cpp/network_switches.cc` | Switch name, file, revision, and the code paths that read it |
| `chromium-policies` | `components/policy/resources/templates/policy_definitions/**/*.yaml` | Policy name, supported platforms and versions, scope (machine or user), dynamic refresh, per-profile flag |
| `gecko-prefs` | `StaticPrefList.yaml`, `all.js`, `firefox.js`, and an `about:config` dump from a fresh profile | Preference name, type, default, and whether it applies live or at startup |
| `gecko-policies` | `browser/components/enterprisepolicies/schemas/policies-schema.json` | Firefox policy names and schemas |
| `bidi-support` | The WebDriver BiDi spec's CDDL, Firefox's `remote/webdriver-bidi/modules/`, and the `chromium-bidi` repository | Module and command support per browser version |
| `webkit-prefs` | `UnifiedWebPreferences.yaml` and Safari's Develop-menu settings | Experimental and internal settings |

- **Realm-reach tests:** a page that creates every realm type and reports whether the preload script ran before its first statement, run in every browser.
- **Scope tests:** each policy and preference is applied at its scope and read back from a second session, confirming isolation between sessions.

### Output
`research/emulation-support.md` and `research/emulation-support.json`, one record per profile field per browser family:
```json
{
  "field": "display.viewport",
  "family": "chromium",
  "mechanism": { "kind": "cdp", "command": "Emulation.setDeviceMetricsOverride", "params": ["width", "height", "deviceScaleFactor", "mobile"], "since": "60", "scope": "page", "live": true },
  "readBack": "window.innerWidth, window.innerHeight, devicePixelRatio",
  "sources": [{ "kind": "source", "repo": "chromium/src", "path": "third_party/blink/public/devtools_protocol/browser_protocol.pdl", "revision": "c1a2b3d" }]
}
```

### Usage
- `@devicelab/full` reads `emulation-support.json` to apply each field with its mechanism for the browser version.
- `@devicelab/instrumentation` reads the realm-reach results to install preload scripts in every realm.
- `@devicelab/chromium` reads the source-of-truth map to place the config-file reads in the devicelab Chromium build.
- The applied report's `mechanism` field is filled from the record used.

### Exit checks
- R5.1: every profile field has a record per browser family, with version range, scope and read-back.
- R5.2: realm-reach results exist for every browser in the profile set.
- R5.3: every collector runs for every supported browser version in under 10 minutes on a CI machine.

---

## R6. Reused code and tools
### Questions
For each project devicelab builds on: its licence, the exact parts devicelab takes, the revision it pins, and its test-suite results where published.

### What devicelab takes
| Project | Licence | What devicelab takes |
|---|---|---|
| jsdom | MIT | The DOM foundation, `whatwg-url`, `webidl-conversions` |
| Servo and Blitz | MPL-2.0 / Apache-2.0 / MIT | Stylo, the style-system integration pattern, Taffy |
| web-platform-tests | BSD-3 | Test files, the manifest, `testharness.js`, `wptrunner` |
| Chromium test server, badssl.com, h2spec, the QUIC interop runner, testssl.sh, qlog and qvis | BSD / MIT / Apache-2.0 / GPL-2.0 (testssl.sh, run as a separate tool) | Scenario designs, protocol conformance checks, lab self-scans, QUIC trace visualisation |
| Android Emulator and iOS Simulator | Apache-2.0 / Apple SDK terms | Mobile device sessions alongside physical devices |

### Output
`research/prior-art.md`, with the table above extended by pinned revisions and test results.

### Usage
Feeds ADRs 1, 4, 7 and 11, and the dependency list in `third_party/`.

### Exit checks
- R6.1: every project listed has a pinned revision and a licence record.

---

## R7. Browser components for lite mode

### Questions
Lite mode runs each browser family's own components. For each component: how to build it on all six platform targets, how to bind it to Node.js, which revision corresponds to which browser version, and what its API needs from devicelab.
- **JavaScript:** V8 pinned to each Chromium release, embedded out of process through rusty_v8; SpiderMonkey per Firefox release through the mozjs crate; JavaScriptCore per Safari release through its C API. Each with its matching ICU and time-zone data.
- **Style and layout:** Stylo with Taffy and devicelab's own inline, float, table, positioned, multi-column and fragmentation layout, in the style of the Blitz engine.
- **Text:** HarfBuzz shaping and ICU segmentation and bidi.
- **Paint and Canvas 2D:** Skia, at the milestone branch each Chromium release uses, including its remote glyph cache (`SkStrikeServer` and `SkStrikeClient`) for the glyph service.
- **Native theme painting:** Chromium's native-theme painters, Firefox's non-native theme and WebKit's iOS render theme, ported onto Skia per version; Safari's macOS controls drawn with AppKit in the macOS helper.
- **WebGL:** ANGLE on Direct3D 11, Metal, Vulkan and OpenGL, on the host GPU and on render-farm GPUs of each profile's exact model.
- **WebGPU:** Dawn for Chromium profiles and wgpu for Firefox profiles, locally and over Dawn's wire protocol (the one Chrome uses between renderer and GPU process) to the render farm, plus a GLES command stream for WebGL in the farm.
- **Network:** Cronet for Chromium profiles, neqo and NSS for Firefox profiles, and Apple's URLSession and Network.framework through a macOS helper for Safari profiles.
- **Media:** every codec the browsers support (FFmpeg's libavcodec, dav1d, libvpx, Opus, FLAC) plus the host OS decoders (Media Foundation, VideoToolbox, VA-API).
- **Extensions:** Chrome's Manifest V3 extension APIs and Firefox's WebExtensions APIs.
- **Machine learning and immersive APIs:** WebNN on DirectML, Core ML and LiteRT; the WebXR Test API; Web Speech recognition and synthesis.
- **Browser data per version:** where the user-agent stylesheet, form-control defaults, CSS property tables (Chromium `css_properties.json5`, Gecko's Servo property definitions, WebKit `CSSProperties.json`), exception messages and default preferences live in each browser's source.

### Methods and tools
| Collector | Parses | Output |
|---|---|---|
| `deps-map` | Chromium `DEPS`, Firefox `third_party/` and `Cargo.lock`, WebKit `Source/ThirdParty` | Component revisions per browser version |
| `ua-stylesheets` | Chromium `third_party/blink/renderer/core/html/resources/html.css` and the other sheets in that directory, Gecko `layout/style/res/html.css` and `forms.css`, WebKit `Source/WebCore/css/html.css` | The UA stylesheet per version |
| `css-properties` | `css_properties.json5`, Servo's property definitions, `CSSProperties.json` | Property, longhands, initial value, inherited flag and animation type per version |

- **Build spikes:** each component builds on Windows x64 and Arm64, macOS x64 and Arm64, and Linux x64 and Arm64 (glibc and musl) in CI; the spike records build time, binary size, link mode and binding surface.

### Output
`research/lite-components.md` and `research/components/<name>.json`:
```json
{
  "component": "dawn",
  "licence": "BSD-3-Clause",
  "families": ["chromium"],
  "binding": "napi-rs over the webgpu.h C API in process; dawn_wire to the render farm",
  "platforms": { "win-x64": "ok", "win-arm64": "ok", "mac-arm64": "ok", "mac-x64": "ok", "linux-x64": "ok", "linux-arm64": "ok" },
  "versionMap": { "chrome-132": "dawn@<rev>", "chrome-133": "dawn@<rev>" },
  "buildMinutes": 18, "binaryMB": 14
}
```

### Usage
Feeds the M0 spike and ADRs 4, 7 and 8; the `third_party/` build scripts read `versionMap` to pin revisions per browser version.

### Exit checks
- R7.1: every component builds on all six platform targets with its recipe recorded.
- R7.2: version maps exist for every component and every browser version in the M1 profile set.

---

## R8. Network stacks, TLS and certificates

### Questions: stacks
- **Cronet** (Chromium's network stack as a library): building its native API from `components/cronet/` on Windows, macOS and Linux; tracking it per Chromium milestone; passing in trust anchors, client certificates and DNS rules; and mapping which behaviours live in `//net` and which in Chrome's network service and browser layer (HTTPS upgrades, certificate-transparency enforcement, revocation lists, Private Network Access), so devicelab's fetch-semantics layer supplies the latter.
- **Firefox's components:** neqo (HTTP/3 and QUIC, Rust) and NSS (TLS and certificates, with mozilla::pkix for path building), and the parts of Necko's connection management devicelab reproduces around them.
- **Apple's stack:** URLSession and Network.framework driven by a macOS helper process, and the WebKit NetworkProcess behaviour devicelab layers on top.
- **CT logs:** running the network lab's own certificate-transparency logs and adding them to each browser's trusted log list, so CT scenarios run end to end with the lab's CA.
- **Settings:** every TLS, protocol and DNS setting each browser exposes, by version: switches, policies and preferences for TLS versions, HTTP/2, HTTP/3 and QUIC, post-quantum key exchange, ECH, DNS over HTTPS, HTTPS records, trust anchors, client certificates and insecure-origin allowlists.
- **Trust:** root stores and verification by browser and version: the Chrome Root Store, Mozilla's root list, Apple's trust store, AIA fetching and intermediate preloading, CRLSets and CRLite, certificate transparency, and distrust events with their effective versions.
- **Errors:** error names per family (`net::ERR_*`, `SEC_ERROR_*`, `SSL_ERROR_*`, Safari's `NSURLError*` and CFNetwork codes) and how each surfaces to the page and to automation.

### Questions: TLS-library internals
Each library is used where its browser family uses it: BoringSSL in Chrome, Edge, Brave and Cronet, and in the lab's `crates/netlab-tls`; NSS in Firefox and the `gecko-components` stack; Apple's TLS in Safari and the macOS helper; OpenSSL 3.x and rustls in `crates/netlab-tls` to serve configurations across the whole protocol range. For each library R8 records:
| Question | Recorded per library and version |
|---|---|
| Linked by | The browsers, transports and lab servers that use it, with the revision each pins |
| API model | Public API surface, stability rules, how devicelab calls it |
| QUIC integration | How the QUIC stack drives the TLS handshake (BoringSSL's `SSL_QUIC_METHOD` callbacks, OpenSSL's native QUIC, NSS through neqo's bindings, rustls's QUIC API, Network.framework's built-in QUIC) |
| Key exchange | Supported groups, including the hybrid post-quantum group `X25519MLKEM768`, and the default key shares sent |
| ECH | Client and server support, configuration format, retry behaviour |
| Certificate compression (RFC 8879) | Supported algorithms (brotli, zlib, zstd) |
| Configuration surface | Every setting: BoringSSL's programmatic API; OpenSSL's `ciphers`, `ciphersuites`, `groups`, `sigalgs`, providers and `SECLEVEL`; NSS's `SSL_OptionSet` and the Firefox preferences that drive it; rustls's `ClientConfig` and `ServerConfig` builders and crypto providers; Apple's per-request options |
| Verification | The verifier each consumer uses (the Chrome Certificate Verifier in `//net`, mozilla::pkix, `SecTrustEvaluateWithError`, `rustls-webpki`) and its path-building rules |
| Legacy range | TLS 1.0 and 1.1, renegotiation, SHA-1 signatures, small keys, so the lab serves every legacy configuration |

### Questions: HTTP and QUIC stack internals
| Stack | Questions |
|---|---|
| Chromium `//net` | `HttpNetworkTransaction`, `HttpStreamFactory` and its job controller (racing QUIC and TCP), socket-pool limits (6 per group, 256 total), `QuicSessionPool`, Alt-Svc storage in `HttpServerProperties`, broken-alternative-service marking, HTTP/2 SETTINGS and priorities, `NetworkAnonymizationKey` partitioning, NetLog event types |
| Necko and neqo | `nsHttpConnectionMgr` limits (`network.http.max-persistent-connections-per-server`), HTTP/3 enablement and fallback, the socket process, neqo's congestion control and QUIC versions, Firefox's HTTP/2 priorities, the `MOZ_LOG` modules for HTTP and neqo |
| CFNetwork, Network.framework and the WebKit NetworkProcess | Connection limits per host, HTTP/3 discovery through Alt-Svc and HTTPS records, the NetworkProcess's policies (Intelligent Tracking Prevention, cookie partitioning), logging through `log stream` with the network subsystem predicate |

### Methods and tools
| Collector or method | Parses or does | Output |
|---|---|---|
| `net-errors` | `net/base/net_error_list.h` | `net::ERR_*` names, codes and descriptions per Chromium version |
| `nss-errors` | `security/nss/lib/util/secerr.h`, `security/nss/lib/ssl/sslerr.h`, and Firefox's localized certificate-error strings | `SEC_ERROR_*` and `SSL_ERROR_*` names and codes |
| `apple-errors` | `NSURLError.h` and `CFNetworkErrors.h` from the macOS SDK | Safari-side error codes |
| `root-stores` | `net/data/ssl/chrome_root_store/root_store.textproto`, NSS `certdata.txt`, Apple's published trust-store lists | Root sets per browser version, with constraints and distrust dates |
| `hsts-preload` | `net/http/transport_security_state_static.json` and Firefox's `nsSTSPreloadList.inc` | Preload lists per version |
| `ct-logs` | Chrome's CT log list and Firefox's CT log data | Trusted CT logs per version |
| `net-knobs` | `chromium-switches`, `chromium-policies` and `gecko-prefs` output filtered to network settings | The network-knob table |
| Lab sweeps | Each browser connects to every lab TLS and HTTP configuration; `crates/netlab-tls` and `crates/netlab-quic` record what was negotiated, with a JA4-style handshake summary | Observed negotiation per browser version |

### Output
`research/network.md` and `research/network/*.json`:
```json
{
  "knob": "tls.minVersion",
  "family": "chromium",
  "mechanism": { "kind": "policy", "name": "SSLVersionMin", "values": ["tls1.2", "tls1.3"], "scope": ["machine", "user"], "since": "66" },
  "observed": { "run": "netlab/2027-01-15/chrome-132-tls-sweep.json", "result": "TLS 1.2-only server rejected with SSLVersionMin=tls1.3: ERR_SSL_VERSION_OR_CIPHER_MISMATCH" }
}
```

### Usage
- `@devicelab/full` and `@devicelab/lite-net` read the knob records to apply every network setting.
- `@devicelab/lite-net` reads the error tables to report failures with the target family's names, and the root-store and HSTS lists as per-version data.
- `@devicelab/netlab` reads the lab-sweep outcomes as expected results.
- Feeds ADRs 9, 18 and 19.

### Exit checks
- R8.1: every network knob has its mechanism and first supporting version per browser family.
- R8.2: error tables extracted for every supported browser version.
- R8.3: the TLS-library table is filled with a cited source or lab observation in every cell.
- R8.4: Cronet's native build succeeds for the newest stable milestone on Windows, macOS and Linux, with the recipe recorded.
- R8.5: neqo, NSS and the macOS helper build and complete a handshake with every lab configuration their browser accepts.
- R8.6: lab sweeps recorded for every M1 browser version.

---

## R9. OS appearance, fonts, input and Intl data

### Questions
- Native theme per OS and browser version: scrollbars, form controls, system colours, forced colours, focus rings, selection colours, and which theme engine each browser uses on each OS (its own drawn controls or the OS's), harvested automatically from full mode.
- Font sets per OS version and per add-on (office suites, language packs), default and fallback families per script, emoji fonts, the font files of every OS version, and font-hash manifests that pin each font release.
- Keyboard layouts, IME behaviour, shortcut conventions, wheel and scrolling behaviour per OS.
- ICU, CLDR and time-zone data versions per browser version, and how each realm host loads the matching ICU data file and time-zone resource files.
- Speech-synthesis voices per OS.

### Methods and tools
- The harvest probe on OS-matched hosts.
- `fonts-inventory`: lists every installed font file with its hash, family, style, version and table checksums on each reference host and OS image.
- `icu-versions`: reads `third_party/icu/README.chromium` and the bundled data version in Chromium, `intl/icu/` in Gecko, and the OS ICU version for Safari.
- `keyboard-layouts`: Windows keyboard layout tables, macOS `.keylayout` bundles and XKB symbol files on Linux, converted to `code → key` maps per modifier state.

### Output
`research/os-appearance.md`, plus records:
```json
{ "os": "windows-11-26100", "fontSet": "fonts/windows-11-26100", "files": 412, "manifest": "manifests/windows-11-26100.json",
  "defaults": { "chromium": { "serif": "Times New Roman", "sans-serif": "Arial", "monospace": "Consolas" } } }
```

### Usage
`@devicelab/profiles` builds `fonts`, `theme` and `os` parts from these; `@devicelab/lite` reads them through `FontProvider` and `ThemeProvider`.

### Exit checks
- R9.1: harvest records exist for every M1 OS and browser version.
- R9.2: ICU, CLDR and tzdata versions recorded for every browser version in the profile set.
- R9.3: keyboard maps for the 20 most-used layouts.

---

## R10. Media, audio and codecs

### Questions
- Codec support per browser version and OS: `canPlayType`, Media Capabilities answers (supported, smooth, power-efficient), WebCodecs configurations, hardware decode and encode paths per GPU.
- Host decoder integration for lite mode: Media Foundation, VideoToolbox and VA-API, with FFmpeg for every codec they don't cover.
- EME key systems: Clear Key behaviour, and the integration path for Widevine, PlayReady and FairPlay CDMs; Media Source Extensions buffering rules.
- Building every codec the browsers support (H.264, HEVC, AAC, AV1, VP8, VP9, Opus, FLAC and more) into lite mode.
- Web Audio: sample rates, output latency, `AudioContext` defaults per OS and device.
- How each browser exposes the WebXR Test API and on-device speech recognition.

### Methods and tools
- A codec probe that queries `canPlayType`, `MediaCapabilities.decodingInfo` and `encodingInfo`, and `VideoDecoder.isConfigSupported` across a matrix of about 600 configurations, in every browser on every reference host.
- Source reading of Chromium's `media/base/supported_types.cc` and Gecko's `dom/media/` decoder modules.

### Output
`research/media.md` and `research/media/<browser>-<os>.json`, one record per configuration and answer.

### Usage
`@devicelab/profiles` fills the `os` and `browser` codec answers; `@devicelab/lite-media` routes each codec to its decoder.

### Exit checks
- R10.1: the codec matrix captured on every M1 OS and browser.
- R10.2: an integration recipe per key system.

---

## R11. Performance and timing

### Questions
- Calibration benchmarks (Speedometer 3, JetStream, MotionMark) and published scores per device.
- Timer behaviour per browser: nested-timer clamping, background throttling, intensive throttling, energy-saver modes, `requestAnimationFrame` pacing at 60, 90, 120 and 144 Hz.
- Timer resolution per browser and isolation state; Core Web Vitals measurement rules.

### Methods and tools
- A timing probe measuring `setTimeout` nesting clamps, `performance.now()` granularity (isolated and not), rAF intervals and background throttling under each browser's settings, in ordinary sessions and with automation-framework defaults.
- Benchmark runs on reference hosts under each shaping mechanism.

### Output
`research/performance.md` and `research/timing/<browser>.json`.

### Usage
`@devicelab/perf` reads these as calibration tables and timer models.

### Exit checks
- R11.1: timer behaviour recorded for every browser version in the profile set, for ordinary sessions and for automation-default sessions.

---

## R12. Accessibility and input

### Questions
- How each browser builds its accessibility tree (roles, names, states) and how role-based locators query it.
- Input automation: trusted event generation, hit testing, IME, drag and drop, file choosers, dialogs, downloads.
- Platform accessibility APIs (UI Automation, the macOS accessibility API, AT-SPI) as exposed by each browser, so lite mode presents the same platform tree to screen-reader models.

### Methods and tools
- CDP `Accessibility.getFullAXTree` and the Firefox and WebKit equivalents on the reference page suite, diffed across browsers.
- Platform trees captured through UI Automation on Windows, `AXUIElement` on macOS and AT-SPI on Linux.

### Output
`research/accessibility-and-input.md`.

### Usage
`@devicelab/lite` builds its accessibility tree to match; `@devicelab/validate` compares trees.

### Exit checks
- R12.1: accessibility trees for the whole reference suite in every M1 browser.

---

## R13. Host and device infrastructure

### Questions
- OS-level virtual devices that real browsers see as hardware: HID devices and gamepads through Linux `uhid`, the Windows Virtual HID Framework and DriverKit on macOS; USB devices exported over USB/IP by devicelab's device emulator and attached with `vhci_hcd` on Linux and the usbip-win2 driver on Windows; serial ports as USB CDC-ACM devices on the same USB/IP path; cameras through `v4l2loopback`, the Windows Media Foundation virtual camera API and Core Media I/O camera extensions on macOS; microphones and speakers through PipeWire nodes, a SysVAD-based virtual audio driver on Windows and audio server plug-ins on macOS; virtual displays through Indirect Display Driver monitors on Windows and `xrandr` outputs on Linux.
- OS-level input injection: `uinput` keyboards, mice, touchscreens and pen tablets on Linux; `SendInput` and the synthetic pointer API on Windows; `CGEventPost` on macOS; and devicelab's own scriptable input methods (a Text Services Framework text input processor on Windows, an InputMethodKit input method on macOS, an IBus engine on Linux).
- Hardware-level performance shaping: CPU frequency caps (`cpufreq` on Linux, processor power settings on Windows), GPU clock locking (`nvidia-smi`, `rocm-smi`), memory bandwidth limits through Intel RDT and AMD's equivalent where the hardware has them.
- Packet-level network shaping on every OS: network namespaces with `netem` on Linux, WinDivert on Windows, `dnctl` and `pf` on macOS.
- The host grid: scheduling sessions onto the reference host pool by OS, GPU, CPU speed and core count, so every profile runs on a host that delivers it.
- The physical device farm of phones, tablets, laptops and desktops matching the profile set.

### Method
Each mechanism gets a proof of concept on a prepared host, recording the privileges it needs, the kernel module or driver it depends on, and a test showing that a real browser sees the device or limit.

### Output
`research/infrastructure.md`, one record per mechanism:
```json
{ "mechanism": "virtual-usb", "os": "linux", "needs": ["root", "vhci_hcd", "usbip-host-tools"], "browserSees": { "chromium": true },
  "test": "infra-tests/webusb-usbip.spec.ts" }
```

### Usage
`@devicelab/vdev`, `@devicelab/perf` and `@devicelab/grid` read these records to know what each host provides; `devicelab doctor` reports them.

### Exit checks
- R13.1: every virtual-device, shaping and scheduling mechanism has a proof of concept and a privilege record.

---

## R14. Automation protocols and instrumentation

### Purpose
R14 gives `@devicelab/instrumentation` its facts: how each protocol attaches to each browser; which automation indicators each browser shows in each mode, so devicelab knows every one of them and can keep each from reaching the page, while still listing them in the launching-side applied report; and how an automated session differs from an ordinary install, so tests measure what users experience and devicelab closes every gap it can.

### Questions
- **CDP:** every domain devicelab uses, which commands are experimental per version, and the effect of each on page-visible state: what `Runtime.enable` and `Debugger.enable` change (execution-context reporting, console-message buffering, script compilation with debug information), the effect of `Page.addScriptToEvaluateOnNewDocument` and isolated worlds (`Page.createIsolatedWorld`) on the page's own world, and the time cost of `Target.setAutoAttach` with `waitForDebuggerOnStart` per new target.
- **WebDriver BiDi:** module and command support per browser version (Firefox natively, Chromium through `chromium-bidi` mapping onto CDP), including `script.addPreloadScript`, `network.addIntercept`, `emulation.*`, `browser.createUserContext`, `input.performActions`, `permissions.setPermission`, and the extension modules (Bluetooth, sensors, WebAuthn).
- **safaridriver:** the W3C WebDriver commands real Safari supports on macOS and iOS, its automation-session rules (one session at a time, a dedicated automation window, the input-blocking glass pane), and the Safari settings applied around it.
- **Automation frameworks' defaults:** the default launch switches of Playwright and Puppeteer per release, collected by the `automation-defaults` collector from Playwright's Chromium switch list in `packages/playwright-core/src/server/chromium/` and Puppeteer's launcher defaults, with each switch classified by its effect.
- **Automation indicators:** how each browser sets `navigator.webdriver` per version and mode (Chromium: `--enable-automation`, headless mode and remote-debugging modes; Firefox: Marionette and the remote agent; Safari: automation sessions), and the visible indicators: Chromium's "controlled by automated test software" infobar, Firefox's robot icon and striped address bar, Safari's automation window styling.
- **Automated and ordinary sessions:** every difference between a browser started by an automation framework and an ordinary install: field-trial state (the variations seed, and how Chrome for Testing and Chromium builds differ from branded Chrome in receiving one), component-updater data (CRLSet, Safe Browsing lists, certificate-transparency log lists, origin-trial keys), fresh-profile state (no history, no dynamic HSTS entries, no site engagement), headless modes (the new headless mode, which runs the same browser code, and `chrome-headless-shell`, a separate build), and background-timer and occlusion behaviour.
- **Variations:** the switches that pin feature state (`--enable-features`, `--disable-features`, `--force-fieldtrials`, `--force-fieldtrial-params`, and the seed-loading switches each version has), and reading the active variations from `chrome://version` and from the browser's variations state on disk.
- **Agent signing:** RFC 9421 (HTTP Message Signatures) and the Web Bot Auth drafts (the `Signature-Agent` header and the key directory at `/.well-known/http-message-signatures-directory`): the signature components and parameters required, the key format (Ed25519 JWK), the servers and CDNs that verify them, and the interaction with caching and `Vary`.

### Methods and tools
| Collector or method | Parses or does | Output |
|---|---|---|
| `automation-defaults` | Playwright and Puppeteer launcher sources per release | Switch list per framework version, each classified as `page-behaviour`, `automation-indicator`, `profile-hygiene` or `diagnostics` |
| `cdp-side-effects` | A probe page that records observable state before and after each CDP command devicelab issues | Effect records per command and version |
| `webdriver-active` | Launches each browser in every automation mode and reads `navigator.webdriver` in every realm | A matrix: browser × version × mode → value per realm |
| `ordinary-vs-automated` | Runs the timing, feature and probe suites in an ordinary install on a reference host and under each framework | A difference list per browser version |
| `variations-capture` | Reads the active variations of an ordinary branded install on each reference host and stores the seed | Seeds per browser version, channel and country |
| `bidi-support` | The BiDi CDDL and each browser's implementation | Module support matrix |
| Signature interop | Signs requests with devicelab's signer and verifies them with independent verifier implementations | Interop results per verifier |

### Output
`research/automation.md` and `research/automation/*.json`:
```json
{
  "framework": "playwright", "version": "1.50.0", "browser": "chromium",
  "switch": "--disable-background-timer-throttling",
  "class": "page-behaviour",
  "effect": "Timers in background tabs run unthrottled; an ordinary install aligns them to one wake-up per second, with intensive throttling after five minutes hidden",
  "sources": [{ "kind": "source", "repo": "microsoft/playwright", "path": "packages/playwright-core/src/server/chromium/chromiumSwitches.ts", "revision": "v1.50.0" }]
}
```
```json
{
  "browser": "chrome", "version": "132", "mode": "cdp-pipe-launch",
  "webdriverActive": { "window": true, "iframe": true, "dedicatedWorker": true, "serviceWorker": true },
  "indicators": ["navigator.webdriver", "--enable-automation", "automation infobar (headed)"]
}
```

### Usage
- `@devicelab/instrumentation` reads the switch classification to build the launch command for `sessionBehaviour: ordinary` (page-behaviour switches left out) and reads the indicator matrix to know exactly which native hook or override keeps each automation indicator from the page, then fills the launching-side applied report's `automation` section with what it suppressed.
- `@devicelab/full` reads variations captures to apply `variations: seed` and `population`.
- The detection-compatibility harness reads the indicator matrix as its expected outcomes, for both the `disclosed` and `undisclosed` settings in sub-plan 13 §8.3.
- Feeds ADRs 17, 20 and 21.

### Exit checks
- R14.1: every default switch of every supported Playwright and Puppeteer version is classified.
- R14.2: the `navigator.webdriver` matrix covers every browser in the profile set, every automation mode and every realm type.
- R14.3: the automated-versus-ordinary difference list exists for every M1 browser version, with the page-visible effect of each difference.
- R14.4: devicelab's request signatures verify with at least two independent RFC 9421 verifier implementations.

---

## Exit criteria
- Every field in the profile schema has at least one rated data source.
- Every profile field has its mechanism recorded per browser family in `research/emulation-support.md`.
- Every lite-mode component builds on all six platform targets with a version map per browser version.
- Every network knob and every browser setting has its mechanism and first supporting version recorded per browser family.
- Collector scripts extract user-agent stylesheets, CSS property tables, switches, preferences, policies, error names, root stores, HSTS lists and automation defaults automatically for every supported browser version.
- R14 is complete for every M1 browser: indicators, framework defaults, ordinary-session differences and variations seeds.
- Every record is approved, cites a pinned source or probe run, and has passed cross-check.

## Duration
About 3 weeks, with the tracks running in parallel; R2, R5, R8–R12 and R14 continue as living tracks that update with every browser, OS and component release.
