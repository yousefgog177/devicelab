# Profiles

> devicelab is not ready for use yet. The profile format, the parts and the rules still change without notice. This page follows the code on `main`; the design is in [plans/03](../plans/03-profiles-and-data.md) and [ADR 0002](adr/0002-profile-composition-model.md).

The commands below run from a checkout after `pnpm turbo run build --filter=@devicelab/cli`. `devicelab` stands for `node packages/cli/dist/bin.js`.

## What a profile is

A profile is one JSON document that describes a whole browser environment. Both engines (full mode and lite mode) read the same profile, and the [applied report](reports.md) says, per value, how faithfully a session delivered it.

| Section | What it holds |
|---|---|
| `browser` | name, version or channel, engine family, settings (languages, zoom, tracking prevention, ...), user agent |
| `os` | name, version, build, architecture |
| `cpu` | model, cores and threads, clocks, cache, `hardwareConcurrency`, optional enforcement (`enforceCores`) |
| `gpu` | PCI ids, WebGL and WebGPU values per backend, GPU decisions, video answers, `backend`, `powerPreference`, `formFactor` |
| `display` | resolution, scale factor, available area, colour depth, gamut, HDR, refresh rate, orientation |
| `memory` | `deviceMemoryGB`, `diskGB`, optional enforcement (`enforceGB`) |
| `locale`, `timezone`, `regional` | BCP 47 locale, IANA time zone; hour cycle, first day of the week, measurement system |
| `input` | touch points, pointer, hover, pen, keyboard layout |
| `fonts`, `theme` | installed font families and defaults; native theme, colour scheme, contrast, system colours |
| `network` | TLS bounds, HTTP/2 and QUIC, DNS map, proxy, shaping preset |
| `permissions`, `devices` | permission states; cameras, microphones, geolocation, sensors, battery |
| `performance` | CPU throttle (`none`, `calibrated` or a rate), clock, refresh rate, GPU clock |
| `automation` | protocol (`auto`, `cdp`, `bidi`, `safaridriver`) and related session settings |
| `description`, `tags`, `waive`, `reference` | free text, tags, [rule waivers](#waivers), and whether the profile serves as a reference (no inferred GPU values allowed) |

Every object in the schema is strict: an unknown key is a schema error (`EB_PROFILE_INVALID`, reason `SCHEMA`). The JSON Schemas are in [`packages/schema/json-schema/`](../packages/schema/json-schema/) (`profile.schema.json`, `part.schema.json`, `matrix.schema.json` and others); point `$schema` at them for editor completion.

A profile is not written in one piece. It is **composed** from reusable **parts**, one or more parent profiles, and the profile's own values.

## Files

| Path | Contents |
|---|---|
| `profiles/parts/<kind>/<id>.json` | Core parts. Kinds: `browser`, `os`, `cpu`, `gpu`, `display`, `fonts`, `theme`, `network` |
| `profiles/parts/devices/<kind>/<id>.json` | Device parts: `camera`, `mic`, `speaker`, `gamepad`, `usb`, `hid`, `bluetooth`, `xr` (none exist yet) |
| `profiles/composed/**/<id>.json` | Profiles, base profiles included. The file name is the id |
| `profiles/matrices/<name>.json` | Matrices. `*.pruned.json` files are skipped |

Ids are 3 to 120 characters of `a-z`, `0-9` and `-`. `--profiles-dir <dir>` (or `profilesDir` in `devicelab.config.*`) points the CLI at another repository.

Profiles named `example-*` and parts with `"meta": { "status": "example" }` are hand-written for tests and documentation. Their values are not from the data pipeline.

## Parts

A part is one reusable piece of hardware or software:

```json
{
  "$schema": "../../../packages/schema/json-schema/part.schema.json",
  "kind": "display",
  "id": "1440p-125pct",
  "version": 1,
  "data": { "width": 2560, "height": 1440, "scaleFactor": 1.25, "colorDepth": 24, "...": "..." },
  "provenance": { "data": { "record": "example:hand-written", "note": "example values; no source record" } },
  "meta": { "status": "example" }
}
```

- `data` has the shape of the profile section of the same name.
- `version` is an integer that goes up on every content change. Resolved profiles and reports record which version a session used (`display/1440p-125pct v1`).
- `provenance` maps paths under `data` to the record each value came from (see [Provenance](#provenance-labels-and-confidence)).
- `meta.status` is `example`, `draft`, `preview` or `reviewed`.
- GPU parts are generated from the GPU dataset (`research/gpu-dataset/`). Every provenance entry of a GPU part carries a dataset label.

```bash
devicelab part show display/1440p-125pct            # every value with its source
devicelab part show gpu/nvidia-rtx-5080 --only pci  # one subtree; the header counts labels (151 inferred · 21 public)
devicelab part where-used cpu/intel-core-i7-1165g7  # profiles and matrices that use the part
```

## Composition

### extends, refs and the profile's own values

A profile file is a **layer**: every key is optional, and it adds these file-only keys:

| Key | Meaning |
|---|---|
| `id` | The profile id; must match the file name |
| `extends` | A parent profile id, or a non-empty array of ids |
| `schemaVersion` | Profile format version (current: 1). Older versions are migrated on load; newer ones are rejected |
| `provenance` | Dotted profile path -> where a value written in this file came from |
| `$schema` | JSON Schema path, for editors |

A section with a `ref` mounts a part: `"gpu": { "ref": "gpu/nvidia-rtx-5080", "backend": "d3d11" }` takes the part's `data` and puts the other keys over it. Sections that take a `ref`: `browser`, `os`, `cpu`, `gpu`, `display`, `fonts`, `theme`, `network`. Device lists (`devices.cameras` and so on) and `gpu.secondary` name parts as plain strings; they are checked to exist but not merged.

### Resolution order

`resolveProfile()` in `@devicelab/profiles` builds the profile in this order, lowest precedence first:

| Layer | Source |
|---|---|
| `part` | The data of each mounted part |
| `extends` | Parent profiles, furthest ancestor first |
| `profile` | The profile file itself |
| `matrix` | A matrix combination (only for matrix-generated profiles) |
| `override` | `launch(profile, { overrides })`, or `devicelab launch --set path=value` |
| `runtime` | Runtime updates (see [Runtime changes](#runtime-changes)) |

After the merge, **defaults** and **derived values** fill keys that are still missing (shown as `devicelab defaults` and `derived by the resolver` in `profile show --sources`). Derived values: `browser.channel` from `browser.version`; `browser.settings.languages`, `spellcheckLanguages` and `input.keyboardLayout` from `locale`; `os.arch` from `cpu.arch`; `cpu.hardwareConcurrency` from `cpu.threads`; `display.orientation`, `performance.refreshRate` and `theme.contrastTheme`. Defaults never create a `gpu`, `display` or `fonts` section.

Then the result is validated against the schema, the [rules](#the-rules-engine) run, and the resolved profile is frozen.

Details that matter when writing profiles:

- **The highest layer that names a `ref` wins**, and the part's data always sits at the bottom. Changing `gpu.ref` in a child swaps the whole part: no value of the parent's part survives, but values a profile sets explicitly still apply over the new part.
- **Multiple parents** are walked depth-first, left to right, ancestors first. With `extends: ["a", "b"]` where `b` extends `c`, the order is `a, c, b, self`, so `c` overrides `a`. Keep multi-parent profiles to disjoint sections.
- At most 8 ancestor levels; a cycle throws `PROFILE_CYCLE`, a missing parent `PROFILE_NOT_FOUND`, a missing part `PART_NOT_FOUND`, a part of the wrong kind `REF_KIND`.

### Merge rules

| Value in the higher layer | Result |
|---|---|
| Object over object | Deep merge, key by key |
| Scalar | Replaces the lower value |
| Array | Replaces the lower array |
| `{ "$append": [...] }` | Appends to the lower array (or creates it) |
| `{ "$remove": [...] }` | Removes the items deep-equal to a listed item |
| `{ "$replace": true, ... }` | Replaces the lower object with the remaining keys |
| `null` | Deletes the key, so a default or derived value can fill it |

`$append` and `$remove` must be the only key of their object. `$replace` is not allowed at the top level of a layer or in maps keyed by backend (such as `gpu.webgl2`).

Example: the base profile has `"tags": ["example", "windows"]`; a child with `"tags": { "$append": ["desktop"] }` resolves to `["example", "windows", "desktop"]`, and a child with `"tags": ["desktop"]` resolves to `["desktop"]`.

### Overrides

Overrides are a layer like any other: they are checked against the schema and the rules, and a rule error stops the launch with `EB_RULE_VIOLATION`.

```ts
const env = await launch('example-win11-edge-rtx5070ti-1440p', { overrides: { timezone: 'Asia/Tokyo' } });
```

```bash
devicelab launch example-win11-edge-rtx5070ti-1440p --engine lite --dry-run --set theme.colorScheme=dark --set timezone=Asia/Tokyo
```

### Runtime changes

`applyRuntimeUpdate()` in `@devicelab/profiles` recomposes a profile with a patch as a new `runtime` layer and returns the changed fields. A patch may write only these fields: `theme.colorScheme`, `theme.contrast`, `theme.reducedMotion`, `theme.forcedColors`, `display.viewport`, `display.orientation`, `display.screens`, `browser.settings.zoom`, `browser.settings.languages`, `network.shaping`, `timezone`, `permissions`, `devices.cameras`, `devices.microphones`, `devices.geolocation`, `devices.sensors`, `devices.battery`, `input.touch`. Hardware identity cannot change during a session.

**Not implemented yet:** the session side. Neither engine has `env.update()`, so a running session cannot apply a runtime change.

## Provenance labels and confidence

Every value can say where it came from. Entries live in the `provenance` map of a part (keyed `data.*`) or of a profile (keyed by dotted profile paths). A path without its own entry inherits the entry of its nearest ancestor.

There are two kinds of entry:

**Labelled entries** carry a dataset label and a confidence:

| Label | Meaning | Extra requirements |
|---|---|---|
| `measured` | Captured on real hardware | A capture record; `provenance.measured-has-capture` checks for its metadata |
| `public` | From a public source: vendor specifications, browser source code, curated datasets | - |
| `inferred` | Predicted from other data, never captured | `method` (an inference rule id such as `R-BROWSER-CONST`), `status` (`unverified`, `needs-probe`, `needs-device` or `blocked-licence`), confidence at most 0.9 |

Confidence is `{ "band", "score", "basis" }`. The band follows the score: `high` is 0.8 to 1, `medium` 0.5 to below 0.8, `low` below 0.5. An entry may also carry `field` (the dataset field), `validFor` (browsers, OS and backends the value is known to hold for) and `note`.

```json
"data.identity.webgl.chromium.d3d11.renderer": {
  "provenance": "inferred",
  "method": "R-BROWSER-CONST",
  "status": "unverified",
  "confidence": { "band": "high", "score": 0.9, "basis": "R-BROWSER-CONST default: value fixed by the Chromium build ..." },
  "record": "research/gpu-dataset/records/intel-gen12lp-inferred.json#gpurec-intel-iris-xe-tgl-gt2-inferred-win11",
  "validFor": { "backend": ["d3d11"], "browsers": ["chrome-159", "edge-159"], "os": ["windows-11"] }
}
```

**Record-only entries** name a record and nothing else (`{ "record": "...", "note": "..." }`). They are for hand-written values and data that is not labelled yet.

A label never changes in place: a better source means a new record and a new part `version`.

### How labels reach the report

Each report entry has a `basis`: the label of the labelled entry that applies to the value (`measured`, `public`, `inferred`), `authored` for a value written without a labelled record (hand-written values, defaults, derived values), or `none`. A value with basis `inferred` always gets `fidelity: predicted` in the report, even when the session delivered it exactly. See [reports.md](reports.md#the-applied-report).

### Seeing provenance

```bash
devicelab profile show win11-26200-edge-rtx5080-1440p --sources --only gpu
```

```text
  gpu.ref              "gpu/nvidia-rtx-5080"  profile win11-26200-edge-rtx5080-1440p
  gpu.backend          "d3d11"                profile win11-26200-edge-rtx5080-1440p
  gpu.powerPreference  "default"              devicelab defaults (plans/03 section 1)
  gpu.pci              {2 keys}               part gpu/nvidia-rtx-5080 v4, public 0.9
  gpu.identity         {1 keys}               part gpu/nvidia-rtx-5080 v4
```

- `--sources` adds the top source of each value, with the label and score when there is one. Objects are collapsed to `{N keys}`; use `--only <path>` or `--depth <n>` to open them.
- `devicelab profile resolve <id> --provenance` prints the whole resolution as JSON: value, provenance chains, sources, parts and layers.
- In code, `provenanceAt(resolved, path)` returns the chain and `formatChain()` renders it as `profile x <- part gpu/y v1 (data.webgl2.d3d11, measured 0.9)`. Chains name files and paths, not line numbers.

## Matrices

A matrix expands one base profile into many:

```json
{
  "$schema": "../../packages/schema/json-schema/matrix.schema.json",
  "matrix": "example-win11-chromium-gpus",
  "base": "example-win11-chromium-base",
  "axes": {
    "browser.ref": ["browser/chrome", "browser/edge"],
    "gpu.ref": ["gpu/nvidia-rtx-5060-ti", "gpu/nvidia-rtx-5070", "gpu/nvidia-rtx-5070-ti", "gpu/nvidia-rtx-5080"],
    "display.ref": ["display/1080p-100pct", "display/1440p-125pct"]
  },
  "exclude": [{ "browser.ref": "browser/edge", "display.ref": "display/1080p-100pct" }],
  "include": [
    { "browser.ref": "browser/chrome", "gpu.ref": "gpu/nvidia-rtx-5080", "display.ref": "display/1440p-125pct", "network.shaping.preset": "4g" }
  ],
  "idTemplate": "example-win11-{browser.ref|basename}-{gpu.ref|basename}-{display.ref|basename}-{network.shaping.preset}"
}
```

| Key | Meaning |
|---|---|
| `axes` | Dotted profile path -> values. Each combination becomes a `matrix` layer above the base profile |
| `exclude` | Combinations to drop: an entry matches when all its keys are equal |
| `include` | Extra combinations, added after exclusion and sampling. They may leave axes out |
| `idTemplate` | The id of each generated profile. Placeholders: `{path}`, `{path\|basename}`, `{path\|lower}`; a missing value renders as `none`. Two combinations with the same id are an error |
| `sample` | Optional `{ "strategy": "pairwise", "seed": 7 }`: keep a subset that covers every pair of axis values |

Every combination runs through the rules. A combination with an `error` finding is **pruned**: dropped and listed with its findings.

```bash
devicelab profile matrix example-win11-chromium-gpus
# matrix example-win11-chromium-gpus (base example-win11-chromium-base): 13 generated, 13 kept, 0 pruned
devicelab profile matrix example-win11-chromium-gpus --sample pairwise --seed 7 --out <dir> --dry-run
```

Without `--out` nothing is written. With `--out <dir>` the command writes one profile file per kept combination (`extends` the base, plus the matrix values) and `<matrix>.pruned.json`.

## The rules engine

`@devicelab/rules` checks that a resolved profile's values agree with each other and with the research data: for example, that a GPU's ANGLE backend exists on the profile's OS, or that the screen size follows from the resolution and the scale factor. Rules run on every resolution: `profile check`, `profile show`, matrices, `launch()` and overrides.

| Severity | Effect |
|---|---|
| `error` | The profile is rejected: `launch()` throws `EB_RULE_VIOLATION`, `profile check` exits 1, a matrix prunes the combination |
| `warning` | Allowed. Shown by `profile check` and listed in the report's `profile.findings` |
| `info` | Allowed. Counted only |

### Reading findings

```bash
devicelab profile check example-win11-edge-rtx5070ti-1440p
```

```text
example-win11-edge-rtx5070ti-1440p: ok
  ✔ 11 rules passed   ⚠ 2 warnings
  ⚠ provenance.measured-context-matches  101 values (gpu.decisions.d3d11.driverBugWorkarounds, …): measured in edge-159.0.4402.78, not edge-159.0.4402.72; report it as predicted
  ⚠ provenance.measured-context-matches  101 values (gpu.decisions.d3d11.driverBugWorkarounds, …): measured on windows-11-26300, not windows-11-26100; report it as predicted
```

- The first line is `ok` or `failed` (failed means at least one unwaived error).
- The summary counts the rules that ran and found nothing, then warnings, errors and waived findings. Rules that do not apply to the profile (for example the Brave rules on an Edge profile) are not counted here.
- Each finding is `<symbol> <rule id>  <message>`: `✖` error, `⚠` warning, `-` waived.
- `--json` gives the full result: `ok`, the counts (`passed`, `errors`, `warnings`, `infos`, `notApplicable`), and `violations`, each with `rule`, `category`, `severity`, `message`, `paths` (the offending profile paths), `cites` (spec URLs and data files) and, when the rule has one, `fix` (paths and values that would satisfy it).
- `--rules <id,id>` runs only the named rules.

### Waivers

A profile can waive a rule it breaks on purpose: `"waive": [{ "rule": "display.viewport-within-avail", "reason": "kiosk layout" }]`. Waived findings do not fail the check; they are listed with the reason.

### The rules

72 rules today, from `builtinRules` in [`packages/rules/src/rules/`](../packages/rules/src/rules/). Each cites a spec or a data source. [`packages/rules/RULES.md`](../packages/rules/RULES.md) maps them to the rules plans/03 names, with the ones not built yet and why.

| Rule | Severity | Checks |
|---|---|---|
| `auto.protocol-supported` | error | The automation protocol drives the browser: `cdp` for Chromium browsers, `safaridriver` for Safari, `bidi` for Chromium browsers and Firefox |
| `auto.signature-agent-https` | error | `agentSignature.signatureAgent` is an absolute `https:` URL with a host (Web Bot Auth `Signature-Agent`) |
| `browser.alias-resolved` | warning | After resolution no channel alias remains in `browser.version` (aliases resolve to the pinned version; unpinned ones stay and warn) |
| `browser.brand-in-client-hints` | error | A profile-given UA-CH brand list carries the browser's own product brand |
| `browser.brave-chromium-milestone` | warning | A Brave profile names the Chromium version it is built on (`browser.engine.chromium`) |
| `browser.channel-matches-version` | error | The channel is the one the version names: its alias, or the channel research pins that exact version on |
| `browser.engine-versions-consistent` | error | `browser.engine` ICU, CLDR and tzdata versions are the ones that browser release ships |
| `browser.family-matches-name` | error | The engine family a browser part declares is the browser's own |
| `browser.no-client-hints` | error | A browser without UA Client Hints (Firefox, Safari) has no `browser.userAgent.clientHints` |
| `browser.ua-string-product` | error | A profile-given UA string carries the product token of the browser's engine family |
| `dev.api-exists` | error | A device is attached only when the browser version exposes the API pages reach it through |
| `dev.battery-api` | error | A battery is given only to a browser version with `navigator.getBattery()`, and its charging times follow the Battery Status spec |
| `display.avail-lt-full` | error | The available area is smaller than the full area on desktop OSes with a taskbar or dock |
| `display.gamut-hdr` | error | Gamut, HDR and colour depth agree with each other and with the display part |
| `display.orientation-matches-size` | error | The orientation type matches the screen size |
| `display.scale-offered` | error | The scale factor is one the OS offers |
| `display.screens-layout` | error | A screen list has at most one primary screen, and each screen's available area lies inside the screen |
| `display.size-matches-scale` | error | Screen size in CSS px and `devicePixelRatio` follow from the resolution, scale factor and zoom |
| `display.viewport-within-avail` | error | The viewport fits in the available screen area |
| `fonts.default-generic-known` | error | The engine family's default generic has a family list in `fonts.generics` |
| `fonts.defaults-installed` | warning | Every default family list names at least one installed family |
| `fonts.match-os` | error | The font set is the one of the profile's OS build |
| `gpu.backend-for-os` | error | The ANGLE backend exists on that OS for that browser |
| `gpu.dual-gpu-required` | error | `powerPreference: high-performance` comes with a discrete GPU or a dual-GPU device |
| `gpu.hw-decode-matches` | warning | Hardware-decode codecs match the GPU |
| `gpu.renderer-format` | error | The renderer string follows the browser's and backend's format |
| `gpu.webgl-limits-match` | error | WebGL limits and extensions match the GPU part for that backend |
| `gpu.webgpu-tier` | error | WebGPU limits match the GPU and the browser version's tiers |
| `hw.arch-matches-cpu` | error | OS architecture runs on the CPU; UA-CH architecture, bitness and wow64 match the OS |
| `hw.concurrency-within-threads` | error | `hardwareConcurrency` is at most the CPU's logical threads, within per-browser clamps |
| `hw.device-memory-reported` | error | `deviceMemory` is a value the browser version reports (rounded, clamped) |
| `hw.hybrid-sum` | error | Performance plus efficiency cores equal the core count; threads follow SMT per core type |
| `identity.ch-brands-match` | error | UA-CH brand versions match the browser's Chromium milestone, and the GREASE brand is the one that milestone generates |
| `identity.ua-matches-reduction` | error | A Chromium UA string follows UA reduction: the frozen platform token and `Chrome/<major>.0.0.0` (Edge also `Edg/<major>.0.0.0`) |
| `input.layout-known` | warning | The keyboard layout is one research has a key map for on the profile's OS |
| `input.pointer-hover-agree` | error | Without a pointing device (`pointer: none`) nothing can hover (`hover: false`) |
| `locale.languages-agree` | warning | The first of `browser.settings.languages` (`navigator.language`, the first `Accept-Language` entry) is the locale |
| `locale.regional-consistent` | error | `regional` agrees with the `-u-hc-`, `-u-fw-` and `-u-ms-` keywords the locale tag carries |
| `net.dns-map-valid` | error | `dns.map` maps host names to IPv4 or IPv6 address literals |
| `net.doh-template` | error | A DNS-over-HTTPS resolver template is an `https:` URI template |
| `net.ech-needs-https-records` | warning | ECH on with `dns.httpsRecords: false` leaves the browser without an ECH configuration |
| `net.ech-supported` | error | ECH is a setting in that browser version |
| `net.force-quic-https` | error | `forceQuicOn` entries are host and port pairs with a valid port, and QUIC is not turned off at the same time |
| `net.knob-exists` | error | HTTP/2 and QUIC knobs differ from the browser default only where the browser has a mechanism for them |
| `net.pq-supported` | error | Post-quantum key agreement is a setting in that browser version |
| `net.suites-configurable` | error | Every cipher suite to disable is one the browser lets a user disable (Firefox: a `security.ssl3.*` preference) |
| `net.tls-min-le-max` | error | `minVersion` <= `maxVersion` |
| `net.tls-version-supported` | error | The browser version can be set to the chosen TLS versions |
| `net.treat-as-secure-format` | error | Every `treatAsSecure` entry is a serialised origin (scheme, host and optional port; no path) |
| `os.distribution-linux-only` | error | `os.distribution` (Ubuntu, Fedora, Debian) is given only for Linux |
| `perf.gpu-lock-vendor` | error | `gpuClock: locked` needs a GPU whose vendor has a clock-locking tool (NVIDIA, AMD) |
| `perf.refresh-matches-display` | error | `performance.refreshRate` is the display's refresh rate: rendering opportunities follow the display |
| `perm.api-exists` | error | A permission is set only when the browser version's Permissions API knows its name |
| `perm.name-known` | error | Every permission name is a Permissions Registry name or one a browser recognises |
| `provenance.inferred-low-confidence` | warning | An inferred value has a confidence of at least 0.5 |
| `provenance.inferred-not-measured` | error | An inferred value is labelled inferred, names its inference rule and stays at or below 0.9 |
| `provenance.measured-context-matches` | warning | A measured value was captured in the browser, OS and backend the profile describes |
| `provenance.measured-has-capture` | error | A measured value carries its capture metadata |
| `provenance.reference-no-inferred-gpu` | error | A profile used as a reference contains no inferred GPU value |
| `settings.autoplay-supported` | error | An autoplay policy other than `default` is set only where the browser has a mechanism for it |
| `settings.gpc-supported` | error | Global Privacy Control is on only in a browser version that exposes `navigator.globalPrivacyControl` |
| `settings.saver-supported` | error | Energy saver and memory saver are turned on only where the browser has a mechanism for them |
| `settings.shields-brave-only` | error | Shields settings appear only in Brave profiles |
| `settings.shields-level-known` | error | Shields levels are ones the Brave version offers |
| `settings.shields-strict-hidden` | warning | Strict fingerprinting protection takes effect in the Brave version |
| `settings.tpc-supported` | error | A third-party cookie mode other than `default` is set only where the browser has a mechanism for it |
| `settings.tracking-prevention-browser` | error | The tracking-prevention value is one of the profile's own browser's levels |
| `theme.color-scheme-valid` | error | `theme.colorScheme` is `light` or `dark`, with a harvested system-colour set when any is given |
| `theme.forced-colors-os` | error | `theme.contrastTheme` needs Windows and `forcedColors: active` |
| `theme.match-family` | error | The native theme is the one of the browser's engine family |
| `theme.match-os` | error | The native theme is the one of the profile's OS and OS version |
| `theme.match-os-build` | warning | The native theme was harvested on the profile's OS build |

The two `provenance.*` warnings are common on today's profiles: most GPU values were measured on one host (Windows 11 build 26300, Edge 159) or are inferred at low confidence. They mean "this value is a prediction for this profile", and the report shows it as `fidelity: predicted`.

## Writing a new profile from existing parts

1. **Pick a base.** Base profiles (`win11-26100-chromium-base`, `win11-26200-chromium-base`, `ubuntu-24-04-chromium-base`, ...) set the OS, fonts, theme, browser, locale and time zone, and no hardware.
2. **Pick parts.** List them with `ls profiles/parts/*/` and read one with `devicelab part show <kind/id>`. Check the part's `meta.label` and provenance counts: an inferred GPU part gives predicted values.
3. **Write the file** in `profiles/composed/<id>.json` with the same `id`. Mount parts with `ref`, set what differs, and add a `provenance` entry for each value you write by hand that has a source.
4. **Set what the rules need to decide.** Some rules only apply when a value is present. For example, `gpu.dual-gpu-required` only checks an integrated GPU when the profile or part gives `gpu.formFactor`.
5. **Check it:** `devicelab profile check <id|file>` must say `ok` (exit 0). Then look at the result with `devicelab profile show <id> --sources`.
6. **Try it:** `devicelab launch <id> --dry-run` shows the full-mode plan and the planned report; `devicelab launch <id> --engine lite` opens a lite session and reads the values back.

### Worked example

An Edge laptop with an Intel Core i7-1165G7 and Iris Xe graphics, German locale, dark mode. The file is [`docs/examples/example-win11-edge-iris-xe-1080p-de-dark.json`](examples/example-win11-edge-iris-xe-1080p-de-dark.json):

```json
{
  "$schema": "../../packages/schema/json-schema/profile.schema.json",
  "id": "example-win11-edge-iris-xe-1080p-de-dark",
  "extends": "win11-26200-chromium-base",
  "description": "EXAMPLE profile from docs/profiles.md: ...",
  "tags": ["windows", "desktop", "example", "intel-laptop", "gpu-inferred"],
  "browser": { "ref": "browser/edge" },
  "cpu": { "ref": "cpu/intel-core-i7-1165g7" },
  "gpu": { "ref": "gpu/intel-iris-xe-tgl-gt2", "backend": "d3d11", "formFactor": "integrated" },
  "display": { "ref": "display/1080p-100pct-generated" },
  "locale": "de-DE",
  "timezone": "Europe/Berlin",
  "theme": { "colorScheme": "dark" },
  "provenance": {
    "gpu.backend": {
      "record": "profiles/parts/gpu/intel-iris-xe-tgl-gt2.json#meta.context.backends",
      "note": "d3d11 (ANGLE) is the only backend the GPU part has WebGL data for"
    }
  }
}
```

What each line does:

- `extends` takes Windows 11 build 26200 with its fonts and Chromium theme parts, Chrome, en-US and New York from the base.
- `browser.ref` swaps Chrome for Edge. `cpu`, `gpu` and `display` mount parts the base does not have.
- `tags` is a plain array, so it replaces the base's `["windows", "base"]` instead of adding to it.
- `locale` and `timezone` replace the base's values. `browser.settings.languages` is derived from the new locale (`["de-DE"]`), and `cpu.hardwareConcurrency` from the CPU part's 8 threads.
- `theme.colorScheme` is merged into the theme part's data; the part's other theme values stay.

Check it:

```bash
devicelab profile check docs/examples/example-win11-edge-iris-xe-1080p-de-dark.json
```

```text
example-win11-edge-iris-xe-1080p-de-dark: ok
  ✔ 15 rules passed   ⚠ 2 warnings
  ⚠ provenance.inferred-low-confidence  83 values (gpu.webgl.d3d11.ALIASED_LINE_WIDTH_RANGE, …): inferred with confidence 0.4, below 0.5: reported as predicted, treat it as a weak guess (phase0-plan.md §3.3, §8.1; docs/OWNER-QUESTIONS.md item 5)
  ⚠ provenance.inferred-low-confidence  14 values (gpu.webgpu.chromium.limits.maxBindGroups, …): inferred with confidence 0.45, below 0.5: reported as predicted, treat it as a weak guess (phase0-plan.md §3.3, §8.1; docs/OWNER-QUESTIONS.md item 5)
```

The profile passes. The warnings say that the Iris Xe WebGL and WebGPU limits are low-confidence predictions: no capture of that GPU exists.

Now break a rule. Add `"powerPreference": "high-performance"` to the `gpu` section and check again:

```text
example-win11-edge-iris-xe-1080p-de-dark: failed
  ✔ 15 rules passed   ⚠ 2 warnings   ✖ 1 error
  ✖ gpu.dual-gpu-required  powerPreference is high-performance but gpu/intel-iris-xe-tgl-gt2 is integrated and there is no secondary GPU
  ...
```

The command exits 1. `--json` shows the rule's suggested fix, `{ "gpu.powerPreference": "default" }`, and the paths it read, `gpu.powerPreference` and `gpu.ref`.

To keep a profile in the repository, put it under `profiles/composed/`; then every command takes its id instead of the file path.

## Not implemented yet

| Planned (plans/03) | State on `main` |
|---|---|
| `devicelab profile lint`, `--fix`, `--all` | `profile check` exists; rules carry a `fix`, but nothing applies it |
| `devicelab rules list`, `rules explain` | Not implemented; the rule list is `builtinRules` in `@devicelab/rules` |
| `devicelab profile new`, `profile diff`, `profile export`, `part new` | Not implemented |
| About 80 rules at M1, more than 150 at v1.0 | 43 rules. Not yet written: browser existence per OS, UA reduction, client-hint versions, time-zone data, network knob existence, devices, permissions, input, performance and automation rules, among others |
| `env.update()` runtime changes in sessions | Composition only (`applyRuntimeUpdate()`) |
| Resolver-side `browser.userAgent`, `display.viewport`, `gpu.backend` defaults, zoom snapping | Left to the engines (ADR 0002 "What resolution does not finish"). Channel aliases (`stable`, `beta`, `esr`) are resolved to the pinned version, with provenance pointing at `research/pins.json` |
| Line numbers in provenance | Files and paths only |
| Device parts (cameras, gamepads, ...) and network parts | The kinds exist in the schema; no part files yet |
