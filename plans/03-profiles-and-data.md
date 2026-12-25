# Sub-plan 3: Profiles and data

## Goal
A schema that describes any target environment, from hardware to browser settings to network and automation behaviour; a composition model that builds hundreds of profiles from a small set of reusable parts; a rules engine that keeps every profile consistent; and data and harvest pipelines that fill profiles with sourced, cross-checked and harvested values, each traceable to where it came from.

## Overview
```text
  research records ───┐                      ┌──▶ profiles/parts/<kind>/<id>.json ──┐
  harvest records ────┼─▶ data pipeline ─────┤                                      │
  surface collectors ─┘   (normalise,        └──▶ surface/<browser>/<version>/      │
                           cross-check,                                             ▼
                           review)                         profiles/composed/*.json, matrices/*.json
                                                                                    │
                                                                   resolver (extends, refs, merge)
                                                                                    │
                                                                           rules engine (@devicelab/rules)
                                                                                    │
                                                         resolved profile + provenance map
                                                                                    │
                                                        launch(): full engine / lite engine
```

| Package | Role |
|---|---|
| `@devicelab/schema` | Zod schema for profiles, parts and matrices; exported JSON Schema for editors and other languages |
| `@devicelab/profiles` | Parts, composed profiles, matrices, the resolver |
| `@devicelab/rules` | Consistency rules and the rule runner |
| `@devicelab/surface` | Platform surface data per browser version |
| `@devicelab/data-pipeline` | Source registry, collectors, normalisation, cross-check, review queue |
| `@devicelab/harvest` | The harvest probe and its collectors, run in full mode on OS-matched reference hosts |

---

## 1. The profile

### Example
```json
{
  "id": "win11-edge-stable-rtx3060-1440p",
  "extends": "win11-chromium-base",
  "description": "Windows 11 laptop, Edge stable, RTX 3060 Laptop, 1440p at 125%",
  "tags": ["desktop", "windows", "m1"],
  "browser": {
    "name": "edge", "version": "stable", "channel": "stable",
    "settings": {
      "thirdPartyCookies": "default", "trackingPrevention": "balanced",
      "zoom": 1.0, "autoplay": "default", "languages": ["en-US", "en"]
    }
  },
  "os": { "name": "windows", "version": "11", "build": "26100", "arch": "x64" },
  "cpu": { "ref": "cpu/intel-core-i7-12700h" },
  "gpu": { "ref": "gpu/nvidia-rtx-3060-laptop", "backend": "d3d11", "powerPreference": "high-performance" },
  "display": { "ref": "display/1440p-125pct", "screens": 1 },
  "memory": { "deviceMemoryGB": 8, "enforceGB": 16 },
  "locale": "en-US",
  "timezone": "Europe/Berlin",
  "input": { "touch": false, "pointer": "fine", "hover": true, "keyboardLayout": "en-US" },
  "fonts": { "ref": "fonts/windows-11-26100" },
  "theme": { "ref": "theme/windows-11-chromium", "colorScheme": "light", "contrast": "no-preference", "reducedMotion": false },
  "network": { "ref": "network/default", "shaping": { "preset": "cable" } },
  "permissions": { "geolocation": "prompt", "notifications": "denied", "camera": "granted" },
  "devices": { "cameras": ["camera/integrated-hd"], "microphones": ["mic/array"], "authenticators": [] },
  "performance": { "cpuThrottle": "calibrated", "clock": "real" },
  "automation": {
    "protocol": "auto",
    "sessionBehaviour": "ordinary",
    "variations": "seed",
    "variationsSeed": "seeds/chrome-131-stable.json",
    "agentSignature": { "enabled": false, "keyRef": "keys/devicelab-ci.jwk", "signatureAgent": "https://ci.example.test/.well-known/http-message-signatures-directory" }
  },
  "sources": ["sources/2027-01-cpu-intel.json", "sources/2027-01-gpuinfo.json"]
}
```

### How the schema tables read
Each section lists every key:
- **Type and allowed values:** what the Zod schema accepts.
- **Default:** what the resolver fills in when the key is absent after `extends` and parts are applied.
- **Source:** where the value comes from: a part, a research record, a harvest record, or the user.
- **Applied by:** the mechanism that delivers the value. Full mode lists the mechanism per browser family (Chromium, Firefox, Safari); lite mode lists the lite component.
- **Rules:** the rule IDs that check it (section 6).

### 1.1 Top level
| Key | Type | Allowed values | Default | Source | Applied by | Rules |
|---|---|---|---|---|---|---|
| `id` | string | `[a-z0-9-]{3,120}`, unique in the repository | required | user | report, file names | `meta.id-unique` |
| `extends` | string \| string[] | IDs of other profiles | none | user | resolver | `meta.extends-exists`, `meta.extends-acyclic` |
| `description` | string | free text | none | user | docs, gallery | — |
| `tags` | string[] | free tags | `[]` | user | `devicelab profile list --tag` | — |
| `sources` | string[] | paths under `profiles/sources/` | `[]` | data pipeline | report provenance | `meta.sources-exist` |
| `schemaVersion` | integer | supported schema versions | current | resolver | automatic migration on load | `meta.schema-version` |

### 1.2 `browser`
| Key | Type | Allowed values | Default | Source | Applied by (full / lite) | Rules |
|---|---|---|---|---|---|---|
| `name` | enum | `chrome`, `chromium`, `edge`, `brave`, `firefox`, `safari`, `samsung-internet`, `devicelab-chromium` | required | user | browser acquisition / surface, realm host and network stack for the family | `browser.exists-for-os` |
| `version` | string | exact (`132.0.6834.83`), major (`132`), or channel alias (`stable`, `stable-1`, `beta`, `dev`, `canary`, `esr`) | `stable` | the release watcher resolves aliases at resolve time | version pinning / surface version | `browser.version-exists`, `browser.alias-resolved` |
| `channel` | enum | `stable`, `beta`, `dev`, `canary`, `esr`, `tp` | from `version` | release data | acquisition / surface | `browser.channel-matches-version` |
| `settings` | object | section 1.2.1 | per-browser defaults | user, browser-difference research | preferences, policies, switches / lite behaviour | `settings.*` |
| `userAgent` | object | `{ string, clientHints }` | generated from browser version, OS and CPU by the browser's own reduction and brand-list algorithm | extracted algorithm per version | Chromium: the devicelab Chromium build reads it natively; Firefox: `general.useragent.override`; Safari: the version's own UA / lite navigator and request headers | `identity.ua-matches-reduction`, `identity.ch-brands-match` |
| `surface` | string | `surface/<browser>/<version>` | derived | `@devicelab/surface` | probe check / lite bindings | `surface.matches-version` |
| `engine` | object | `{ v8, icu, cldr, tzdata, rootStore }` | derived from version | component version maps | report / realm host build and data loading | `browser.engine-versions-consistent` |

#### 1.2.1 `browser.settings`
| Key | Type | Allowed values | Default | Applied by (full / lite) | Rules |
|---|---|---|---|---|---|
| `thirdPartyCookies` | enum | `default`, `allow`, `block`, `block-in-incognito` | `default` | Chromium: `BlockThirdPartyCookies` policy; Firefox: `network.cookie.cookieBehavior`; Safari: the cross-site tracking setting in the session's OS user defaults / lite cookie layer | `settings.tpc-supported` |
| `trackingPrevention` | enum | Edge: `off`, `basic`, `balanced`, `strict`; Firefox: `standard`, `strict`, `custom`; Safari: `itp-default` | browser default | Edge: `TrackingPrevention` policy; Firefox: `browser.contentblocking.category`; Safari: Intelligent Tracking Prevention as shipped / lite tracker lists and storage rules | `settings.tracking-prevention-browser` |
| `shields` | object | `{ level, fingerprinting }` with the levels the Brave version offers | Brave default | Brave's Shields preferences in the session profile / lite farbling from Brave's published algorithm | `settings.shields-brave-only` |
| `zoom` | number | 0.25–5.0, snapped to the browser's zoom steps | 1.0 | Chromium: `partition.default_zoom_level` in `Preferences` (stored as a logarithm of the factor); Firefox: the default-zoom content preference in the session profile / lite layout scale | `settings.zoom-step` |
| `defaultFontSize`, `minimumFontSize` | integer | 6–72 | browser default (16, 0) | Chromium: `webkit.webprefs.default_font_size` and `minimum_font_size`; Firefox: `font.size.variable.*` and `font.minimum-size.*` / lite style | `settings.font-size-range` |
| `defaultEncoding` | string | WHATWG encoding labels | locale default | browser preference / lite parser | `settings.encoding-label` |
| `autoplay` | enum | `default`, `allow`, `block-audible`, `block-all` | `default` | Chromium: `--autoplay-policy`; Firefox: `media.autoplay.default` / lite media | `settings.autoplay-supported` |
| `popups` | enum | `block`, `allow` | `block` | Chromium: `DefaultPopupsSetting` policy; Firefox: `dom.disable_open_during_load` / lite `window.open` rules | — |
| `globalPrivacyControl` | boolean | | browser default | Firefox: `privacy.globalprivacycontrol.enabled`; Brave: on by default / lite `Sec-GPC` header and `navigator.globalPrivacyControl` | `settings.gpc-supported` |
| `doNotTrack` | boolean | | `false` | Chromium: `enable_do_not_track`; Firefox: `privacy.donottrackheader.enabled` / lite `DNT` header and `navigator.doNotTrack` | — |
| `languages` | string[] | BCP 47 tags | `[locale]` | Chromium: `intl.accept_languages`; Firefox: `intl.accept_languages` / lite `navigator.languages` and `Accept-Language` | `locale.languages-agree` |
| `spellcheckLanguages` | string[] | BCP 47 tags | `[locale]` | Chromium: `spellcheck.dictionaries`; Firefox: `spellchecker.dictionary` / lite list | — |
| `energySaver`, `memorySaver` | enum | `off`, `on`, `on-battery` | `off` | the browser's energy-saver and memory-saver preferences in the session profile / lite timer-throttling and tab-discard model | `settings.saver-supported` |

### 1.3 `os`
| Key | Type | Allowed values | Default | Source | Applied by (full / lite) | Rules |
|---|---|---|---|---|---|---|
| `name` | enum | `windows`, `macos`, `linux`, `chromeos`, `android`, `ios`, `ipados` | required | user | the grid places the session on a host of this OS / surface, theme, fonts | `os.browser-available` |
| `version` | string | marketing version (`11`, `14.5`, `24.04`) | required | user | host image / UA-CH `platformVersion` | `os.version-known` |
| `build` | string | OS build | latest known for `version` | OS research records | host image / UA-CH `platformVersion` | `os.build-matches-version` |
| `arch` | enum | `x64`, `arm64`, `x86`, `arm` | from CPU | `cpu` part | host architecture / UA-CH `architecture`, `bitness`, `wow64` | `hw.arch-matches-cpu` |
| `distribution` | string | Linux: `ubuntu`, `fedora`, `debian` | `ubuntu` | user | host image / font set and theme | `os.distribution-linux-only` |

### 1.4 `cpu`
| Key | Type | Allowed values | Default | Source | Applied by (full / lite) | Rules |
|---|---|---|---|---|---|---|
| `ref` | string | `cpu/<id>` | required | parts | — | `parts.ref-exists` |
| `hardwareConcurrency` | integer | 1–256 | `threads` of the part | part, user | Chromium: the devicelab Chromium build reads it natively; Firefox: `dom.maxHardwareConcurrency`; Safari: the host CPU of a matching grid host / lite navigator | `hw.concurrency-within-threads` |
| `enforceCores` | integer | 1–256 | `hardwareConcurrency` | user | cgroup `cpuset.cpus` (Linux), job-object affinity (Windows), a host with that core count (macOS) / realm worker-process pool size and affinity | `hw.enforce-cores-host` |
| `hybrid` | object | `{ performance: n, efficiency: n }` | from part | part | affinity to the host's performance and efficiency cores / same | `hw.hybrid-sum` |

Part fields (`profiles/parts/cpu/*.json`): vendor, model, cores, threads, base and boost clocks, cache sizes, architecture, instruction-set extensions, and benchmark scores (Speedometer 3, JetStream, MotionMark) with sources.

### 1.5 `gpu`
| Key | Type | Allowed values | Default | Source | Applied by (full / lite) | Rules |
|---|---|---|---|---|---|---|
| `ref` | string | `gpu/<id>` | required | parts | — | `parts.ref-exists` |
| `backend` | enum | `d3d11`, `d3d12`, `metal`, `vulkan`, `opengl`, `gles` | the browser's default for the OS | GPU research records | `--use-angle=<backend>` (Chromium) / ANGLE and Dawn on the same backend | `gpu.backend-for-os` |
| `powerPreference` | enum | `default`, `low-power`, `high-performance` | `default` | user | adapter selection on dual-GPU hosts / adapter choice in the render farm | `gpu.dual-gpu-required` |
| `secondary` | string | `gpu/<id>` for dual-GPU laptops | none | user | adapter list / same | `gpu.secondary-integrated` |

Part fields: PCI vendor and device IDs; driver versions; unmasked vendor and renderer strings per browser and backend; WebGL 1 and 2 parameters, extensions and shader precision formats per backend; WebGPU adapter info, limits (tiered per browser version), features and preferred canvas format; blocklist and workaround entries; hardware decode and encode capabilities; MSAA sample counts. Full mode and lite mode both render on a real GPU of this exact model: the grid places full sessions on a host with it, and lite sessions render on it in the render farm.

### 1.6 `display`
| Key | Type | Allowed values | Default | Source | Applied by (full / lite) | Rules |
|---|---|---|---|---|---|---|
| `ref` | string | `display/<id>` | required | parts | — | `parts.ref-exists` |
| `screens` | integer \| object[] | 1–8, or an explicit screen list with positions | 1 | part, user | the devicelab Chromium build's display enumeration reads the screen list natively / Window Management API | `display.screens-layout` |
| `viewport` | object | `{ width, height }` in CSS px | available area minus the browser's window chrome | part, harvest | Chromium: `Emulation.setDeviceMetricsOverride`; Firefox: BiDi `browsingContext.setViewport`; Safari: WebDriver Set Window Rect / lite viewport | `display.viewport-within-avail` |
| `orientation` | enum | `landscape-primary`, `portrait-primary`, `landscape-secondary`, `portrait-secondary` | from size | part | Chromium: `screenOrientation` in `setDeviceMetricsOverride`; Firefox: BiDi screen-orientation emulation / same | `display.orientation-matches-size` |

Part fields: resolution, scaling factor, available area per taskbar or dock layout, colour depth, gamut (`srgb`, `p3`, `rec2020`), HDR, refresh rate, orientation, multi-screen layouts.

### 1.7 `memory`
| Key | Type | Allowed values | Default | Applied by (full / lite) | Rules |
|---|---|---|---|---|---|
| `deviceMemoryGB` | number | 0.25, 0.5, 1, 2, 4, 8 (the Device Memory spec rounds to a power of two; Chromium caps at 8) | from device RAM | Chromium: the devicelab Chromium build reads it natively / lite navigator | `hw.device-memory-reported` |
| `enforceGB` | number | 0.5–512 | device RAM | cgroup `memory.max` (Linux), job-object memory limit (Windows) / per-agent-cluster process limits | `hw.enforce-memory-host` |
| `diskGB` | number | 1–16384 | 256 | the session's storage volume size / Storage API quota | `storage.quota-plausible` |

### 1.8 `locale` and `timezone`
| Key | Type | Allowed values | Default | Applied by (full / lite) | Rules |
|---|---|---|---|---|---|
| `locale` | string | BCP 47 tag supported by the browser's ICU | `en-US` | Chromium: `Emulation.setLocaleOverride`; Firefox: `intl.locale.requested`; Safari: the session OS user's language and region / realm host ICU | `locale.supported-by-icu` |
| `timezone` | string | IANA zone in the browser's tzdata | `UTC` | Chromium: `Emulation.setTimezoneOverride`; Firefox: BiDi `emulation.setTimezoneOverride`; Safari: the session OS user's time zone / realm host | `locale.zone-in-tzdata` |
| `regional` | object | `{ hourCycle, firstDayOfWeek, measurementSystem }` | from locale | the session OS user's regional settings / ICU locale extensions (`-u-hc-`, `-u-fw-`, `-u-ms-`) | `locale.regional-consistent` |

### 1.9 `input`
| Key | Type | Allowed values | Default | Applied by (full / lite) | Rules |
|---|---|---|---|---|---|
| `touch` | boolean \| integer | `false` or maximum touch points 1–10 | `false` | Chromium: `Emulation.setTouchEmulationEnabled` with `maxTouchPoints`; Safari: iOS Simulator or device / lite pointer model | `input.touch-device-class` |
| `pointer` | enum | `fine`, `coarse`, `none` | `fine` | follows the emulated input devices / lite media queries | `input.pointer-hover-agree` |
| `hover` | boolean | | `true` | same | `input.pointer-hover-agree` |
| `pen` | boolean | | `false` | pen input dispatch (`Input.dispatchMouseEvent` with `pointerType: "pen"`) / lite pointer events | — |
| `keyboardLayout` | string | layout IDs (`en-US`, `de-DE`, `fr-FR`, `ja-JP-jis`, …) | from locale | the session OS user's keyboard layout / lite key mapping | `input.layout-known` |

### 1.10 `fonts` and `theme`
| Key | Type | Allowed values | Default | Applied by (full / lite) | Rules |
|---|---|---|---|---|---|
| `fonts.ref` | string | `fonts/<os-build>` | from OS | the session runs on a host of the profile's OS build with that font set / `FontProvider` with the OS's font files, and glyphs rasterized by the glyph service on a host of that OS | `fonts.match-os`, `fonts.hashes-match` |
| `fonts.addOns` | string[] | add-on sets (`office-2021`, `ja-language-pack`) | `[]` | installed on the host image / `FontProvider` | `fonts.addon-for-os` |
| `fonts.extra` | string[] | font file paths | `[]` | installed for the session's OS user / `FontProvider` | `fonts.files-readable` |
| `theme.ref` | string | `theme/<os>-<family>` | from OS and browser | the host's native theme / `ThemeProvider` from harvested data | `theme.match-os` |
| `theme.colorScheme` | enum | `light`, `dark` | `light` | Chromium: `Emulation.setEmulatedMedia`; Firefox: `ui.systemUsesDarkTheme`; Safari: the session OS user's appearance / lite media query | — |
| `theme.contrast` | enum | `no-preference`, `more`, `less`, `custom` | `no-preference` | same mechanisms | — |
| `theme.forcedColors` | enum | `none`, `active` | `none` | the session OS user's Windows contrast theme on the grid host / lite system colours from the harvested contrast-theme set | `theme.forced-colors-os` |
| `theme.contrastTheme` | enum | `aquatic`, `desert`, `dusk`, `night-sky` | `night-sky` when `forcedColors` is `active` | same | `theme.forced-colors-os` |
| `theme.reducedMotion`, `theme.reducedTransparency`, `theme.invertedColors` | boolean | | `false` | same mechanisms as `colorScheme` | — |
| `theme.accentColor` | CSS colour | | OS default | the session OS user's accent colour / `AccentColor` | — |

### 1.11 `network`
| Key | Type | Allowed values | Default | Applied by (full / lite) | Rules |
|---|---|---|---|---|---|
| `ref` | string | `network/<id>` | `network/default` | — | `parts.ref-exists` |
| `protocols.http2` | boolean | | `true` | Chromium: `--disable-http2` when false; Firefox: `network.http.http2.enabled` / the family network stack's option | `net.knob-exists` |
| `protocols.http3` | enum | `auto`, `off`, `force` | `auto` | Chromium: `QuicAllowed` policy and `--origin-to-force-quic-on`; Firefox: `network.http.http3.enable` / family stack QUIC options | `net.knob-exists` |
| `protocols.forceQuicOn` | string[] | `host:port` | `[]` | Chromium: `--origin-to-force-quic-on` / family stack hints | `net.force-quic-https` |
| `tls.minVersion`, `tls.maxVersion` | enum | `1.0`, `1.1`, `1.2`, `1.3` | browser default | Chromium: `SSLVersionMin` and `SSLVersionMax` policies; Firefox: `security.tls.version.min` and `.max` / family stack | `net.tls-min-le-max`, `net.tls-version-supported` |
| `tls.postQuantumKeyAgreement` | enum | `default`, `on`, `off` | `default` | Chromium: `PostQuantumKeyAgreementEnabled` policy; Firefox: its post-quantum key-share preference / family stack | `net.pq-supported` |
| `tls.encryptedClientHello` | enum | `default`, `on`, `off` | `default` | Chromium: `EncryptedClientHelloEnabled` policy; Firefox: `network.dns.echconfig.enabled` / family stack | `net.ech-supported`, `net.ech-needs-https-records` |
| `tls.cipherSuites` | object | `{ disable: [...] }` with suites the browser lets a user disable | `{}` | Firefox: `security.ssl3.<suite>` preferences / family stack | `net.suites-configurable` |
| `dns.map` | object | host → IP | `{}` | Chromium: `--host-resolver-rules`; Firefox: DNS over HTTPS to the network lab's resolver / family stack resolver | `net.dns-map-valid` |
| `dns.httpsRecords` | boolean | | `true` | the network lab's resolver serves HTTPS and SVCB records | — |
| `dns.dnsOverHttps` | enum \| object | `off`, `automatic`, `secure`, or `{ template }` | `off` | Chromium: `DnsOverHttpsMode` and `DnsOverHttpsTemplates` policies; Firefox: `network.trr.mode` and `network.trr.uri` / family stack | `net.doh-template` |
| `proxy` | object | `{ server, bypass, pac }` | none | Chromium: `--proxy-server`, `--proxy-bypass-list`, `--proxy-pac-url`; Firefox: `network.proxy.*` / family stack proxy configuration | `net.pac-parses` |
| `trust.extraRoots` | string[] | PEM files | `[]` | Chromium on Linux: the session's NSS database; Chromium on Windows and macOS: the session OS user's certificate store; Firefox: the session profile's `cert9.db` / family stack trust anchors | `net.root-is-ca`, `net.files-readable` |
| `trust.clientCertificates` | object[] | `{ origin, cert, key \| pfx, passphrase }` | `[]` | the same stores plus `AutoSelectCertificateForUrls` (Chromium) and `security.default_personal_cert` (Firefox) / family stack client-certificate callback | `net.client-key-matches` |
| `trust.treatAsSecure` | string[] | origins | `[]` | Chromium: `--unsafely-treat-insecure-origin-as-secure`; Firefox: `dom.securecontext.allowlist` / lite secure-context layer | `net.treat-as-secure-format` |
| `shaping.preset` | enum | `fiber`, `cable`, `dsl`, `4g`, `3g`, `slow-3g`, `satellite`, `offline`, `custom` | none | packet-level shaping of the session's traffic: a per-session network namespace with `netem` and `tbf` on Linux, WinDivert on Windows, `dnctl` pipes with `pf` on macOS / the same shaper around lite's network stack | `net.shaping-plausible` |
| `shaping.custom` | object | `{ downKbps, upKbps, rttMs, jitterMs, jitterDistribution, loss, reorder, duplicate, queue }`; `loss` is a rate or `{ model: 'gilbert-elliott', p, r }` | — | same | `net.shaping-plausible` |
| `shaping.schedule` | object[] | `[{ at, preset \| custom }]` | — | same, switching links at each step on the session clock | `net.shaping-plausible` |

### 1.12 `permissions`
| Key | Type | Allowed values | Default | Applied by (full / lite) | Rules |
|---|---|---|---|---|---|
| `<permission name>` | enum | `granted`, `denied`, `prompt` | `prompt` | Chromium: `Browser.setPermission`; Firefox: BiDi `permissions.setPermission`; Safari: the WebDriver Set Permission command from the Permissions spec / lite permission store | `perm.name-known`, `perm.api-exists` |
| `prompts` | enum | `accept`, `deny`, `dismiss`, `manual` | `manual` | the instrumentation layer answers prompts as they open / modelled prompt | — |

Permission names follow the Permissions Registry: `geolocation`, `notifications`, `camera`, `microphone`, `clipboard-read`, `clipboard-write`, `midi`, `local-fonts`, `window-management`, `idle-detection`, `storage-access`, `screen-wake-lock`, `persistent-storage`, `speaker-selection`, `background-sync`.

### 1.13 `devices`
| Key | Type | Allowed values | Applied by (full / lite) | Rules |
|---|---|---|---|---|
| `cameras`, `microphones`, `speakers` | string[] | `camera/<id>`, `mic/<id>`, `speaker/<id>` parts | OS-level virtual devices fed from media files (`v4l2loopback` and PipeWire on Linux, the Media Foundation virtual camera API on Windows, Core Media I/O camera extensions and an audio server plug-in on macOS) / device list and streams from the same files | `dev.api-exists` |
| `authenticators` | object[] | virtual authenticator options | Chromium: CDP `WebAuthn.addVirtualAuthenticator`; Firefox and Safari: the WebDriver Add Virtual Authenticator command / the same authenticator model | `dev.webauthn-options` |
| `sensors` | object | sensor type → `{ available, readings }` | Chromium: `Emulation.setSensorOverrideEnabled` and `setSensorOverrideReadings`; others: the WebDriver virtual-sensor commands / profile-driven readings | `dev.sensor-device-class` |
| `gamepads` | object[] | gamepad parts | OS-level virtual HID gamepads with the real controller's IDs and report descriptor (`uhid` on Linux, the Virtual HID Framework on Windows, a DriverKit HID device on macOS) / scripted pads | `dev.api-exists` |
| `bluetooth` | object[] | peripheral parts | WebDriver BiDi Bluetooth simulation (`bluetooth.simulateAdapter`, `simulatePreconnectedPeripheral`) / the same model | `dev.api-exists` |
| `usb`, `serial` | object[] | device descriptors | devicelab's device emulator exports each device over USB/IP and the host attaches it (`vhci_hcd` on Linux, the usbip-win2 driver on Windows); serial devices are USB CDC-ACM devices, so the OS creates a real serial port with the device's USB IDs / scripted devices | `dev.api-exists` |
| `hid` | object[] | report descriptors | OS-level virtual HID devices (`uhid` on Linux, the Virtual HID Framework on Windows, DriverKit on macOS) / scripted devices | `dev.api-exists` |
| `nfc` | object[] | NDEF tag contents | Chrome on Android in the device farm / scripted NDEF reader | `dev.api-exists` |
| `xr` | object[] | headset parts | the WebXR Test API's simulated devices / the same model | `dev.api-exists` |
| `battery` | object | `{ level, charging, chargingTime, dischargingTime }` | Chromium: the devicelab Chromium build's battery source reads it natively / lite `BatteryManager` | `dev.battery-api` |
| `geolocation` | object | `{ latitude, longitude, accuracy }` or a route file | Chromium: `Emulation.setGeolocationOverride`; Firefox: BiDi `emulation.setGeolocationOverride` / profile-driven positions and routes | `dev.geo-range` |

### 1.14 `performance`
| Key | Type | Allowed values | Default | Applied by (full / lite) | Rules |
|---|---|---|---|---|---|
| `cpuThrottle` | enum \| number | `none`, `calibrated`, or a slowdown rate ≥ 1 | `calibrated` | the grid places the session on a host whose CPU matches the target, and a CPU quota (`cpu.max` on Linux, job-object CPU rate control on Windows) applies the calibrated remainder / the same quota on lite's realm processes | `perf.calibration-exists` |
| `clock` | enum | `real`, `throttled`, `virtual` | `real` | Chromium: `Emulation.setVirtualTimePolicy` for `virtual` / lite `Clock` | — |
| `refreshRate` | integer | 24–360 | from display | the host display's refresh rate on grid hosts; begin-frame control at that rate in headless sessions / lite frame loop | `perf.refresh-matches-display` |
| `gpuClock` | enum | `default`, `locked` | `default` | vendor clock locking (`nvidia-smi --lock-gpu-clocks`, `rocm-smi`) on grid and render-farm GPUs / same | `perf.gpu-lock-vendor` |

### 1.15 `automation`
| Key | Type | Allowed values | Default | Applied by (full / lite) | Rules |
|---|---|---|---|---|---|
| `protocol` | enum | `auto`, `cdp`, `bidi`, `safaridriver` | `auto` | `@devicelab/instrumentation` connects with the named protocol; `auto` picks CDP for Chromium-family browsers, WebDriver BiDi for Firefox and safaridriver for Safari / lite's in-process adapter | `auto.protocol-supported` |
| `sessionBehaviour` | enum | `ordinary`, `automation-defaults` | `ordinary` | `ordinary`: the launch command leaves out the automation frameworks' default switches that change page-visible behaviour (background timer throttling, renderer backgrounding, back/forward cache, popup blocking, component updates, field trials, colour-profile forcing), so the browser behaves as an ordinary install does. `automation-defaults`: those switches are applied, for speed. In neither value does any automation indicator (`navigator.webdriver`, `--enable-automation`'s page-visible effects, the automation infobar or Safari's automation UI) reach the page; what each would otherwise have been is listed only in the launching-side applied report's `automation` section / lite applies ordinary timer, back/forward cache and popup behaviour | `auto.behaviour-classified` |
| `variations` | enum | `none`, `seed`, `population` | `seed` when `variationsSeed` is set, otherwise `none` | `seed`: the browser starts with the captured variations seed, so its field-trial and feature state matches an ordinary branded install of that version, channel and country; `population`: each session draws a seed from the captured population for that version, so a test run covers the spread of feature states real users have / lite reads the same feature state from the seed | `auto.variations-chromium-only`, `auto.variations-seed-milestone` |
| `variationsSeed` | string | path under `profiles/seeds/` | none | as above | `auto.seed-readable` |
| `agentSignature.enabled` | boolean | | `false` | every request is signed with HTTP Message Signatures (RFC 9421) as the Web Bot Auth draft defines: full mode signs through request interception in the instrumentation layer, lite mode in its fetch layer | — |
| `agentSignature.keyRef` | string | path to an Ed25519 JWK | none | the signing key; its key ID goes in the `Signature-Input` parameters | `auto.signing-key-valid` |
| `agentSignature.signatureAgent` | URL | `https:` URL of the key directory | none | sent as the `Signature-Agent` header, so the receiving site fetches the public key from the directory and verifies the signature | `auto.signature-agent-https` |

### Usage
```ts
import { resolveProfile } from '@devicelab/profiles';

const p = await resolveProfile('win11-edge-stable-rtx3060-1440p');
p.value.cpu.hardwareConcurrency;                 // 20
p.provenance('cpu.hardwareConcurrency');         // { from: 'parts/cpu/intel-core-i7-12700h.json#threads', record: 'sources/2027-01-cpu-intel.json' }
p.rules.findings;                                // [] when consistent
```
- Editors validate profiles as you type through the exported JSON Schema: put `"$schema": "../../node_modules/@devicelab/schema/profile.schema.json"` at the top of a profile file.
- The applied report shows each field's resolved value, its provenance chain, its support level and the mechanism that applied it.

---

## 2. Parts

### Format and layout
```text
profiles/
  parts/
    cpu/      intel-core-i7-12700h.json  apple-m3.json  qualcomm-snapdragon-8-gen-3.json
    gpu/      nvidia-rtx-3060-laptop.json  intel-iris-xe.json  apple-m3-gpu.json
    display/  1080p-100pct.json  1440p-125pct.json  4k-150pct.json  macbook-air-13-m3.json
    os/       windows-11-26100.json  macos-14.5.json  ubuntu-24.04.json
    browser/  chrome.json  edge.json  brave.json  firefox.json  safari.json
    fonts/    windows-11-26100.json  ubuntu-24.04.json
    theme/    windows-11-chromium.json  windows-11-gecko.json  macos-14-webkit.json
    network/  default.json  corp-proxy.json  legacy-tls.json
    devices/  camera/  mic/  speaker/  gamepad/  usb/  hid/  bluetooth/  xr/
  seeds/      chrome-131-stable.json
  keys/       agent-signing keys (git-ignored, referenced by path)
  composed/   win11-edge-stable-rtx3060-1440p.json …
  matrices/   win11-chromium-gpus.json …
  sources/    2027-01-cpu-intel.json …
```

A part file:
```json
{
  "kind": "gpu",
  "id": "nvidia-rtx-3060-laptop",
  "version": 4,
  "data": {
    "pci": { "vendor": "0x10de", "device": "0x2520" },
    "webgl2": { "d3d11": { "MAX_TEXTURE_SIZE": 16384, "MAX_SAMPLES": 8, "extensions": ["EXT_color_buffer_float", "…"] } },
    "webgpu": { "chromium": { "limits": { "maxTextureDimension2D": 16384, "maxBufferSize": 4294967296 }, "features": ["texture-compression-bc", "…"] } }
  },
  "provenance": {
    "data.webgl2.d3d11": { "record": "harvest/2027-01-14/win11-chrome-132/probe-0007.json" },
    "data.pci": { "record": "research/hardware/pci-ids.json" }
  }
}
```
- `version` increments on every content change, so a report says which revision of a part a session used.
- `provenance` maps JSON paths to records; a path without an entry inherits its nearest ancestor's.

### Usage
```bash
devicelab part show gpu/nvidia-rtx-3060-laptop          # pretty-print with provenance
devicelab part where-used gpu/nvidia-rtx-3060-laptop    # every profile and matrix that uses it
devicelab part new gpu --from-harvest harvest/2027-01-14/win11-chrome-132/probe-0007.json
```

---

## 3. Composition

### Resolution algorithm
```text
1. load(profileId)
2. resolve extends     depth-first, left to right for arrays; visited-set cycle detection
3. resolve refs        each { "ref": "kind/id", ...fields } becomes part.data deep-merged with ...fields
4. merge layers        lowest → highest precedence:
                         part data
                         extends ancestors (furthest first)
                         the profile's own fields
                         matrix axis values
                         launch() overrides
5. derive              fill defaults that depend on other fields (hardwareConcurrency from cpu.threads,
                       userAgent from browser, os and cpu, viewport from display and window chrome)
6. normalise           resolve version aliases, snap zoom to steps, round deviceMemory
7. validate            Zod schema, then the rules engine
8. freeze              the resolved profile plus its provenance map
```

### Merge semantics
| Value type | Behaviour | Directive to change it |
|---|---|---|
| Object | Deep merge, key by key | `"$replace": true` inside the object replaces it wholesale |
| Array | Replaced by the higher layer | `{ "$append": [...] }`, `{ "$remove": [...] }` |
| Scalar | Higher layer wins | — |
| `null` | Deletes the key, so the default applies | — |

- Each merged value keeps its provenance chain: `cpu.hardwareConcurrency ← profile win11-edge-…:line 12 ← part cpu/intel-core-i7-12700h#threads`.
- An `extends` cycle stops resolution with `PROFILE_CYCLE` and prints the cycle path; the maximum depth is 8.
- Unknown keys are schema errors, which catches typos at once.

### Worked example
`win11-chromium-base.json`:
```json
{ "id": "win11-chromium-base", "os": { "ref": "os/windows-11-26100" }, "fonts": { "ref": "fonts/windows-11-26100" },
  "theme": { "ref": "theme/windows-11-chromium", "colorScheme": "light" }, "locale": "en-US", "timezone": "America/New_York" }
```
`win11-edge-dark.json`:
```json
{ "id": "win11-edge-dark", "extends": "win11-edge-stable-rtx3060-1440p", "theme": { "colorScheme": "dark" } }
```
The resolved `theme` takes `ref` from the base, `colorScheme: "dark"` from the variant and everything else from the theme part, and the report shows the chain for each value.

### Matrices
```json
{
  "matrix": "win11-chromium-gpus",
  "base": "win11-chromium-base",
  "axes": {
    "browser.name": ["chrome", "edge", "brave"],
    "browser.version": ["stable", "stable-1"],
    "gpu.ref": ["gpu/intel-iris-xe", "gpu/nvidia-rtx-3060-laptop", "gpu/amd-rx-7600"],
    "display.ref": ["display/1080p-100pct", "display/1440p-125pct", "display/4k-150pct"],
    "network.shaping.preset": ["cable", "4g"]
  },
  "include": [{ "browser.name": "firefox", "browser.version": "stable", "gpu.ref": "gpu/intel-iris-xe" }],
  "exclude": [{ "browser.name": "brave", "network.shaping.preset": "4g" }],
  "idTemplate": "win11-{browser.name}-{browser.version}-{gpu.ref|basename}-{display.ref|basename}-{network.shaping.preset}"
}
```
- The cartesian product is generated; `exclude` entries remove matching combinations and `include` entries add extra ones.
- **Pruning:** every generated profile runs through the rules engine; combinations with `error` findings are dropped and listed in `matrices/<name>.pruned.json` with the rule that removed each, so impossible devices disappear automatically.
- **Pairwise sampling:** `"sample": { "strategy": "pairwise", "seed": 7 }` keeps a subset that covers every pair of axis values, for quick CI runs over large matrices.

### Usage
```bash
devicelab profile matrix matrices/win11-chromium-gpus.json --out profiles/composed/   # generate and prune
devicelab profile matrix matrices/win11-chromium-gpus.json --sample pairwise --dry-run
```
```ts
import { test } from '@devicelab/playwright';
test.use({ devicelabMatrix: 'win11-chromium-gpus' });   // one test file runs on every profile in the matrix
```

### Runtime overrides
A test changes fields during a session with `env.update()`. Both engines apply the change and fire the events a real browser fires:

| Field | Full-mode mechanism | Events and observable changes |
|---|---|---|
| `theme.colorScheme`, `contrast`, `reducedMotion`, `forcedColors` | Chromium `Emulation.setEmulatedMedia`; Firefox `ui.*` preferences, which apply live | `MediaQueryList` `change`, style recalculation |
| `display.viewport` | Chromium `Emulation.setDeviceMetricsOverride`; Firefox BiDi `browsingContext.setViewport`; Safari Set Window Rect | `resize`, `ResizeObserver`, `visualViewport` `resize`, media queries |
| `browser.settings.zoom` | browser zoom command | `devicePixelRatio` change, `(resolution)` media query `change`, `resize` |
| `display.orientation` | `screenOrientation` override | `screen.orientation` `change`, `orientationchange` on mobile profiles |
| `display.screens` | the devicelab Chromium build reloads its screen list | `ScreenDetails` `screenschange`, `currentscreenchange` |
| `network.shaping` | the packet shaper changes its parameters in place | `navigator.connection` `change` as the browser's network-quality estimate moves; `online`/`offline` for `offline` |
| `browser.settings.languages` | `Emulation.setLocaleOverride` and `Accept-Language` | `languagechange` |
| `timezone` | `Emulation.setTimezoneOverride` | `Date` and `Intl` results change from the next call |
| `permissions.*` | `Browser.setPermission` | `PermissionStatus` `change` |
| `devices.cameras`, `microphones` | virtual devices added or removed at OS level | `mediaDevices` `devicechange` |
| `devices.geolocation` | `Emulation.setGeolocationOverride` | `watchPosition` callbacks |
| `devices.sensors` | sensor override readings | sensor `reading` events, `devicemotion`, `deviceorientation` |
| `devices.battery` | the devicelab Chromium build's battery source | `levelchange`, `chargingchange` |
| `input.touch` | `setTouchEmulationEnabled` | `pointer` and `hover` media query `change` |

```ts
await env.update({ theme: { colorScheme: 'dark' } });
await expect(page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).resolves.toBe(true);
env.report().runtimeChanges;   // [{ at: 1234.5, field: 'theme.colorScheme', from: 'light', to: 'dark', mechanism: 'native-hook', events: ['change'] }]
```

---

## 4. Platform surface data

### Contents per browser version
| File | Contents | Source |
|---|---|---|
| `idl.json` | Interfaces, members, inheritance, exposure sets (Window, Worker, ServiceWorker, AudioWorklet, PaintWorklet), `[SecureContext]`, `[CrossOriginIsolated]`, legacy extended attributes | `@webref/idl`, filtered by `@mdn/browser-compat-data` and checked against the browser's own IDL files |
| `builtins.json` | JavaScript builtins and their presence per engine version | browser-compat-data, test262 results |
| `css.json` | Properties, values, selectors, at-rules and functions, with longhands, initial values, inheritance and animation type | the browser's property tables (Chromium `css_properties.json5`, Gecko's Servo property definitions, WebKit `CSSProperties.json`) |
| `ua.css`, `quirks.css`, `forms.json` | User-agent stylesheet, quirks rules, form-control defaults | browser source |
| `messages.json` | Exception types and message templates | browser source |
| `media.json` | Codec, image format, key system and Media Capabilities answers | codec probe in full mode |
| `engine.json` | V8, ICU, CLDR and time-zone data versions | browser source and `DEPS` |

### Generation pipeline
```text
@webref/idl ──┐
BCD ──────────┼─▶ surface-gen ─▶ idl.json ─────┐
browser IDL ──┘    (filter by version,         │
                    merge, diff)               │
CSS tables ─────▶ css-gen ─────▶ css.json ─────┼─▶ surface/<browser>/<version>/ ─▶ probe check in full mode
UA sheets ──────▶ copy+hash ───▶ ua.css ───────┤                                    (members present? CSS.supports?)
messages ───────▶ msg-gen ─────▶ messages.json ┘
```
- The probe check enumerates the global object of every realm type and runs `CSS.supports()` for every property and value in full mode, and every difference from the generated surface becomes a review item.

### Usage
```bash
devicelab surface show chrome 132 --interface GPUAdapter
devicelab surface diff chrome 131 132            # what appeared or disappeared between versions
```
Lite mode's bindings generator reads `idl.json`; its CSS parser reads `css.json`; `@devicelab/rules` uses `idl.json` to check that device APIs and settings exist in the browser version.

---

## 5. Data sources and records

### Record format
Every normalised value is a record with its provenance:
```json
{
  "id": "rec-gpu-0x10de-0x2520-webgl2-d3d11-MAX_TEXTURE_SIZE",
  "subject": { "kind": "gpu", "id": "nvidia-rtx-3060-laptop" },
  "path": "webgl2.d3d11.MAX_TEXTURE_SIZE",
  "value": 16384,
  "sources": [
    { "kind": "probe", "run": "harvest/2027-01-14/win11-chrome-132/probe-0007.json", "host": "pool-win-07", "browser": "chrome 132.0.6834.83", "driver": "566.36" },
    { "kind": "dataset", "name": "gpuinfo.org", "url": "https://opengl.gpuinfo.org/displayreport.php?id=…", "retrieved": "2027-01-10" }
  ],
  "crossCheck": { "verdict": "agree", "by": "crosscheck-agent", "at": "2027-01-15" },
  "review": { "state": "approved", "by": "data-owner-gpu", "at": "2027-01-15" },
  "validFrom": "2027-01-14"
}
```

### Data pipeline
```text
1 register source ─▶ 2 collect ─▶ 3 normalise ─▶ 4 cross-check ─▶ 5 review ─▶ 6 merge ─▶ 7 CI rules ─▶ 8 freshness
  (licence,            (collector     (units,         (second           (CLI diff)   (parts and     (every composed    (monthly; release
   refresh)             scripts,       names,          source,                        surface)       profile)           day for browsers)
                        sub-agents)    IDs)            verdict)
```
1. Register each source (hardware datasets, browser source trees, network, media, timing and automation research) with its licence and refresh schedule in `data/sources.json`.
2. Collector sub-agents and collector scripts fetch the data and extract it into normalised records, each with its source and date.
3. Normalisation converts units, maps names to IDs (PCI IDs, IANA zones, BCP 47 tags) and deduplicates.
4. A verifier sub-agent cross-checks every record against a second source and flags conflicts.
5. A person reviews flagged records in the CLI diff view and approves or corrects them.
6. Approved records are merged into parts and surface files.
7. The rules engine checks every composed profile in CI.
8. A monthly freshness job re-checks sources; new browser releases are added on release day, with their surface, stylesheet, property tables, settings, automation defaults and variations seeds extracted automatically.

### Review CLI
```bash
devicelab data review                    # queue of flagged records, newest first
devicelab data review --source gpuinfo   # only one source
devicelab data show rec-gpu-0x10de-…     # a record with all its sources and history
```
The review view shows the record, both sources side by side, the cross-check verdict and every profile that would change, with keys to approve (`a`), correct (`e`) or reject (`r`).

### Harvest pipeline
```text
reference host (OS-matched)                          repository
┌──────────────────────────────────┐                ┌──────────────────────────────────────────┐
│ full mode, browser version N     │   records      │ reference/harvest/<os>/<browser>/<ver>/  │
│  └─ harvest probe                │ ─────────────▶ │  theme.json fonts.json codecs.json …     │
│  └─ network lab sweep            │                │ diff against version N-1 ─▶ review queue │
│  └─ reference renders            │                └──────────────────────────────────────────┘
│  └─ variations capture           │
└──────────────────────────────────┘
```
- The harvest probe runs in full mode on OS-matched hosts for every browser version and OS version in the profile set.
- It records native theme metrics and renderings, fonts and fallback choices, speech voices, codecs, keyboard maps, Media Capabilities answers, automation indicators, network outcomes against the network lab, and reference renders.
- The variations capture reads the active field-trial state of an ordinary branded install on the reference host and stores the seed under `profiles/seeds/`.
- Harvested records are diffed against the previous version, so behaviour changes between releases are visible and reviewed.

```bash
devicelab harvest win11-chrome-stable --out reference/harvest/   # on a Windows 11 reference host
devicelab harvest diff chrome 131 132 --os windows-11-26100
```

---

## 6. The rules engine

### API
Rules are TypeScript modules in `@devicelab/rules`, each with unit tests and a citation:
```ts
import { defineRule } from '@devicelab/rules';

export default defineRule({
  id: 'hw.concurrency-within-threads',
  category: 'hardware',
  severity: 'error',
  cites: ['https://html.spec.whatwg.org/multipage/workers.html#dom-navigator-hardwareconcurrency', 'parts/cpu/*#threads'],
  appliesTo: (p) => p.cpu !== undefined,
  check(p, report) {
    if (p.cpu.hardwareConcurrency > p.cpu.part.threads) {
      report.fail('cpu.hardwareConcurrency', `${p.cpu.hardwareConcurrency} exceeds the CPU's ${p.cpu.part.threads} threads`,
        { fix: { 'cpu.hardwareConcurrency': p.cpu.part.threads } });
    }
  },
});
```
- **Severity:** `error` (the profile is rejected and matrices prune it), `warning` (allowed, shown in lint output and in the report), `info`.
- **Fixes:** a rule can offer a fix; `devicelab profile lint --fix` applies them.
- **Context:** rules read the resolved profile, its parts, the surface data and research records through a typed context, so they can ask questions such as "does this browser version have this preference?".
- **Waivers:** a profile can carry `"waive": [{ "rule": "display.viewport-within-avail", "reason": "kiosk layout" }]`; waivers appear in the report.

### Rules by category
| ID | Category | Severity | Check |
|---|---|---|---|
| `meta.extends-acyclic` | meta | error | No cycle in `extends` |
| `parts.ref-exists` | meta | error | Every `ref` resolves to a part |
| `hw.concurrency-within-threads` | hardware | error | `hardwareConcurrency` ≤ CPU threads |
| `hw.device-memory-reported` | hardware | error | `deviceMemory` is a value the browser reports (rounded, capped) |
| `hw.arch-matches-cpu` | hardware | error | OS and client-hint architecture and bitness match the CPU |
| `hw.hybrid-sum` | hardware | error | Performance plus efficiency cores equal the core count |
| `gpu.backend-for-os` | graphics | error | The ANGLE backend exists on that OS for that browser |
| `gpu.webgl-limits-match` | graphics | error | WebGL limits and extensions match the GPU part for that backend |
| `gpu.webgpu-tier` | graphics | error | WebGPU limits match the GPU and the browser version's tiers |
| `gpu.renderer-format` | graphics | error | The renderer string follows that browser's and backend's format |
| `gpu.hw-decode-matches` | graphics | warning | Hardware-decode codecs match the GPU |
| `gpu.dual-gpu-required` | graphics | error | `powerPreference: high-performance` comes with a discrete GPU part or a dual-GPU device |
| `display.avail-lt-full` | display | error | Available area is smaller than the full area on desktop OSes with a taskbar or dock |
| `display.scale-offered` | display | error | The scaling factor is one the OS offers |
| `display.gamut-hdr` | display | error | Gamut and HDR match the display part |
| `browser.exists-for-os` | browser | error | That browser version exists for the OS and architecture |
| `identity.ch-brands-match` | browser | error | Client-hint brands and versions match the browser |
| `identity.ua-matches-reduction` | browser | error | The UA string follows that version's reduction rules |
| `surface.matches-version` | browser | error | Surface, root store and ICU belong to the browser version |
| `fonts.match-os`, `fonts.hashes-match` | fonts | error | Font set matches the OS version; every file's hash matches the manifest |
| `theme.match-os` | theme | error | Native theme matches the OS version and browser family |
| `locale.zone-in-tzdata` | locale | error | The time zone exists in that browser's tzdata |
| `locale.languages-agree` | locale | error | `navigator.languages` and `Accept-Language` agree |
| `net.knob-exists` | network | error | Every knob exists in that browser version |
| `net.tls-min-le-max` | network/TLS | error | `minVersion` ≤ `maxVersion` |
| `net.tls-version-supported` | network/TLS | error | The browser version can negotiate the chosen TLS versions |
| `net.pq-supported` | network/TLS | error | Post-quantum key agreement is a setting in that version |
| `net.ech-supported` | network/TLS | error | ECH is a setting in that version |
| `net.ech-needs-https-records` | network/TLS | warning | ECH on with `dns.httpsRecords: false` leaves the browser without an ECH configuration to use |
| `net.suites-configurable` | network/TLS | error | Every listed cipher suite is one the browser lets a user disable |
| `net.root-is-ca` | network/TLS | error | Extra roots are CA certificates (basic constraints `CA:TRUE`) |
| `net.client-key-matches` | network/TLS | error | Client certificate and key form a pair |
| `net.force-quic-https` | network | error | `forceQuicOn` entries are HTTPS origins with a port |
| `net.pac-parses` | network | error | The PAC file parses and defines `FindProxyForURL` |
| `net.shaping-plausible` | network | error | Bandwidth, RTT and loss are physically plausible for the preset |
| `settings.shields-brave-only` | settings | error | Shields only on Brave |
| `settings.tracking-prevention-browser` | settings | error | The tracking-prevention value belongs to that browser |
| `dev.api-exists` | devices | error | A device type's API is exposed by that browser version |
| `perm.api-exists` | permissions | error | A permission names an API that version has |
| `input.pointer-hover-agree` | input | error | Pointer and hover agree with the device class |
| `input.touch-device-class` | input | warning | Touch points match the device class |
| `perf.calibration-exists` | performance | warning | A calibration exists for the host and browser version when `cpuThrottle: calibrated` |
| `auto.protocol-supported` | automation | error | The protocol drives that browser: `safaridriver` for Safari, `cdp` for Chromium-family browsers, `bidi` where the browser version has the modules the profile uses |
| `auto.variations-chromium-only` | automation | error | `variations` other than `none` only for Chromium-family browsers |
| `auto.variations-seed-milestone` | automation | error | The variations seed's milestone and channel match the browser version |
| `auto.seed-readable` | automation | error | The seed file exists and parses |
| `auto.behaviour-classified` | automation | warning | Every default switch of the automation framework version in use has a classification |
| `auto.signing-key-valid` | automation | error | `keyRef` is a readable Ed25519 JWK with a key ID |
| `auto.signature-agent-https` | automation | error | `signatureAgent` is an `https:` URL |

The rule count grows with the data: 80 rules at M1 and more than 150 by v1.0.

### Usage
```bash
devicelab profile lint profiles/composed/win11-edge-stable-rtx3060-1440p.json
#  ✔ 143 rules passed   ⚠ 1 warning
#  ⚠ net.ech-needs-https-records  network.tls.encryptedClientHello is "on" but dns.httpsRecords is false
devicelab profile lint --all --fix
devicelab rules list --category automation
devicelab rules explain auto.variations-seed-milestone    # citation, examples, fix
```

---

## 7. Profile tooling

### Usage
```bash
devicelab profile new mac-safari --from os/macos-14.5 browser/safari cpu/apple-m3 gpu/apple-m3-gpu display/macbook-air-13-m3
devicelab profile diff win11-edge-stable-rtx3060-1440p win11-chrome-stable-rtx3060-1440p
#   browser.name                 edge → chrome
#   userAgent.string             …Edg/132… → …Chrome/132…
#   settings.trackingPrevention  balanced → (removed: Chrome has no such setting)
devicelab profile resolve win11-edge-dark --provenance     # the resolved profile with provenance
devicelab profile export win11-edge-dark --format json
```
```ts
const env = await launch('win11-edge-stable-rtx3060-1440p', { overrides: { timezone: 'Asia/Tokyo' } });
```

### Performance
| Operation | Budget |
|---|---|
| Resolve one profile (cold) | ≤ 50 ms |
| Resolve one profile (warm cache) | ≤ 5 ms |
| Run all rules on one profile | ≤ 20 ms |
| Generate and validate a 100-profile matrix | ≤ 1 minute |
| Validate the whole repository in CI | ≤ 3 minutes |

---

## 8. Profile sets

### First profile set (M1)
- 20 Windows 11 desktop profiles: Chrome, Edge and Brave, across an Intel integrated-GPU laptop, an NVIDIA mid-range desktop and an AMD desktop, at 1080p (100%), 1440p (125%) and 4K (150%).
- 4 Linux desktop profiles (Chrome and Firefox on Ubuntu LTS, integrated and discrete GPUs), whose open fonts and rasterizer make them the first profiles lite mode matches end to end.
- Each one matches a device in the device farm and the reference host pool, so it is validated on the real thing.
- Each Chromium-family profile has a variations seed captured from an ordinary branded install on a reference host.

### Later profile families
- macOS desktop (Safari, Chrome, Firefox, Edge) on Apple-silicon and Intel Macs.
- Android phones and tablets (Chrome, Samsung Internet, Firefox).
- iPhone and iPad (Safari).
- ChromeOS.
- Older browser versions on every family, for regression testing against the versions still in the field.

---

## Testing and acceptance criteria
- The schema and rules engine are published, with at least 80 rules across all categories at M1, each with unit tests covering pass, fail and fix.
- 24 profiles pass every rule, and 100% of resolved fields have a provenance chain ending in an approved record or an explicit user value.
- Adding a new profile from existing parts takes under 10 minutes, and a matrix of 100 profiles generates and validates in under a minute.
- The JSON Schema export and the Zod schema give the same verdict on every profile in the repository (zero disagreements in CI).
- Every runtime override in section 3 fires the same events in both engines on the contract test suite.
- The surface probe check leaves zero unreviewed differences between generated surfaces and full mode for M1 browser versions.
