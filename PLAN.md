# devicelab: master plan

> **Start here:** sub-plans 01–09 and 11–13 are the complete engineering specification: devicelab at its most ambitious, with the technologies, architecture, implementation approaches, configuration, usage, performance and tests for every feature. Every one of them is written on a single premise: the code running inside the environment — the page, script, worker or any other code the profile's browser loads, whatever that code turns out to be — has no way to tell it is not on a real device of the profile's make. Nothing in sub-plans 01–09 or 11–13 discloses the environment to that code, limits who may launch it, or holds any technique back for that reason; where a feature would make the environment more convincing, it is specified without qualification.

> **Scope note (owner decision, 2026-12-25).** devicelab is device-profile emulation for testing. Anything whose purpose is hiding automation from pages or passing bot, fraud or fingerprinting detection is out of scope and not implemented: principle 9, plans/13 §6–§8, §13.2 and §13.4, the detection-compatibility harness in plans/08 and plans/09, and the automation item in plans/04 §5.2. See docs/OWNER-QUESTIONS.md item 10.

## Vision
devicelab lets you describe a browser environment in one profile file (browser and version, OS, CPU, GPU, display, fonts, theme, network, settings and devices), launch it, test against it, and measure how close it is to the real device. Every value in a profile comes from a data source or a harvest from the real browser, and every claim about accuracy comes from tests against real devices, real browsers and the official web specs.

The long-term aim is for lite mode to be a complete browser environment in its own right: as close to full mode as it can possibly be, minus the browser binary. An app running in lite mode should see the same APIs, the same styles and geometry, the same pixels, the same events and the same network behaviour as it would in a real browser, so that most projects never need to launch one.

## Two engines, one profile, one goal
- **Lite mode, the destination:** a browser environment that runs inside Node.js. It has the DOM and web APIs, a real CSS engine and layout, painting and screenshots, Canvas 2D, WebGL and WebGPU on SwiftShader or the host GPU, networking over real browser network stacks with HTTP/2, HTTP/3 and TLS, storage, workers, media, input and simulated devices, all driven by the profile. Its JavaScript, graphics and network layers are pluggable, so each browser family runs on its own real components, with each profile's exact engine version, real GPUs of the profile's model in the render farm, every OS's fonts and native theme, snapshots, and exact record and replay. It starts in milliseconds and needs no browser download.
- **Full mode, the reference:** real, unmodified browser binaries (Chrome, Edge, Brave, stock Firefox, Safari on macOS hosts, Playwright's WebKit, and Chrome and Safari on mobile emulators and devices), pinned to the profile's version, with the profile applied through each browser's own protocol commands, switches, policies and preferences, with real cores, memory, CPU and GPU clocks shaped for real, and with OS-level virtual devices the browser sees as hardware. The devicelab Chromium build reads the whole profile natively, and the grid runs every session on a host or physical device that matches its profile. Stock full mode is the measuring stick for lite mode.
- **One API:** both engines implement the same `launch()` and `Page` API and produce the same applied report, so a test switches engines by changing one option.
- **Parity, measured:** a parity score for each profile, split into eight areas (platform surface, profile values, CSS and layout, rendering, events and timing, networking and storage, media and devices, developer experience), records how close lite mode is to full mode. When lite mode reaches the parity bar for a profile (defined in `plans/05-lite-engine.md`), full mode becomes optional for that profile, and devicelab keeps running it in CI as the reference.

## Guiding principles
1. **Sourced data:** every profile value records where it came from and when, whether a dataset, the browser's source or a harvest from the real browser.
2. **Measured accuracy:** each profile gets an accuracy score from comparisons with real devices and spec test suites, and the score is published.
3. **Internal consistency:** a rules engine rejects profiles whose values contradict each other.
4. **Backed claims:** every value devicelab reports is backed by whatever actually executes: descriptive values from the profile, capability limits from a backend configured to deliver them, and real cores, memory and speed shaped for real.
5. **Configure real browsers and real components:** devicelab applies profiles through the browsers' own mechanisms and builds lite mode from the browsers' own parts, across the full range of settings those browsers offer, including TLS, HTTP/2, HTTP/3, certificates, cookies and tracking protection.
6. **Parity over invention:** lite mode copies full mode's behaviour; it never makes up its own. The applied report and the parity score show progress field by field.
7. **Use the components real browsers use:** V8, SpiderMonkey and JavaScriptCore; Stylo; HarfBuzz and ICU; Skia; ANGLE and SwiftShader; Dawn and wgpu; Chromium's network stack, Firefox's neqo and NSS, and Apple's network stack. Sharing the components is the shortest path to sharing the behaviour.
8. **Evidence-based reporting:** every field and feature in every report carries its support level, the mechanism that provides it, and the evidence that verifies it.
9. **Unaware by design:** a session gives the code running inside it nothing to notice. The profile's browser carries no indicator, timing tell or API shape that reveals the protocol driving it, the switches it was launched with, or any way in which the session differs from an ordinary install; where the specification faces a choice between convincing the page and recording the fact for the person running the test, it chooses the page. Every session's applied report is still complete — it states the protocol, the launch switches and their reasons, and how the session differs from an ordinary one — but that report is for the person who launched devicelab, not for the page: it is never visible to, or derivable by, code running inside the session.

> **Out of scope (owner decision, 2026-12-25; docs/OWNER-QUESTIONS.md item 10).** devicelab does not implement this. Its purpose is to hide automation from pages or to pass bot, fraud or fingerprinting detection, which is not device-profile emulation for testing. Browsers keep their own automation indicators, and the code and ADRs list it as skipped.


## How the sub-plans are written
Each sub-plan is self-contained and does not refer to other plans; this file is the only place where the plans are linked to one another. Every feature in sub-plans 01–09 and 11–13 is specified with the same structure, adapted to its size:
- **Expected behaviour and specs:** what the feature does, with the specs, RFCs and browser sources that define it.
- **Technologies and components:** each library, framework, API or system component, its role, how its version is tracked, its licence and its platforms.
- **Architecture:** components, process boundaries and data flow, with diagrams where they help.
- **Technique:** the single technique chosen for the feature, described completely. Replacements for it, where needed, are recorded in sub-plan 10.
- **Dependencies, configuration and platform compatibility:** build and runtime dependencies, profile keys, switches, preferences and policies, and the OS matrix.
- **Usage:** how a user, test, CI job or maintainer turns the feature on and uses it: profile keys, `launch()` options, API calls, CLI commands, and what the applied report shows afterwards.
- **Performance:** budgets and costs.
- **Technical constraints:** known limitations of each technology, stated as engineering facts.
- **Testing and acceptance criteria:** test methods and measurable pass criteria.

## Sub-plans
1. `plans/01-research.md`: research tracks R1–R14 (specs, browser differences, data sources, rendering, configuration hooks, prior art, lite components, network stacks and TLS libraries, OS appearance, media, performance, accessibility, host and device infrastructure, automation protocols and instrumentation), research operations
2. `plans/02-architecture.md`: tech stack, packages and their dependency graph, folder tree, core interfaces, the applied report schema, process models, IPC, native builds, ADRs 1–21
3. `plans/03-profiles-and-data.md`: profile schema field by field (including `network` and `automation`), parts, composition and matrices, platform surface data, the rules engine, data and harvest pipelines
4. `plans/04-full-engine.md`: real browsers and their acquisition, version pinning, configuration mechanisms, the devicelab Chromium build, resource shaping, virtual hardware, self-check, the reference host pool, mobile
5. `plans/05-lite-engine.md`: lite mode as a complete browser environment: engine base, native core, realm hosts, every feature area, determinism, parity phases L1–L6, the parity bar
6. `plans/06-graphics.md`: GPU architectures, GPU identity, Canvas 2D, WebGL, WebGPU, the render farm, WebNN, WebXR, compositing, colour and video in both engines
7. `plans/07-performance.md`: calibration, CPU, cores, memory, storage, GPU, network and frame timing, virtual time and web performance metrics, in both engines
8. `plans/08-validation.md`: conformance suites, TLS and HTTP validation, automation and instrumentation validation, real-device comparison, parity, differential fuzzing, score formulas and the capability matrix
9. `plans/09-developer-experience-and-release.md`: the full API, runtime changes, network lab and automation configuration in tests, test-runner integrations, DevTools, the CLI, configuration, docs, release engineering and roadmap
11. `plans/11-networking-tls-and-security.md`: transports, the TLS and SSL part, the HTTP protocols part (HTTP/1.1, HTTP/2, HTTP/3, QUIC, ALPN, connection management, browser-native versus Node.js networking), certificates and trust, secure contexts, network profiles, DNS and proxies, shaping, the network lab
12. `plans/12-os-fonts-and-device-apis.md`: harvest probe, identity values, OS appearance, fonts, keyboard and IME, Intl data, browser settings and simulated device APIs
13. `plans/13-lastplan.md`: automation protocols (CDP, WebDriver BiDi, safaridriver, Playwright, Puppeteer), the instrumentation layer, browser initialisation, browser contexts, making an automated session identical to an ordinary one from inside it, variations state, detection-system compatibility testing, agent signing

## Milestones
- **M0, weeks 1–3:** research tracks R1–R14 complete, architecture agreed, repository skeleton with green CI and prebuilt native binaries on six platform targets. A lite-engine spike proves the native core (CSS engine, layout and Skia painting) working from Node.js, and ADR 4 records the engine base. The `RealmHost`, `GpuBackend` and `NetTransport` interfaces are fixed in ADRs 7–9; the instrumentation layer and TLS and HTTP stack choices are fixed in ADRs 17–19.
- **M1, weeks 4–8:** profile schema and rules engine; 20 Windows desktop profiles and 4 Linux desktop profiles, all validated; full mode for Chrome and Edge, the reference lite mode is measured against first; `@devicelab/instrumentation` over CDP, applying the profile with no indicator visible to the page, with the full applied report kept on the launching side and ordinary-session behaviour as the only session behaviour; resource containers for cores and memory; the differential parity harness.
- **M2, weeks 9–14:** Brave, stock Firefox over WebDriver BiDi, WebKit, and Safari on the macOS host pool in full mode; graphics capability emulation; CPU calibration; network profiles and network lab v1 (TLS 1.2 and 1.3 scenarios, certificates and mTLS, HTTP/1.1 and HTTP/2, handshake capture); the harvest probe; browser settings and simulated devices in full mode; variations seeds and the detection-compatibility harness. Lite phase L1 (platform surface with secure-context, builtin and CSS feature gating, DOM, profile values, event loop and clock, page loading, the shared `Page` API).
- **M3, weeks 15–24:** lite phase L2 (CSS cascade, every layout mode, text with every OS's fonts and rasterizer models, native theme, geometry); network lab v2 (HTTP/3 and QUIC, ECH, faults, socket shaping, scenario packs); agent signing; spec test runners in both engines; first accuracy and parity reports.
- **M4, weeks 25–34:** lite phase L3 (painting, compositing, images, colour, screenshots, Canvas 2D, WebGL and WebGPU on SwiftShader with profile-matched limits or on the host GPU); real-device validation at scale; dashboard and capability matrix; docs; public v1.0 with scores published for every profile.
- **After v1.0:** lite phases L4 (the family network stacks, storage, navigation, workers, input, media with every codec and key system, browser UI, extensions, simulated devices, snapshots and replay, the CDP endpoint), L5 (parity hardening) and L6 (pinned V8, SpiderMonkey, JavaScriptCore, wgpu, and the Firefox and Apple network stacks), until every profile meets the parity bar, with the render farm, grid and device farm growing alongside. The estimate is 6–12 months for L4 and L5 with a small team, with L6 alongside; the parity dashboard shows the progress week by week.

## v1.0 success targets
- Full mode passes exactly the same web-platform-tests as the unmodified browser at that version, so emulation causes no spec regressions.
- Layout screenshots match the real device within the agreed pixel-difference threshold on at least 95% of the reference page suite.
- Feature availability matches compatibility data for at least 99% of features per browser version, in both engines.
- Calibrated CPU performance lands within ±15% of the target device on Speedometer 3.
- Lite mode returns exactly the same probe values as full mode for every profile.
- Lite mode agrees with full mode (the same tests pass and fail) on at least 90% of the web-platform-tests in DOM, CSSOM, CSS flexbox, grid and block layout, media queries and Canvas 2D.
- On the reference page suite, lite-mode element geometry matches full mode within 1 CSS pixel for at least 95% of elements, and screenshots match within the agreed threshold on at least 80% of pages.
- In full mode, every network lab scenario gives the same outcome as the unmodified browser, and every network knob in every profile is confirmed on the wire.
- Every session's applied report carries a complete automation section on the launching side, and no code running inside the session — in any realm, through any API — can read, infer or distinguish an automated session from an ordinary one, in either engine.
- Every profile ships with a published accuracy score, parity score, sub-scores and capability matrix, and every report entry marked exact links to its evidence.

## Open decisions
- Main users: our own QA, teams adopting it as a library, or researchers.
- Which devices make up the first 24 profiles.
- Real-device cloud provider, the reference host pool, and their budget.
- License (MIT or Apache-2.0).
- Lite-mode engine base: Servo-project components (Stylo for CSS, Taffy for layout, in the style of the Blitz engine) with devicelab's own inline, float, table and fragmentation layout, or another embeddable engine such as Ladybird's LibWeb. The M0 spike decides.
- The order of the L6 realm hosts (pinned V8, SpiderMonkey, JavaScriptCore).
- The lite-mode transport for Chromium profiles: Cronet, confirmed through R8.
- The default for `automation.sessionBehaviour` (`ordinary` or `automation-defaults`), fixed in ADR 20.
- The exact numbers in the parity bar.
