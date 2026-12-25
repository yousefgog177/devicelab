# Sub-plan 8: Validation, the accuracy score and the parity score

## Goal
Validation turns "how close is it to the real thing" into published numbers for every profile, every engine and every release. Every support level in every report can be traced to the evidence behind it. Each report entry called exact, each published score and each parity claim rests on a stored, reproducible measurement.

## How each area is described
Each validation area below uses the same structure:
- **Expected behaviour:** what the area checks and what a correct result looks like.
- **Technologies and components:** the suites, tools and libraries, where they come from and how their versions are tracked.
- **Architecture:** how the pieces connect, with diagrams.
- **Technique:** the method devicelab uses, described completely.
- **Configuration and platforms.**
- **Usage:** how a developer, a CI job or a maintainer runs it and reads the result.
- **Performance:** time and compute budgets.
- **Technical facts:** properties of the technology that shape the design.
- **Acceptance criteria:** measurable numbers.

## Seven kinds of measurement
- **Conformance:** spec test suites. Emulated runs of a browser are compared with unmodified runs of the same browser, and lite mode is compared with full mode.
- **Accuracy against real devices:** the same reference suite runs in devicelab and on the matching real device. Every profile has its own physical device in devicelab's device farm, and the reference host pool supplies OS-matched desktops.
- **Consistency:** the rules engine's results for every profile.
- **Parity:** lite mode compared with full mode on the same profile: probe values, test results, computed styles, geometry, the accessibility tree, event logs, performance entries, network outcomes and screenshots.
- **Network and TLS correctness:** network lab scenarios, wire verification of every knob, protocol conformance of the lab's own servers, and handshake parity of the lite transports.
- **Automation and instrumentation correctness:**
  - protocol contract tests;
  - init-script ordering in every realm;
  - non-interference;
  - ordinary-session behaviour;
  - automation-indicator suppression.
- **Evidence for support levels:** every report entry marked exact links to the probe result, test run or parity run that confirmed it.

## Engines, profiles and terms used in this plan
- **Full mode** runs real, unmodified browsers (Chrome, Edge, Brave, Firefox, Safari, WebKit, and mobile Chrome and Safari) with the profile applied through each browser's own protocol commands, switches, policies and preferences.
- **Lite mode** is devicelab's browser environment inside Node.js. It is built from real browser components and is pluggable at three layers:
  - **realm host:** `node-v8`, `pinned-v8`, `spidermonkey` or `javascriptcore`;
  - **GPU backend:** `swiftshader`, `host`, `farm` or `wgpu`;
  - **network transport:** `cronet`, `gecko-components`, `apple` or `node`.
- **Probe:** a page that reads back more than 300 environment values:
  - navigator and screen values, media queries and client hints;
  - WebGL and WebGPU parameters, Intl and timer resolution;
  - secure-context state, fonts, codecs and permissions.

  It reads them in the page, a same-origin iframe, a cross-origin iframe and every worker type. Every full-mode session runs it as its self-check.
- **Parity areas:** platform surface, profile values, CSS and layout, rendering, events and timing, networking and storage, media and devices, developer experience.
- **Parity bar:** a profile meets the bar, and full mode becomes optional for it, when all of these hold:
  - 100% of probe values match;
  - at least 99% agreement with full mode on the included web-platform-tests;
  - geometry within 1 CSS pixel on at least 99.5% of elements in the reference suite;
  - screenshots within threshold on at least 98% of reference pages;
  - identical event-order logs on the interaction suite;
  - identical outcomes on every network lab scenario;
  - no open high-severity parity bug.
- **v1.0 success targets:**
  - **Full mode:** passes exactly the same web-platform-tests as the unmodified browser at that version.
  - **Real-device screenshots (full mode):** layout screenshots match the real device within threshold on at least 95% of the reference page suite.
  - **Feature availability:** matches compatibility data for at least 99% of features per browser version, in both engines.
  - **CPU performance:** calibrated within ±15% of the device on Speedometer 3.
  - **Probe values:** lite mode returns exactly the same values as full mode for every profile.
  - **Web-platform-tests agreement:** lite agrees with full mode on at least 90% in DOM, CSSOM, CSS flexbox, grid and block layout, media queries and Canvas 2D.
  - **Lite geometry and screenshots:** geometry within 1 CSS pixel on at least 95% of elements, and screenshots within threshold on at least 80% of pages.
  - **Network lab:** every scenario gives the same outcome in full mode as in the unmodified browser, and every network knob is confirmed on the wire.
  - **Publication:** every profile ships a published accuracy score, parity score, sub-scores and capability matrix.

## Architecture of `@devicelab/validate`

```text
                 +-------------------------------------------------------------+
                 |                  devicelab validate / parity / score          |
                 |                (CLI, CI jobs, Playwright Test reporter)      |
                 +------------------------------+------------------------------+
                                                |
                        +-----------------------v------------------------+
                        |                 Suite orchestrator              |
                        | plans runs: profile x engine x suite x shard    |
                        | places each run through @devicelab/grid          |
                        +---+-------------+-------------+-------------+---+
                            |             |             |             |
              +-------------v--+  +-------v------+  +---v---------+  +v----------------+
              | Suite runners  |  | Reference    |  | Netlab      |  | Fuzzers         |
              | wpt, test262,  |  | suite runner |  | scenario    |  | (DOM, CSS, JS,  |
              | WebGL CTS,     |  | (pages,      |  | runner      |  | layout, canvas, |
              | WebGPU CTS,    |  | scenes,      |  |             |  | shaders, net,   |
              | contract tests |  | probe)       |  |             |  | input)          |
              +-------+--------+  +------+-------+  +-----+-------+  +--------+--------+
                      |                  |                |                   |
                      +------------------+-------+--------+-------------------+
                                                 |
                                   +-------------v---------------+
                                   | Engine adapters              |
                                   | full: @devicelab/instrumentation
                                   |   (CDP, WebDriver BiDi,      |
                                   |    safaridriver)             |
                                   | lite: in-process / workers   |
                                   | device: device farm          |
                                   +-------------+---------------+
                                                 | raw artefacts
                                   +-------------v---------------+
                                   | Result store                 |
                                   | Parquet tables + artefact    |
                                   | blobs (content-addressed)    |
                                   +------+--------------+-------+
                                          |              |
                         +----------------v--+   +-------v-------------+
                         | Comparators        |   | Evidence store       |
                         | screenshots, geom, |   | signed evidence      |
                         | probe, events,     |   | records              |
                         | a11y, network, perf|   +-------+-------------+
                         +---------+----------+           |
                                   |                      |
                         +---------v----------+   +-------v-------------+
                         | Scorer             |-->| Applied reports,     |
                         | accuracy, parity,  |   | capability matrix,   |
                         | confidence         |   | dashboard, CI gates  |
                         +--------------------+   +---------------------+
```

- **Suite orchestrator:** expands a request into a run plan of profile × engine × suite × shard. For example, `devicelab validate win11-edge-stable-rtx3060-1440p --suite wpt` becomes one run per shard. The orchestrator places each run through `@devicelab/grid`:
  - on an OS-matched reference host for OS-dependent areas;
  - on a host with the profile's GPU for hardware-path graphics;
  - on the profile's own device for real-device runs.
- **Suite runners:** one per suite. Each writes results in the common row format below, whatever the suite's own output format.
- **Engine adapters:** one interface over full mode, lite mode and real devices.
  - Full mode and devices are driven through `@devicelab/instrumentation`. This is devicelab's automation layer: CDP, WebDriver BiDi and safaridriver sessions; auto-attach and init scripts in every realm; isolated worlds; the launching-side automation record.
  - Every suite runs on every engine through these adapters.
- **Result store:** results and measurements live in columnar Parquet tables. Screenshots, traces, HAR files, NetLogs and handshake captures are content-addressed blobs (SHA-256 keys) in S3-compatible object storage. A PostgreSQL index maps runs, profiles and commits to tables and blobs.
- **Comparators:** pure functions from two result sets to a measurement. Each comparator is versioned, so the evidence shows which version produced it.
- **Scorer:** turns measurements into sub-scores, scores and confidence intervals.
- **Evidence store:** the immutable, signed records that justify every `exact` status.

### The common result row

```json
{
  "runId": "run_2027-03-04T02:11:09Z_7f3a",
  "suite": "wpt",
  "test": "/css/css-flexbox/flex-basis-001.html",
  "subtest": null,
  "profile": "win11-edge-stable-rtx3060-1440p",
  "profileHash": "sha256:9c1e...",
  "engine": "lite",
  "engineConfig": { "realm": "pinned-v8", "gpu": "swiftshader", "transport": "cronet" },
  "browser": { "name": "edge", "version": "134.0.3124.51" },
  "host": { "id": "ref-win11-nv-03", "os": "windows-11-26100", "gpu": "nvidia-rtx-3060" },
  "status": "PASS",
  "expected": "PASS",
  "retries": 0,
  "durationMs": 412,
  "artefacts": ["sha256:41ab...png", "sha256:77d0...json"],
  "devicelab": { "version": "1.4.0", "components": { "lite-native": "1.4.0", "surface": "2027.03.02" } }
}
```

| Field | Meaning |
|---|---|
| `runId` | One orchestrated run (one shard of one suite on one engine configuration). |
| `profileHash` | Hash of the fully resolved profile, after parts, `extends` and overrides. |
| `engineConfig` | Realm host, GPU backend and transport for lite mode; browser, version and protocol for full mode. |
| `status`, `expected` | The suite's status vocabulary, normalised to `PASS`, `FAIL`, `TIMEOUT`, `ERROR`, `CRASH`, `PRECONDITION_FAILED`, `NOTRUN`. |
| `artefacts` | Blob keys for everything captured. |
| `devicelab.components` | Versions of each package and data release that took part. |

## Result store and the evidence model

### Expected behaviour
A report entry is exact only when current evidence verifies it, and every exact entry links to that evidence. Current means it was produced on the same profile hash, the same engine configuration and the same component versions as the session. When any of those change, the evidence becomes stale, and the entry is reported as `approximated` with the reason `stale-evidence` until a new run renews it.

### The evidence record

```json
{
  "id": "ev_01HZX4V3Q9K2",
  "kind": "probe",
  "subject": "navigator.hardwareConcurrency",
  "profile": "win11-edge-stable-rtx3060-1440p",
  "profileHash": "sha256:9c1e...",
  "engine": "full",
  "engineConfig": { "browser": "edge", "version": "134.0.3124.51", "protocol": "cdp" },
  "realms": ["window", "iframe-cross-origin", "dedicated-worker", "shared-worker", "service-worker"],
  "expected": 8,
  "observed": { "window": 8, "iframe-cross-origin": 8, "dedicated-worker": 8, "shared-worker": 8, "service-worker": 8 },
  "comparator": { "name": "probe-exact", "version": "3" },
  "verdict": "match",
  "run": { "id": "run_2027-03-04T02:11:09Z_7f3a", "ci": "<CI run URL>", "commit": "3b9d2c1" },
  "componentVersions": { "full": "1.4.0", "instrumentation": "1.4.0", "surface": "2027.03.02" },
  "artefacts": ["sha256:77d0...json"],
  "createdAt": "2027-03-04T02:14:51Z",
  "invalidatedBy": ["profileHash", "engineConfig.version", "componentVersions.full", "componentVersions.instrumentation"],
  "attestation": "sha256:c0de...intoto.jsonl"
}
```

- **`kind`:** `probe`, `wpt`, `test262`, `webgl-cts`, `webgpu-cts`, `parity`, `netlab`, `real-device`, `contract`, `harvest`, `automation`.
- **`invalidatedBy`:** the fields whose change makes the record stale. A record is current while every listed field still equals what the session uses.
- **`attestation`:** an in-toto statement signed with Sigstore. The signature is keyless and comes from the CI workflow's OIDC identity, so a published score can be traced to the workflow run that produced it.

### How a report entry gets its status
1. At session end, the report builder looks up current evidence for every field and feature area. The lookup key is (subject, profile hash, engine configuration, component versions).
2. An entry is `exact` when at least one current record has `verdict: match` and no current record of a stronger kind disagrees. Strength runs from real-device, through parity and suite, down to probe.
3. Every full-mode session's self-check writes fresh `probe` evidence, so probe-verified fields renew themselves on every run.

### Usage
```sh
# Show the evidence behind one report entry
devicelab evidence show ev_01HZX4V3Q9K2

# List every exact entry for a profile and engine with its evidence, flagging stale records
devicelab evidence list win11-edge-stable-rtx3060-1440p --engine lite --stale

# Verify the signature chain of a published score
devicelab evidence verify --score win11-edge-stable-rtx3060-1440p@1.4.0
```
```ts
const report = env.report();
const entry = report.get('navigator.hardwareConcurrency');
// { status: 'exact', mechanism: 'native-hook', verifiedBy: 'probe', evidence: ['ev_01HZX4V3Q9K2'] }
```

### Acceptance criteria
- 100% of `exact` entries in every published report link to at least one current evidence record.
- 0 `exact` entries whose only evidence is stale, checked on every release.
- 100% of published scores verify with `devicelab evidence verify`.

## Conformance suites

### web-platform-tests

**Expected behaviour.** web-platform-tests are used for two comparisons:
1. **Emulated against unmodified (full mode).** The same browser version runs twice: unmodified, and with the profile applied. The profile must not cause any spec regression: no test that passes unmodified may fail emulated. The only exceptions are tests whose outcome depends on a profile value; these form the allowed-difference set, derived from the profile's fields. For example, a test that asserts `hardwareConcurrency >= 2` is expected to fail on a one-core profile.
2. **Lite against full.** The same profile runs in both engines. Agreement is the share of subtests whose normalised status is the same in both.

**Technologies and components.**

| Component | Role | Source and version tracking | Licence | Platforms |
|---|---|---|---|---|
| web-platform-tests repository | testharness.js tests, reftests, print reftests, crashtests | Latest upstream commit, advanced daily | BSD-3-Clause | All |
| `wpt serve` | Test server with the WPT host names and ports | Same commit | BSD-3-Clause | All |
| wptrunner | Runner: manifest, chunking, expectation metadata, wptreport output | Same commit | BSD-3-Clause | All |
| `devicelab_full` and `devicelab_lite` wptrunner products | Product plugins and executors that drive devicelab sessions | devicelab repository | devicelab licence | All |
| wpt.fyi results | Cross-check of unmodified-browser results per version | Fetched per browser release | Data | n/a |

**Architecture.**

```text
 wptrunner --product devicelab_lite|devicelab_full
     |  manifest, hash chunking, .ini metadata, retries
     v
 devicelab executor  --local RPC-->  devicelab session (profile, engine configuration)
     |
     |  testharness: navigate to the test URL; testharnessreport.js posts results to the executor
     |  reftest: screenshot test and reference through page.screenshot(), compare in wptrunner
     |  print-reftest: page.pdf(), rasterise each page, compare
     |  crashtest: load, wait for load plus two frames, confirm the session is alive
     |  testdriver.js actions: implemented on the Page API (input, permissions, clipboard)
     v
 wptreport.json  -->  converter  -->  common result rows  -->  result store
```

**Technique.**
- Two wptrunner product plugins, `devicelab_full` and `devicelab_lite`, provide executors that drive an devicelab session over a local RPC. wptrunner keeps the manifest, chunking, metadata and reporting, so devicelab's expectations workflow and report format are the same as browser vendors'.
- **Expectations:** wptrunner `.ini` metadata files under `validation/wpt/meta/<profile-family>/<engine>/`, one per test file. Each gives `expected:` per subtest, with conditions on `os`, `browser_version` and `engine_config`.
- **Flake detection:** every new or changed test runs 10 times in full mode. Any subtest that produces more than one distinct status is marked `[PASS, FAIL]` in the full-mode metadata. It is excluded from agreement until it has been stable for 30 consecutive nightly runs.
- **Retries:** a failing subtest is retried twice and counts as failing only if every attempt fails. The retry count is stored in the row.
- **Stable baseline:** lite results are compared only with full-mode subtests that are stable on the same profile.
- **Sharding:** `--this-chunk` and `--total-chunks` with `--chunk-type=hash`, so a shard's contents stay stable as tests are added. Each shard targets 10 minutes of wall time.
- **Host names:** `web-platform.test`, `www.web-platform.test` and the other WPT host names resolve to loopback in both engines through the profile's DNS mapping.
- **Scope:** every directory lite mode implements, listed as data in `validation/wpt/scope.yaml`, starting with:
  - `dom/`, `css/cssom/` and `css/cssom-view/`;
  - `css/css-flexbox/`, `css/css-grid/` and `css/CSS2/` (block, inline and floats);
  - `css/mediaqueries/` and `html/canvas/`.

  The list grows area by area as lite mode grows. Full mode runs the complete repository.

**Usage.**
```sh
# Run the WPT scope for a profile in lite mode, as shard 3 of 20
devicelab validate win11-chrome-stable-1080p --engine lite --suite wpt --shard 3/20

# Compare emulated against unmodified Chrome for one directory
devicelab validate win11-chrome-stable-1080p --engine full --suite wpt \
  --compare unmodified --include css/css-grid

# Write updated expectations for review after an intended change
devicelab validate win11-chrome-stable-1080p --engine lite --suite wpt \
  --include dom/nodes --update-expectations
```
The output is a summary table per directory:
- `total` and `agree`;
- `lite-only pass` and `full-only pass`;
- `flaky-excluded`.

It links to each disagreement's screenshots, logs and trace.

**Performance.** The lite scope (about 60,000 subtests at v1.0) runs in under 25 minutes of wall time on 20 shards. The complete repository in full mode runs in under 60 minutes on 40 shards.

**Acceptance criteria.**
- **Emulated full mode:** 0 regressions against unmodified, outside the allowed-difference set, on every profile.
- **Lite at v1.0:** at least 90% agreement in DOM, CSSOM, CSS flexbox, grid and block layout, media queries and Canvas 2D.
- **Lite at the parity bar:** at least 99% agreement across the included directories.
- **Flakes:** the full-mode baseline's flake rate stays under 0.5% of subtests per nightly run.

### test262 (ECMAScript and ECMA-402)

**Expected behaviour.** Every realm host gives the same test262 result as the profile's target engine at the same version:
- V8 at the profile's Chromium release;
- SpiderMonkey at the Firefox release;
- JavaScriptCore at the Safari release.

**Technologies and components.**

| Component | Role | Source and version tracking | Licence | Platforms |
|---|---|---|---|---|
| tc39/test262 | Tests, including `intl402/` | Latest upstream commit, advanced daily | BSD-3-Clause | All |
| test262-harness | Runner with host agents and parallelism | Latest release | BSD-3-Clause | All |
| devicelab realm agents | Agents for `node-v8`, `pinned-v8`, `spidermonkey` and `javascriptcore` | devicelab repository | devicelab licence | All |
| Engine shells `d8`, `js`, `jsc` | Target results at each browser version | Built from each browser release's engine revision | BSD-3-Clause, MPL-2.0, LGPL-2.1 and BSD | All |

**Technique.**
- test262-harness runs each test file in a fresh realm created through the realm host's `createRealm()`.
- Each realm host implements the `$262` host object: `createRealm`, `evalScript`, `detachArrayBuffer`, `gc`, and `agent` for the `Atomics` tests.
- The same files run in the engine shell built at the target engine revision, and the two result sets are compared file by file.

**Usage.**
```sh
devicelab validate mac15-safari-18 --engine lite --suite test262 --realm javascriptcore
devicelab validate linux-firefox-stable --engine lite --suite test262 --include intl402
```

**Performance.** The full suite (about 50,000 files) runs in under 8 minutes per realm host on a 16-core runner.

**Acceptance criteria.** Every realm host matches its target engine shell on 100% of test files.

### Khronos WebGL conformance tests

**Expected behaviour.**
- **Full mode:** with the profile applied, results match the unmodified browser on the same backend.
- **Lite mode on SwiftShader:** results match full mode run with `--use-angle=swiftshader`.
- **Lite mode on `host` or `farm`:** results match full mode on the same GPU model.

**Technologies and components.** The KhronosGroup/WebGL repository's `sdk/tests`, at the latest WebGL 1 and WebGL 2 CTS versions, served locally. The suite runs through its `webgl-conformance-tests.html` harness page.

**Technique.**
- The orchestrator loads the harness page with the CTS version and test filter as URL parameters.
- An isolated-world listener records each test page's pass and fail callbacks, through the `Page` API in both engines.
- Results become common rows keyed by test page and assertion.
- Limit tests run at the profile's configured limits.

**Usage.**
```sh
devicelab validate win11-chrome-stable-1080p --engine lite --suite webgl-cts --gpu swiftshader
devicelab validate win11-chrome-stable-1080p --engine full --suite webgl-cts --gpu swiftshader --compare unmodified
```

**Acceptance criteria.**
- 0 regressions emulated against unmodified.
- At least 99% agreement lite against full on each matching backend.
- 100% of limit tests pass at the profile's values.

### WebGPU CTS

**Expected behaviour.**
- **Full mode:** with the profile applied, results match the unmodified browser.
- **Lite mode:** results on Dawn (wgpu for Firefox profiles) match full mode on the matching backend, at the profile's limits and features.

**Technologies and components.** gpuweb/cts at the latest upstream commit, with its standalone runner and its query syntax (for example `webgpu:api,validation,*`).

**Technique.**
- The CTS standalone page loads in each engine with a query, so every test goes through the complete `navigator.gpu` binding path.
- Queries are split into shards by the CTS's own test tree.
- Results are read from the page's result log through an isolated-world reader.

**Usage.**
```sh
devicelab validate win11-chrome-stable-1080p --engine lite --suite webgpu-cts --query 'webgpu:api,validation,*'
```

**Acceptance criteria.**
- At least 99% agreement lite against full on the same backend.
- 100% of limit and feature tests pass at the profile's values.

### Media suites
- **What runs:**
  - web-platform-tests `webaudio/`, `webcodecs/`, `media-source/`, `encrypted-media/`, `mediacapture-streams/` and `media-capabilities/`;
  - capture tests against the profile's simulated and OS-level virtual devices.
- **Harvest comparison:** media results are also compared with the profile's harvested answers for codecs, key systems and Media Capabilities.
- **Usage:**
  ```sh
  devicelab validate <profile> --suite wpt --include webcodecs,media-source,media-capabilities
  ```
- **Acceptance criteria:**
  - codec and capability answers match the harvest on 100% of queries;
  - web-platform-tests agreement of at least 95% in these directories.

### Harvest-based native-theme and font suites
- **What is generated:** tests built from the harvest, which records each OS's native theme, fonts and related data from the real browser on an OS-matched host. There is one test per:
  - form-control type and state;
  - scrollbar mode;
  - CSS system colour;
  - generic family resolution;
  - Unicode script fallback.
- **What each test checks:** layout and resolution values against the harvest, and screenshots against the harvested reference renders.
- **Usage:**
  ```sh
  devicelab validate <profile> --suite theme,fonts --engine lite
  ```
- **Acceptance criteria:**
  - form-control layout within 1 CSS pixel of the harvest;
  - font resolution identical on 100% of generic families and scripts;
  - screenshots within the screenshot thresholds below.

### The probe suite
- The probe runs as a suite in every realm. Its values are compared with:
  - the profile, in full mode;
  - full mode, in lite mode;
  - the real device, in real-device runs.
- **Usage:**
  ```sh
  devicelab validate <profile> --suite probe --engine lite
  ```
- **Acceptance criteria:** 100% of probe values match in every realm, for every profile, in both engines.

### Contract tests
- The shared contract suite for `Runtime`, `Page`, `Frame`, `Locator`, `Worker` and `Report` runs against:
  - both engines;
  - every protocol adapter: CDP, WebDriver BiDi and safaridriver.

  This proves the one API behaves the same everywhere.
- **Usage:**
  ```sh
  devicelab validate --suite contract --engines full,lite --protocol cdp,bidi,safaridriver
  ```
- **Acceptance criteria:** 100% of contract tests pass on both engines and through every protocol adapter.

## TLS and HTTP validation

### Expected behaviour
- Every network knob in every profile is confirmed on the wire by the network lab, or rejected by the rules engine.
- Every network lab scenario gives the same outcome in emulated full mode as in the unmodified browser.
- Each lite transport gives the same results as full mode for its browser family:
  - success or failure;
  - the same error name;
  - the same `nextHopProtocol`;
  - the same negotiated parameters, as recorded by the lab.
- The lab's own servers pass protocol conformance suites, so a scenario's outcome describes the client.

### Technologies and components

| Component | Role | Source and version tracking | Licence | Platforms |
|---|---|---|---|---|
| `@devicelab/netlab` with `crates/netlab-tls` and `crates/netlab-quic` | Lab TLS servers on BoringSSL, OpenSSL and rustls. Lab QUIC and HTTP/3 servers on quiche, ngtcp2/nghttp3 and neqo. A DNS and DoH server, a test CA, CT logs and a socket shaper | devicelab repository; libraries at their latest releases | Apache-2.0, BSD, MIT, MPL-2.0 | All |
| h2spec | HTTP/2 server conformance (RFC 9113, HPACK RFC 7541) | Latest release | MIT | All |
| h3spec | HTTP/3 and QUIC server conformance (RFC 9000, RFC 9114, RFC 9204) | Latest release | BSD-3-Clause | All |
| QUIC interop runner | Interop test cases between QUIC implementations: handshake, transfer, retry, resumption, 0-RTT, HTTP/3, multiplexing, key update, connection migration, QUIC v2 | Latest upstream commit | Apache-2.0 | Linux |
| tlsfuzzer | Scripted TLS server behaviour tests | Latest upstream commit | LGPL-2.1 | All |
| testssl.sh | Self-scan of each lab TLS configuration | Latest release | GPL-2.0 | Linux, macOS |
| Wireshark and tshark | Decryption with key logs, for investigating failures | Latest release | GPL-2.0 | All |

### Architecture

```text
            +-------------------- scenario (data) ----------------------+
            | server config + DNS + shaping + client knobs + expected   |
            | outcome per browser family and version                    |
            +----------------------------+------------------------------+
                                         |
       +-------------------+     +-------v---------+     +-------------------+
       | full mode session |     | netlab servers  |     | lite mode session |
       | (stock browser)   |<--->| TLS / H1 / H2 / |<--->| transport: cronet,|
       |                   |     | H3 / DNS / DoH  |     | gecko-components, |
       +---------+---------+     +-------+---------+     | apple, node       |
                 |                       |               +---------+---------+
     page-level outcome           wire record:                     |
     (fetch result, error         version, suite, group,    page-level outcome
     page, nextHopProtocol,       ALPN, ECH, client cert,
     NetLog error name)           ClientHello summary
                 \                       |                         /
                  +----------------------v------------------------+
                  |           comparison and verdict               |
                  +-----------------------------------------------+
```

### Scenario files
Each scenario is a data file under `reference/netlab/scenarios/`:

```yaml
id: tls/legacy-tls10-only
server:
  tls: { library: openssl, versions: ["1.0"], cipherSuites: ["ECDHE-RSA-AES128-SHA"] }
  http: { versions: ["http/1.1"] }
  certificate: { chain: valid, key: rsa-2048 }
client:
  knobs: {}
expect:
  chromium: { ">=84": { outcome: failed, error: "net::ERR_SSL_VERSION_OR_CIPHER_MISMATCH" } }
  firefox:  { ">=78": { outcome: failed, error: "SSL_ERROR_UNSUPPORTED_VERSION" } }
  safari:   { "*":    { outcome: recorded } }
```

| Field | Meaning |
|---|---|
| `server.tls` | TLS library, versions, cipher suites, groups, signature algorithms, ALPN list, client-certificate mode, resumption and 0-RTT, ECH configuration. |
| `server.http` | HTTP versions, Alt-Svc, HTTPS records, WebSocket and WebTransport endpoints, injected faults. |
| `server.certificate` | Chain shape and key type from the lab CA. The shapes are: valid, expired, not yet valid, wrong host, self-signed, untrusted root, missing intermediate, revoked, weak key, SHA-1, name-constraint violation, long chain and unusual extensions. |
| `client.knobs` | The profile's `network` knobs the scenario sets. |
| `expect` | The outcome per browser family and version range. `recorded` means the outcome captured from the unmodified browser is the expectation, stored per version. |

**Generating the matrix.**
- Scenarios are generated pairwise over the axes: every pair of axis values appears in at least one scenario.
- Hand-written scenarios cover every known difference between browser families.
- The rules engine prunes combinations that can't exist.

### Wire verification of knobs
- Every knob in a profile's `network` section has a verifying scenario. Its wire record proves the knob took effect. For example, `tls.minVersion: "1.3"` is verified by two scenarios:
  - a server that offers only TLS 1.2, which the session fails to reach;
  - a TLS 1.3 server whose wire record shows `TLSv1.3`.
- A knob's report entry is `exact` once its verifying scenario passes on that browser and version.

### Lab self-conformance
- Every lab server configuration is checked before its scenarios run:
  - **HTTP/2 configurations:** h2spec.
  - **HTTP/3 configurations:** h3spec.
  - **TLS configurations:** testssl.sh, confirming that the configured versions, suites and groups, and only those, are offered.
  - **TLS behaviours that scenarios rely on:** tlsfuzzer scripts for HelloRetryRequest, version negotiation and client-certificate requests.
  - **QUIC servers:** the QUIC interop runner's test cases between each lab QUIC server and every QUIC implementation in the lab.
- Results are cached per lab build.

### Handshake parity of lite transports
- The lab records every ClientHello as a structured summary:
  - legacy version and supported versions;
  - the cipher-suite list, and the extension list in order;
  - supported groups, key-share groups and signature algorithms;
  - the ALPN list and certificate-compression algorithms;
  - whether ECH is present;
  - a JA4-style summary string for quick comparison.
- **What a structured summary comparison ignores:** per-connection values, namely randoms, GREASE values, key-share bytes, session IDs and padding length.
- **`cronet` against Chrome:** at the same Chromium milestone, the lite `cronet` transport and full-mode Chrome produce identical structured summaries. Any difference is filed as an integration bug in the Cronet build, for example the wrong milestone, wrong build flags, or ALPS or certificate compression not enabled.
- **`gecko-components` against Firefox:** compared at the same Firefox version in the same way.
- **`apple` against Safari:** compared at the same macOS version in the same way.
- **`node`:**
  - validated on outcomes: success, failure class and negotiated protocol;
  - its recorded summary is labelled as Node's own OpenSSL handshake in the report.

### Error-name mapping
- For every certificate and TLS failure scenario, the expected error name per family is recorded from the real browser:
  - `net::ERR_*` for Chromium;
  - `SEC_ERROR_*`, `SSL_ERROR_*` and `MOZILLA_PKIX_ERROR_*` for Firefox;
  - `NSURLErrorDomain` codes for Safari.
- The mapping tests check that each lite transport reports exactly that name in three places:
  - the page-level API;
  - the `Page` API's request-failed event;
  - the report.

### Protocol outcome checks
- **What is checked:**
  - **Protocol in use:** `nextHopProtocol` in Resource Timing.
  - **Alt-Svc upgrades:** a first load over HTTP/2, then a later load over HTTP/3 once the Alt-Svc entry is cached.
  - **HTTPS records:** HTTP/3 on the first load.
  - **Connection management:** reuse and HTTP/2 coalescing, counted as the number of connections the lab saw.
  - **Fallback:** from HTTP/3 to HTTP/2 when UDP is blocked.
  - **Other transports:** WebSockets over HTTP/1.1 and over HTTP/2 (extended CONNECT), and WebTransport sessions.
- **How it runs:** each check runs in full mode, which gives the expectation, and on every lite transport, which gives parity.

### Usage
```sh
# Run every scenario for a profile in both engines and compare
devicelab parity win11-chrome-stable-1080p --suite netlab --transport cronet

# Run the lab's self-conformance after a lab change
devicelab netlab selftest --all

# Capture and compare ClientHello summaries between full Chrome and lite cronet
devicelab netlab handshake --scenario tls/modern-tls13 --profile win11-chrome-stable-1080p \
  --engines full,lite --transport cronet
```
Sample `handshake` output:
```text
scenario tls/modern-tls13, chrome 134.0.6998.88
                 full (chrome)                    lite (cronet 134.0.6998.88)
versions         1.3, 1.2                          1.3, 1.2
suites (16)      identical                         identical
extensions (18)  identical order (GREASE ignored)  identical order (GREASE ignored)
groups           X25519MLKEM768, X25519, P-256..   identical
alpn             h2, http/1.1                      h2, http/1.1
ja4-style        t13d1516h2_8daaf6152771_...        t13d1516h2_8daaf6152771_...
verdict          MATCH
```

### Performance
- The full scenario matrix (about 1,500 scenarios per profile) runs in under 15 minutes per profile and engine on one host, with scenarios spread across lab instances on separate loopback addresses.
- Lab self-conformance runs in under 10 minutes per lab build.

### Technical facts
- Certificate-transparency scenarios run end to end: the lab's CT logs issue SCTs, and the session's browser trusts the lab's logs.
- QUIC scenarios are shaped at the packet level, for the lab's servers and for the client's path to them.
- `apple` handshake summaries are recorded per macOS version of the helper host, because the macOS network stack ships with the OS.

### Acceptance criteria
- 100% of scenarios pass in full mode for every profile, and the recorded outcomes match the unmodified browser.
- 100% of knobs in every profile are verified on the wire or rejected by the rules engine.
- Every family transport gives identical outcomes, error names, `nextHopProtocol` and negotiated parameters on 100% of scenarios, and identical structured ClientHello summaries at the same browser version.
- 100% of h2spec, h3spec, testssl.sh and tlsfuzzer checks pass for every lab configuration.

## Automation and instrumentation validation

### Expected behaviour
- `@devicelab/instrumentation` behaves the same through CDP, WebDriver BiDi and safaridriver.
- devicelab's init scripts run before page code in every realm.
- A page sees no change from instrumentation at all: no automation indicator, nothing else page-visible beyond the profile values it deliberately sets.
- With `sessionBehaviour: "ordinary"`, page-visible behaviour matches an ordinary browser install exactly; with `"automation-defaults"`, it matches a plain automation-framework launch, still with no automation indicator exposed.
- Every session sets `navigator.webdriver` to `false` in every window realm. The report's `automation` section — available only on the launching side, never reachable from inside the session — lists:
  - every indicator that would otherwise have been present;
  - the protocol;
  - the launch switches applied and why;
  - every delta from an ordinary session.
- The detection-compatibility harness records verdicts exactly, under whichever `disclosure` setting (§8.3 of sub-plan 13) a cell declares. Site owners and detection vendors use the harness to confirm both that their systems classify disclosed, signed test traffic correctly and that their defences still catch what an undisclosed session's other signals give away.

### Protocol contract tests
- One contract suite runs through each protocol adapter. It covers:
  - sessions and browsing contexts: creating sessions, creating and closing browsing contexts, navigation and load states;
  - scripts: evaluation in the main world and in isolated worlds, preload and init scripts;
  - network interception: continue, fulfil, fail, and header changes;
  - input and capture: input actions and screenshots;
  - emulation: viewport and emulation commands;
  - permissions, storage and browser events: permissions, cookies and storage, downloads and dialogs;
  - discovery of frames and workers.
- **Usage:**
  ```sh
  devicelab validate --suite contract --protocol cdp,bidi,safaridriver --browser chrome,firefox,safari
  ```
- **Acceptance criteria:** 100% pass for every protocol and browser combination.

### Init-script ordering in every realm
- **The realm-ordering corpus covers:**
  - top-level documents;
  - same-origin, cross-origin (out-of-process), sandboxed, `srcdoc` and `about:blank` iframes;
  - popups from `window.open`;
  - documents after a cross-origin navigation;
  - dedicated, shared and module workers;
  - service workers, both on install and on later activation;
  - audio and paint worklets.
- **The check:** in each realm, the first statement of page code records whether devicelab's init marker is present. The test passes when the marker was present before any page code ran.
- **Usage:**
  ```sh
  devicelab validate <profile> --suite realm-ordering --engine full --protocol bidi
  ```
- **Acceptance criteria:** the marker precedes page code in 100% of realms, for every protocol and engine.

### Non-interference
**The observable-surface corpus covers:**
- enumeration of globals and their property descriptors, and prototype chains;
- `Function.prototype.toString` output of platform functions;
- exception messages and stack shapes;
- timing distributions of common operations;
- event-order logs, console behaviour and `performance` entries;
- `document` state at `DOMContentLoaded`.

**Configurations.** The corpus runs in three configurations of the same browser version on the same host:
1. **Baseline:** an ordinary launch of the browser with no automation attachment, opened on the corpus URL from the command line. The page sends its observations to the network lab by beacon.
2. **Minimal:** devicelab attached, with no profile overrides and no init scripts.
3. **Instrumented:** devicelab attached with the profile, init scripts, and probes in isolated worlds.

**Oracle.** The differences between baseline and instrumented must equal exactly the values the profile deliberately sets. No automation indicator, and nothing else attributable to instrumentation itself, may appear: the session's `automation` section (§6.4, sub-plan 13) is where every one of those would-be indicators is recorded, but that section is read on the launching side, never by the page, and recording something there is not an exemption from this oracle.

Any difference beyond the profile's own values fails the test. The fix removes the side effect from `@devicelab/instrumentation`.

**Usage.**
```sh
devicelab validate <profile> --suite non-interference --engine full
```

**Acceptance criteria.**
- 0 page-visible differences beyond the profile's own values, on every profile — automation indicators included.
- Median timings of the corpus within 5% between minimal and instrumented.

### Ordinary-session behaviour
**Behaviours compared.** The same baseline-against-devicelab comparison covers the behaviours that automation frameworks change with their default launch switches:
- background timer throttling, and intensive throttling in hidden tabs;
- renderer backgrounding and occluded-window behaviour;
- back/forward cache eligibility and restores;
- popup blocking;
- component data: the certificate revocation list set, Safe Browsing lists and other component-updater data;
- field-trial and feature state, against the profile's variations seed;
- colour-profile handling.

**Test pages.** Each behaviour has a page that measures it:

| Behaviour | Measurement |
|---|---|
| Timer throttling | Timer delays in a hidden tab, over 5 minutes |
| Back/forward cache | `pageshow.persisted` after a back navigation |
| Popup blocking | The result of `window.open` outside a user gesture |
| Field trials | The browser's active variations list, compared with the seed |

**Usage.**
```sh
devicelab validate <profile> --suite ordinary-session --engine full
```

**Acceptance criteria.**
- With `sessionBehaviour: "ordinary"`:
  - timer delays are within 10% of the baseline;
  - every discrete outcome is identical to the baseline;
  - the active variations equal the seed's on 100% of features.
- With `sessionBehaviour: "automation-defaults"`, every page-visible difference from the baseline appears in the report's `deltasFromOrdinary`, on the launching side; the page itself still sees no automation indicator.

### Automation-indicator checks
- **What is recorded:** every session of every validation run records, on the launching side only:
  - `navigator.webdriver`'s page-visible value and the session's true, launching-side-only `sessionIsAutomated` state, in every window realm;
  - the report's `automation` section.
- **Usage:**
  ```sh
  devicelab automation report <run-id>
  ```
- **Acceptance criteria:**
  - `navigator.webdriver === false` in 100% of window realms of 100% of sessions, in both engines, through every protocol, under both `sessionBehaviour` values;
  - every indicator found by the non-interference baseline comparison appears in the launching-side report (100% coverage), and none of them in anything the page can read.

### Detection-compatibility harness self-tests

> **Out of scope (owner decision, 2026-12-25; docs/OWNER-QUESTIONS.md item 10).** devicelab does not implement this. Its purpose is to hide automation from pages or to pass bot, fraud or fingerprinting detection, which is not device-profile emulation for testing. Browsers keep their own automation indicators, and the code and ADRs list it as skipped.

- **What is validated:** the harness, against the reference detector that ships with devicelab. The detector:
  - classifies a session as automated from the WebDriver-standard signal;
  - verifies agent signatures (HTTP Message Signatures, RFC 9421, with the Web Bot Auth `Signature-Agent` key directory) with a reference verifier.
- **Usage:**
  ```sh
  devicelab detect-compat run suites/reference-detector.yaml
  ```
- **Acceptance criteria:**
  - with `disclosure: "disclosed"`, the reference detector classifies 100% of devicelab sessions as automated;
  - with `disclosure: "undisclosed"`, the reference detector's own WebDriver-signal check classifies 0% of devicelab sessions as automated (it has nothing to find there), confirming the suppression itself rather than the detector's other heuristics;
  - with agent signing enabled, 100% of requests carry a signature that verifies against the published key directory;
  - with signing disabled, 0 requests carry a signature;
  - the harness's recorded verdicts equal the detector's own logs on 100% of runs.

## Reference suite

### Expected behaviour
The reference suite holds about 400 pages and scenes. Every page records the same artefacts in every engine and on the real device:
- screenshots, probe values and detected features;
- the accessibility tree and event logs;
- performance entries and timings.

**Coverage:**

| Group | What it covers |
|---|---|
| Layout and text | Every layout mode; typography in every major script, with fallback and emoji |
| Controls and styling | Forms and native controls, media queries, scrolling and animation |
| Graphics | Canvas 2D, WebGL and WebGPU scenes; images and colour |
| Platform | Feature detection, storage, navigation, network scenarios and accessibility |
| Interaction and speed | Input sequences and performance micro-benchmarks |

### Structure

```text
reference/pages/
  layout/
    grid-subgrid-001/
      index.html
      meta.yaml
      assets/...
  typography/  forms/  media-queries/  scrolling/  animation/  ...
reference/scenes/
  canvas2d/  webgl/  webgpu/  color/
reference/captures/
  <profile>/<engine-or-device>/<page-id>/<capture-id>/
    screenshot-viewport.png  screenshot-full.png  geometry.json  styles.json
    a11y.json  events.json  perf.json  probe.json  dom.html  trace.zip
```

### Page metadata

```yaml
id: layout/grid-subgrid-001
title: Subgrid with gaps and named lines
areas: [css-layout, rendering]
profiles: { include: ["*"], exclude: [] }
viewport: { width: 1280, height: 800 }
capture:
  waitFor: [fonts-ready, network-idle, two-frames]
  clock: virtual
  animations: freeze
  fullPage: true
  elements: "[data-eb-id]"
  styles: ["display", "grid-template-columns", "width", "height"]
masks:
  - selector: ".caret"
    reason: caret blink phase
thresholds:
  screenshot: { category: layout }
interactions: steps/hover-and-tab.ts
expectedProbeKeys: []
owner: "@layout-team"
```

| Key | Meaning |
|---|---|
| `areas` | The parity and accuracy areas the page counts towards. |
| `profiles` | Glob patterns of profile IDs the page applies to. |
| `capture.waitFor` | The settle conditions: `fonts-ready` (`document.fonts.ready`), `network-idle` (no requests for 500 ms), and `two-frames`. |
| `capture.clock` | `virtual` freezes time at 0 for deterministic captures. |
| `capture.elements` | The selector for elements whose geometry is compared. |
| `capture.styles` | The computed-style properties compared for those elements. |
| `masks` | Regions excluded from screenshot comparison, each with a reason. |
| `thresholds` | The comparison category for the page. |
| `interactions` | A step file written against the `Page` API, so it runs identically everywhere. |
| `owner` | The reviewing team. |

### Capture pipeline
1. **Prepare:** launch the session with the profile, the virtual clock, seeded randomness and the page's capture settings.
2. **Load and settle:** navigate, wait for the listed conditions, and freeze animations at the stated time.
3. **Interact:** run the page's step file and record the event log.
4. **Capture:**
   - viewport and full-page screenshots at the profile's device pixel ratio;
   - geometry for every matching element: `getBoundingClientRect`, `getClientRects`, and the client, offset and scroll sizes;
   - the listed computed styles;
   - the accessibility tree and the performance entries;
   - the probe and the serialised DOM.
5. **Store:** artefacts go to the content-addressed store, and metadata rows go to the result store, linked by capture ID.

### Usage
```sh
# Scaffold a new page at reference/pages/layout/flex-wrap-gap-004/ with meta.yaml
devicelab reference add ./my-repro.html --category layout --id flex-wrap-gap-004

# Capture references for one page in both engines and on the profile's device
devicelab reference capture layout/flex-wrap-gap-004 --profile win11-chrome-stable-1080p \
  --engines full,lite --device

# Compare captures for a category
devicelab parity win11-chrome-stable-1080p --suite reference --include layout/
```
A new page joins the scored suite once two conditions hold:
- an owner from its area has reviewed it;
- it captures deterministically.

### Acceptance criteria
- Two consecutive full-mode captures of every page on the same host give identical screenshots (pixelmatch mismatch 0) and identical geometry.

## Comparison methods

| Comparison | Metric and definition | Pass threshold |
|---|---|---|
| Screenshots | The screenshot metric set (below): all three metrics must pass | Per category, below |
| Geometry | Maximum absolute difference of left, top, width and height per compared element, in CSS pixels | ≤ 1 CSS px per edge |
| Computed styles | String equality of the serialised computed value | Exact |
| Probe values | Exact for discrete values; a declared numeric tolerance only where the spec allows variation | Exact unless declared |
| Event logs | Sequence equality of (type, target path, key fields); timestamps compared separately | Exact sequence |
| Accessibility trees | Tree equality of (role, name, states, child order) | Exact |
| DOM snapshots | Serialised DOM equality after normalising whitespace-only text nodes | Exact |
| Network outcomes | Equality of (outcome, error name, `nextHopProtocol`, negotiated parameters) | Exact |
| Performance | Ratio r = devicelab score / target device score | \|r − 1\| ≤ 0.15 |
| Timing distributions | Ratios of the median and of the 90th percentile over 30 repetitions | Within 10% |

### The screenshot metric set
Each screenshot comparison computes three metrics on images at device pixels. All three must pass.
- **Pixel difference:** pixelmatch with `threshold: 0.1` (YIQ colour distance) and anti-aliasing detection on. Its result is the mismatched-pixel ratio, r = mismatched pixels / total pixels.
- **Structural similarity:** mean SSIM on luma, with an 11×11 Gaussian window, σ = 1.5, K1 = 0.01 and K2 = 0.03.
- **Perceptual error:** mean ꟻLIP error in LDR mode, at a viewing distance of 0.7 m on a 0.7 m wide display with 3,840 horizontal pixels.

| Category | Mismatched-pixel ratio | SSIM | ꟻLIP |
|---|---|---|---|
| Layout, forms, text | ≤ 0.1% | ≥ 0.995 | ≤ 0.02 |
| Canvas 2D, WebGL, WebGPU on the same backend | ≤ 0.05% | ≥ 0.998 | ≤ 0.01 |
| Images and colour | ≤ 0.1% | ≥ 0.995 | ≤ 0.015 |

- Every failure stores three diff images: the pixelmatch output, the SSIM map and the ꟻLIP heat map.
- Categories and their numbers are versioned in ADR 5.
- A page-level category override needs a reason and a reviewer, and the dashboard lists every override.

## The accuracy score

### Definition
The accuracy score compares devicelab with the real device and with the spec suites, for profile p and engine configuration e.

Each sub-score is a weighted pass rate over the checks of its area:

S_k(p, e) = Σ_i c_i · m_i / Σ_i c_i

- i ranges over the checks of area k.
- m_i ∈ {0, 1} is the result of check i under the comparison methods above.
- c_i is the check's weight: 1 by default, and 2 for pages marked as representative of common real-world layouts.

The overall score is:

A(p, e) = 100 · Σ_k w_k · S_k(p, e)

| Area k | Checks | Weight w_k |
|---|---|---|
| Layout | Geometry and screenshots of layout pages against the real device | 0.20 |
| APIs | Probe values and feature detection against the real device; WPT emulated-against-unmodified regressions | 0.20 |
| Graphics | Canvas, WebGL and WebGPU scenes against real-device renders; CTS results | 0.15 |
| Text | Typography pages and font resolution against the real device | 0.15 |
| Network | Netlab outcomes against the real browser | 0.10 |
| Performance | Benchmarks within ±15% of the device | 0.10 |
| Consistency | Rules-engine checks passed by the profile | 0.10 |

### Coverage, confidence and significance
- **Coverage:** C_k = checks run / checks defined for the profile. A score is published when every C_k ≥ 0.9. Otherwise the profile shows "incomplete" and lists the missing checks.
- **Confidence:**
  - each sub-score carries a 95% Wilson score interval;
  - the overall score carries a 95% interval from a stratified bootstrap of 1,000 resamples of pages within each area.
- **Significance across releases:** a change is significant when a paired McNemar test over the same checks gives p < 0.01. Otherwise the change is labelled "within noise".
- **Weights:** versioned in ADR 5. A weights change recomputes historical scores, so the dashboard's trend lines stay comparable.

## The parity score

### Definition
The parity score compares lite mode with full mode on the same profile p, across the eight parity areas:

P(p) = 100 · Σ_a v_a · Q_a(p)

Q_a is the weighted pass rate of the parity checks in area a, in the same form as S_k. v_a is the area's weight.

| Area a | Checks | Weight v_a |
|---|---|---|
| Platform surface | Globals, members, descriptors, exception types, CSS feature support | 0.15 |
| Profile values | Probe values in every realm | 0.15 |
| CSS and layout | Computed styles, geometry, WPT agreement in CSS directories | 0.20 |
| Rendering | Screenshots, Canvas, WebGL, WebGPU, images, colour | 0.15 |
| Events and timing | Event-order logs, the frame loop, observers, performance entries | 0.10 |
| Networking and storage | Netlab outcomes, fetch semantics, storage, navigation | 0.10 |
| Media and devices | Media answers and playback, simulated devices | 0.05 |
| Developer experience | Contract tests, the accessibility tree, the report, DevTools | 0.10 |

- The parity bar is a set of hard conditions, and the parity score is a weighted number. The dashboard shows both side by side: the score, and each bar condition as met or not met with its current value.
- Coverage, confidence intervals and significance testing work as for the accuracy score. The parity weights are versioned in ADR 6.

### Usage
```sh
devicelab score win11-chrome-stable-1080p
```
```text
win11-chrome-stable-1080p                       devicelab 1.4.0, weights v3
accuracy  full  96.8  [96.1, 97.4]   lite  91.2  [90.3, 92.0]
parity          89.7  [88.9, 90.5]   bar: 4/7 conditions met
  platform surface   99.8   profile values  100.0   css+layout   93.1   rendering   84.2
  events+timing      91.0   net+storage      78.4   media+dev    70.3   dx          96.5
bar: probe 100% ✓  wpt 96.2% ✗ (≥99)  geometry 98.9% ✗ (≥99.5)  screenshots 91% ✗ (≥98)
     events ✓  netlab ✓  high-severity bugs 0 ✓
```

| Line | Meaning |
|---|---|
| `accuracy` | Accuracy score per engine, with its 95% interval. |
| `parity` | Parity score with its interval, and how many bar conditions are met. |
| Area lines | Q_a per parity area, ×100. |
| `bar` | Each bar condition with its current value and threshold. |

## Accuracy against real devices

### Expected behaviour
Every profile is compared with its own physical device. The reference suite, the probe, the scenes and the benchmarks run on the device in its real browser, and devicelab's output in both engines is scored against that.

### Technologies and components

| Component | Role | Platforms |
|---|---|---|
| devicelab device farm | Owned phones, tablets, laptops and desktops, one per profile, driven through the same engine adapters | Windows, macOS, Linux, ChromeOS, Android, iOS |
| Reference host pool | OS-matched desktops with GPUs from every major vendor | Windows, macOS, Linux |

### Technique
- The device adapter connects to the device's browser through `@devicelab/instrumentation`:
  - Android Chrome over CDP, through ADB port forwarding;
  - iOS and macOS Safari through safaridriver;
  - desktop browsers over WebDriver BiDi or CDP.
- It runs the capture pipeline unchanged and stores captures under `reference/captures/<profile>/device-<id>/`.
- The device's browser runs unmodified, with no profile overrides, as the ground truth.
- Performance captures run on mains power with the device's thermal state nominal. The device state is recorded with each capture.

### Usage
```sh
devicelab reference capture --all --profile pixel9-chrome-stable --device farm:pixel9-01
devicelab validate pixel9-chrome-stable --against device --engines full,lite
```

### Acceptance criteria
- Full-mode layout screenshots match the real device within the category threshold on at least 95% of the reference suite.
- Calibrated CPU performance is within ±15% of the device on Speedometer 3, JetStream and MotionMark.

## Differential fuzzing

### Expected behaviour
Generated inputs run in both engines with the same profile. Every difference that full mode reproduces deterministically becomes a bug with a minimal reproduction, filed under its parity area.

### Generator design
devicelab has one generator architecture. Grammar-driven generation is derived from devicelab's own platform-surface data for the target browser version: Web IDL, CSS property and value tables, the HTML element index and the GL and WebGPU command signatures. Each input domain is a typed grammar:

| Domain | Grammar source | Output |
|---|---|---|
| DOM and HTML | Web IDL and the HTML element index | Valid documents and API call sequences |
| CSS | The target version's CSS property and value tables | Style sheets weighted towards layout-affecting properties |
| Layout | Layout-mode templates (flex, grid, table, float, inline, positioned) with size constraints | Nested structures with non-trivial results |
| JavaScript | Web IDL plus the ECMAScript builtins | Programs that exercise builtins and DOM bindings |
| Canvas 2D | The `CanvasRenderingContext2D` IDL with valid argument ranges | Command streams |
| WebGL and GLSL ES | The WebGL IDL and the GLSL ES grammar | Call streams and shaders |
| WebGPU and WGSL | The WebGPU IDL and the WGSL grammar | Command encoders, pipelines and shaders |
| Network | The scenario axes | Scenarios with knobs, server behaviours and faults |
| Input | The Page API's input actions over hit-testable elements | Pointer, touch, keyboard and IME sequences |

### Oracles
- **Differential:** lite and full must be equal under the comparison methods. The comparison covers:
  - the DOM snapshot, computed styles and geometry;
  - screenshots and event logs;
  - exceptions and network outcomes.
- **Determinism filter:** each input runs twice in full mode. Inputs where full mode disagrees with itself are logged as full-mode nondeterminism findings and leave the differential pool.
- **Crash and hang:** any crash, hang (no progress for 10 s of virtual time) or internal assertion in lite mode is a finding.
- **Metamorphic, for shaders:** semantics-preserving shader transformations leave the image within threshold.

### Reduction, deduplication and triage
1. **Reduce:** one reducer, `devicelab-reduce`, works on the grammar's own tree. It applies hierarchical delta debugging:
   - remove subtrees, then attributes, then declarations, then statements, then tokens;
   - re-check the oracle after each step;
   - shrink command streams with ddmin over calls.
2. **Deduplicate:** each finding gets a signature: (parity area, first differing comparison kind, the CSS properties or API members present in the reduced input, the layout mode of the differing element). Findings with equal signatures form a group, and only the group's smallest input is filed.
3. **Triage:** each group gets an area label, a severity, an owner from the area's code owners, and an issue. Severity rules:

   | Severity | Findings |
   |---|---|
   | High | Platform-surface, probe and network-outcome differences; crashes |
   | Medium | Geometry differences above 1 px; event-order differences |
   | Low | Screenshot-only differences under twice the threshold |

   The issue holds the reduced input, both engines' outputs, the diff images and the record-and-replay trace.

### Usage
```sh
# Fuzz CSS layout for 30 minutes against a profile, reducing every finding
devicelab fuzz --area css-layout --profile linux-chrome-stable-1080p --minutes 30 --reduce

# Reproduce a finding locally in both engines
devicelab repro fz_01J0A7K2
```

### Performance
- Nightly: 8 hours of fuzzing per area across 32 cores.
- Reduction of a typical finding takes under 5 minutes.

### Acceptance criteria
- 100% of filed findings reproduce from their issue with `devicelab repro`.
- Fewer than 10% of filed issues are closed as duplicates.

## The capability matrix

### Expected behaviour
The capability matrix is generated from the applied reports and the evidence store. Its cells are every feature area × every profile × every engine configuration, each with its support level, mechanism and evidence. It is published on the dashboard and in the docs, so users see exactly what each profile gives them before they run it.

### Generation
1. Each nightly run produces applied reports for every profile and engine configuration.
2. The matrix builder merges them with the evidence store's current records. Each cell takes the status that its current evidence supports.
3. The builder writes three outputs:
   - `capability-matrix.json`, with a versioned schema;
   - per-profile HTML pages;
   - a docs page per feature area.

```json
{
  "schemaVersion": 2,
  "profile": "win11-chrome-stable-1080p",
  "engine": { "name": "lite", "realm": "pinned-v8", "gpu": "farm", "transport": "cronet" },
  "cells": {
    "webgl.limits": { "status": "exact", "mechanism": "data", "evidence": ["ev_..."] },
    "text.rasterization": { "status": "exact", "mechanism": "real-component", "evidence": ["ev_..."] },
    "automation.unawareness": { "status": "exact", "mechanism": "native-hook", "evidence": ["ev_..."] }
  }
}
```

### Usage
```sh
devicelab report win11-chrome-stable-1080p --engine lite --format table
devicelab report --matrix --area networking --format json > net-matrix.json
```

## CI automation

### Pipelines
devicelab's CI runs on GitHub Actions, with self-hosted runners for the reference host pool, the GPU hosts and the device farm.

```text
 pull request ──> [unit + rules + contract (both engines)] ─> [conformance smoke] ─> [parity subset] ─> gate
                    ~8 min                                     ~10 min              ~12 min
 merge queue ───> [WPT lite scope, 20 shards] [test262 per realm host] [netlab] [score delta] ─> gate
                    ~25 min                     ~8 min                   ~15 min
 nightly ───────> [full WPT both engines] [CTS] [reference suite, all profiles] [fuzzing 8 h]
                  [harvest] [real-device runs, every profile] [evidence renewal] ─> dashboard
 browser or OS release ─> [surface extraction] [harvest] [netlab expectations] [real devices] ─> data release
 weekly ────────> [ordinary-session baselines] [lab self-conformance] [flake re-evaluation]
```

### Schedules and gates
- **Every pull request:**
  - conformance, consistency and contract tests;
  - a fast parity subset: the 50 highest-signal reference pages, plus the probe on two profiles per engine.
- **Merge queue:**
  - the lite WPT scope and test262;
  - the netlab matrix;
  - the score delta against the main branch.
- **Nightly:**
  - full conformance in both engines, and the reference suite on every profile;
  - differential fuzzing and the harvest;
  - real-device comparisons for every profile on the device farm;
  - evidence renewal.
- **On every browser and OS release:** surface extraction, the harvest, netlab expectation recording and real-device runs, started immediately.
- **Gates:** a pull request fails when any of these hold:
  - any sub-score drops by more than 1 point, or the overall score by more than 0.5 points, with a significant McNemar result;
  - any contract test fails;
  - any automation-indicator check fails.
- **Nightly drops:** a drop in a nightly run opens an issue automatically, with the diff attached.
- **Traces:** record-and-replay traces from failing runs are attached to every parity and accuracy issue, so each one reproduces exactly.

### Hardware pools

| Pool | Used for | Size |
|---|---|---|
| GitHub-hosted runners (Linux, Windows, macOS) | Unit, contract and lite suites; netlab | Auto-scaled |
| Reference host pool (self-hosted) | Full mode on OS-matched hosts; the harvest; OS-dependent parity | Every OS × every GPU vendor × 2 hosts |
| GPU runners | Hardware-path graphics; CTS on host GPUs; render-farm checks | One per profile GPU |
| Device farm | Real-device captures and benchmarks | One device per profile |

### Budgets
- Pull requests: under 30 minutes of wall time at the 90th percentile.
- Merge queue: under 45 minutes.
- Nightly: completes within 8 hours, using about 2,000 core-hours plus GPU and device time. The dashboard tracks the cost of each run and each profile.

### Usage
- CI calls the same CLI commands as developers: `devicelab validate`, `devicelab parity` and `devicelab score --gate main`. Every job log prints the exact command, so any CI failure reproduces locally.

## Dashboards

### Views
- **Profile gallery:** every profile with its accuracy score, parity score, bar status and coverage.
- **Profile detail:**
  - scores over time with confidence bands, and the sub-scores;
  - the capability matrix;
  - open parity bugs;
  - the latest real-device captures.
- **Parity bar progress:** per profile and per condition, with the trend towards each threshold.
- **WPT heat map:** agreement per directory per profile.
- **Mismatch explorer:** every failing comparison, with:
  - side-by-side screenshots and diff images;
  - geometry overlays;
  - links to evidence and traces.
- **Fuzzing findings:** groups, severities, ages and owners.
- **Network matrix:** scenario × profile × engine outcomes, with ClientHello summaries.
- **Automation-indicator matrix:** indicators per browser, protocol and `sessionBehaviour`, with the ordinary-session behaviour results, and — on the launching side only — the `disclosure` setting of every detection-compatibility harness run.
- **Flake board:** quarantined tests and their stability history.
- **Cost:** compute, GPU and device time per pipeline.

### Technology
- `apps/dashboard` is a static site, generated from the result store on every nightly run.
- Drill-down queries run in the browser over the Parquet tables with DuckDB-Wasm. Every view is a permalink to a specific run.

### Usage
- Every CLI command that produces a result prints a dashboard permalink.
- Each profile page in the docs embeds the profile's dashboard card.

## Triage and filing reproductions
- **What becomes an issue:** every mismatch, fuzzing finding, flake and score drop.
- **What each issue holds:**
  - the area, the profile and the engine configuration;
  - the reduced input or reference page;
  - both outputs and the diff artefacts;
  - the evidence records and the record-and-replay trace;
  - a one-line `devicelab repro` command.
- **Usage:**
  ```sh
  devicelab repro <issue-or-finding-id>                   # fetch and replay in both engines
  devicelab repro <id> --engine lite --devtools           # attach DevTools to the lite replay
  devicelab reference add ./repro.html --from-issue <id>  # promote a fixed repro into the suite
  ```
- **After a fix:** findings with lasting value join the reference suite or the parity corpus (`reference/parity/`), so they stay fixed.

## Exit criteria
- **Publication:** every profile has a published accuracy score, parity score, capability matrix and full report on the dashboard, with coverage of at least 0.9 per area and confidence intervals.
- **Evidence:** every report entry marked exact links to current evidence.
- **v1.0 targets:** every target listed in "Engines, profiles and terms" is met.
- **Network:** every netlab scenario passes in full mode for every profile, and the lab passes its own self-conformance.
- **Automation unawareness:**
  - `navigator.webdriver` is false, with no other page-visible automation indicator, in 100% of window realms of every validated session;
  - the non-interference suite finds 0 page-visible differences beyond the profile's own values on every profile.
- **CI speed:** pull-request validation completes within 30 minutes at the 90th percentile.
