# Sub-plan 4: Full mode (real browsers)

## Goal
Launch a real, unmodified browser at the profile's exact version, apply the profile through the browser's own configuration and emulation mechanisms, verify every applied value, and serve as the reference that lite mode is measured against.

## Principles
1. **Exact versions.** Every session runs the exact browser build the profile names, fetched once, verified and cached by version.
2. **Native configuration.** Every profile field is applied through the browser's own mechanism: a protocol command, a launch switch, a preference, a policy or an OS setting, and each field has exactly one mechanism per browser.
3. **Session scope.** Everything a session configures (policies, preferences, trust, fonts, devices, resource limits) belongs to that session alone, so sessions with different profiles run side by side on one host.
4. **Verified, not assumed.** A self-check probe reads every applied value back from every realm and records the evidence in the applied report.
5. **The reference.** Stock browser builds in full mode are the measuring stick for lite mode; the devicelab Chromium build is a separate browser in the profile set.

## Using full mode: the API in the usage sections
Every feature ends with a **Usage** section: profile JSON keys, `launch()` options and `env` / `page` calls in TypeScript, CLI commands, and what the applied report shows afterwards.

```ts
import { launch } from 'devicelab';
const env = await launch('win11-edge-stable-rtx3060-1440p', { engine: 'full' });
const page = await env.newPage();
await page.goto('https://app.test/');
console.log(env.report());       // every field: status, mechanism, evidence
await env.close();
```

## 1. Architecture

```text
 launch(profile, { engine: 'full' })
        |
        v
 +---------------------------- @devicelab/full ------------------------------------+
 | profile resolver -> session planner                                            |
 |   |                                                                            |
 |   +-> browser cache manager ------> verified build (browsers/<name>/<ver>/)    |
 |   +-> config writer --------------> Local State, Preferences, user.js,         |
 |   |                                 policies, certificate DB, fonts            |
 |   +-> resource container ---------> systemd scope | job object | macOS VM      |
 |   +-> device provisioner ---------> virtual cameras, audio, HID, USB, serial   |
 |   +-> launcher -------------------> spawn suspended, assign, resume            |
 |   +-> @devicelab/instrumentation --> protocol session, overrides, init scripts  |
 |   +-> @devicelab/netlab -----------> DNS, test CA, servers, shaping             |
 |   +-> self-check probe -----------> applied report                             |
 +--------------------------------------------------------------------------------+
        |
        v
 real browser process tree (inside its container), on a host chosen by @devicelab/grid
```

| Component | Role | Package |
|---|---|---|
| Profile resolver | Composes the profile from parts, runs the rules engine | `@devicelab/schema`, `@devicelab/rules` |
| Session planner | Maps every field to its mechanism for this browser and version | `@devicelab/full` |
| Browser cache manager | Downloads, verifies, stores and garbage-collects builds | `@devicelab/full` |
| Config writer | Writes every launch-time file into the session root | `@devicelab/full` |
| Resource container | Enforces cores, memory, CPU time and disk speed | `@devicelab/perf` |
| Device provisioner | Creates OS-level virtual devices | `@devicelab/vdev` |
| Instrumentation | Protocol sessions, overrides, init in every realm, keeping every automation indicator from the page | `@devicelab/instrumentation` |
| Network lab | Test CA, DNS, servers, on-the-wire verification | `@devicelab/netlab` |
| Self-check probe | Reads back every value | `@devicelab/full` |
| Grid | Places the session on a matching host | `@devicelab/grid` |

## 2. Getting and pinning browsers

### 2.1 Expected behaviour
A profile names a browser and an exact version (or a channel that resolves to one on the day the session runs). The cache manager resolves it to a single verified build for the host's platform, and every session and CI job with the same profile uses the identical bytes.

### 2.2 One source per browser

| Browser | Source | How a version is found | Format | Verification |
|---|---|---|---|---|
| **Chrome** | Chrome for Testing | `https://googlechromelabs.github.io/chrome-for-testing/known-good-versions-with-downloads.json` lists every published version with per-platform URLs for `chrome`, `chromedriver` and `chrome-headless-shell`; `last-known-good-versions-with-downloads.json` resolves channels | ZIP per platform (`linux64`, `mac-arm64`, `mac-x64`, `win32`, `win64`) | SHA-256 recorded in the shared lockfile on first download and enforced afterwards; Authenticode on Windows binaries; code signature on macOS bundles |
| **Chromium** | Chromium snapshot builds by revision | `https://commondatastorage.googleapis.com/chromium-browser-snapshots/<platform>/<revision>/`, with `LAST_CHANGE` for the newest; a commit position maps to a Chrome version through the Chromium release branch points | ZIP per platform (`Linux_x64`, `Mac`, `Mac_Arm`, `Win_x64`) | SHA-256 lockfile |
| **Edge** | Microsoft's Edge update API | `https://edgeupdates.microsoft.com/api/products` lists every product (Stable, Beta, Dev, Canary) with releases per platform and artifacts | MSI (Windows), PKG (macOS), DEB and RPM (Linux), extracted into the cache | SHA-256 from the API's artifact entries; Authenticode and Developer ID signatures |
| **Brave** | Brave's GitHub releases | The GitHub Releases API for `brave/brave-browser`, one release per version | ZIP (Windows), DMG (macOS), DEB (Linux) | Authenticode and Developer ID signatures; DEB files checked against Brave's signed APT repository index |
| **Firefox** | Mozilla's release archive | `https://archive.mozilla.org/pub/firefox/releases/<version>/<platform>/<locale>/` | ZIP or installer (Windows), DMG (macOS), tar.xz (Linux) | `SHA512SUMS` checked against `SHA512SUMS.asc` with Mozilla's release signing key (`KEY` in the archive); Authenticode and Developer ID signatures |
| **Firefox for Android** | Mozilla's release archive | `https://archive.mozilla.org/pub/fenix/releases/<version>/android/` | APK per ABI | `SHA512SUMS` with signature; APK signature with `apksigner verify` |
| **Safari** | macOS virtual machine images | One image per macOS version and Safari version: the macOS restore image (IPSW) installed with Apple's Virtualization framework on Apple-silicon hosts, then the Safari update for that version from Apple's software update catalogue | APFS disk image | IPSW and update package signatures checked by the macOS installer; image digest recorded in the lockfile |
| **Safari Technology Preview** | Apple's developer download | The current release, installed into the newest macOS image | PKG | Developer ID signature |
| **WebKit (Windows, Linux)** | Built from WebKit source by `@devicelab/webkit-builds` | The WebKit revision each Safari release was built from, identified by that release's WebKit version string | The WinCairo port on Windows, the WPE port on Linux, with `WebKitWebDriver` | Build provenance recorded with the artifact digest |
| **Android Chrome** | Google Play on device-farm devices and Google Play emulator images | The device's installed `versionName`, with automatic updates turned off and the version recorded | Installed app | Play-signed package |
| **Samsung Internet** | Galaxy Store on Samsung devices in the device farm | Installed `versionName` | Installed app | Store-signed package |
| **Mobile Safari** | iOS Simulator runtimes and physical devices | Simulator runtimes per iOS version added with `xcrun simctl runtime add`; devices at their iOS version | Runtime images | Apple signatures |
| **devicelab Chromium** | Built by `@devicelab/chromium` at every Chrome version | Release tags of the Chromium repository | ZIP per platform | Build provenance and digest |

### 2.3 The browser cache manager

```text
~/.cache/devicelab/                       (DEVICELAB_CACHE overrides; CI mounts a shared volume)
  browsers/
    chrome/131.0.6778.85/win64/          chrome.exe, chromedriver.exe, .devicelab-meta.json
    firefox/135.0/linux-x86_64/
    edge/131.0.2903.70/mac-arm64/
  components/<browser>/<version>/        CRLSet, origin trials, filter lists, Remote Settings data
  vm/macos/15.2-safari-18.2/             APFS disk image, aux storage, machine identifier
  locks/                                 per-entry lock files
  devicelab.lock                          version -> URL -> SHA-256 / SHA-512 -> signature identity
```
- **Integrity:** every artifact is downloaded to a temporary directory, its digest compared with the lockfile (or, on first download, with the vendor's published hash where the vendor publishes one), its code signature verified (`WinVerifyTrust` for Authenticode, `codesign --verify --deep --strict` and `spctl --assess` for macOS bundles, GPG for Mozilla's checksum files, `apksigner` for APKs), then moved into place with an atomic rename.
- **Lockfile:** `devicelab.lock` is committed with the project, so every machine and CI job verifies against the same digests; `devicelab browsers lock` refreshes it.
- **Concurrency:** an exclusive per-entry lock (`flock` on Linux and macOS, `LockFileEx` on Windows) serialises downloads of the same build; readers take shared locks, so concurrent sessions start from the cache without waiting.
- **Garbage collection:** least-recently-used eviction above a size budget (default 30 GB), skipping every version named in a lockfile or a profile in the repository.
- **Offline:** `devicelab browsers pull --profiles <dir>` fills the cache for a set of profiles; sessions then start with no network access to vendors.

**Usage.**
```bash
devicelab browsers pull chrome@131.0.6778.85 firefox@135.0 edge@stable
devicelab browsers pull --profiles profiles/composed/          # everything those profiles need
devicelab browsers list                                         # cached builds, sizes, last use
devicelab browsers verify                                       # re-check digests and signatures
devicelab browsers lock                                         # write or refresh devicelab.lock
devicelab browsers gc --max-size 30GB
```
```json
"browser": { "name": "chrome", "version": "131.0.6778.85", "channel": "stable" }
```
```ts
const env = await launch('win11-chrome-stable-1080p');
console.log(env.report().fields['browser.version']);
// { value: '131.0.6778.85', status: 'exact', mechanism: 'native-hook', source: 'chrome-for-testing', sha256: '...' }
```

### 2.4 Performance
- A cache hit resolves a build in ≤ 20 ms.
- A first download is bounded by network speed; verification adds ≤ 3 s for a 150 MB archive.
- macOS VM images are cloned per session with APFS `clonefile` in ≤ 100 ms.

### 2.5 Testing and acceptance criteria
- Every browser in the profile set resolves, downloads and verifies on all six host platforms in CI.
- A tampered artifact (one flipped byte) fails verification in 100% of trials.
- 50 concurrent sessions requesting the same uncached build trigger exactly one download.

## 3. Configuration mechanisms

### 3.1 Kinds of mechanism
- **Protocol commands:** sent over each browser's automation protocol after launch: CDP for the Chromium family, WebDriver BiDi for Firefox, Safari and WebKit.
- **Launch-time configuration:** command-line switches and feature flags, preferences in the session's profile directory, enterprise policies, Safari and macOS settings, written before the browser starts.
- **Script-level values:** values with no native mechanism, applied by the instrumentation layer in every realm before page code runs, and reported with the mechanism `script-override`.

Each profile field maps to exactly one mechanism per browser, the native one wherever the browser has it, and the applied report records which.

**Usage.**
```bash
devicelab report win11-chrome-stable-1080p --mechanisms        # field -> mechanism for this browser and version
```
```ts
const r = env.report();
console.log(r.fields['device.hardwareConcurrency'].mechanism);   // 'native-hook'
console.log(r.fields['device.deviceMemory'].mechanism);          // 'script-override'
```

## 4. Chromium-based browsers (Chrome, Chromium, Edge, Brave)

### 4.1 Protocol commands per profile field

| Profile field | CDP command | Notes |
|---|---|---|
| Viewport, scaling factor, screen size and position, orientation | `Emulation.setDeviceMetricsOverride` (`width`, `height`, `deviceScaleFactor`, `mobile`, `screenWidth`, `screenHeight`, `positionX`, `positionY`, `screenOrientation`) | Per page target |
| User agent, `navigator.userAgentData`, `Sec-CH-UA*` headers | `Emulation.setUserAgentOverride` with `userAgentMetadata` (brands, full version list, platform, platform version, architecture, bitness, model, mobile, wow64, form factors) | String, JavaScript API and headers agree |
| `hardwareConcurrency` | `Emulation.setHardwareConcurrencyOverride` | Pages and workers |
| Time zone | `Emulation.setTimezoneOverride` | IANA ID |
| Locale | `Emulation.setLocaleOverride` | ICU locale |
| Media type and features (`prefers-color-scheme`, `prefers-reduced-motion`, `prefers-contrast`, `forced-colors`, `prefers-reduced-transparency`, `prefers-reduced-data`, `color-gamut`) | `Emulation.setEmulatedMedia` | Change events fire on runtime updates |
| Automatic dark mode | `Emulation.setAutoDarkModeOverride` | |
| Touch | `Emulation.setTouchEmulationEnabled` (`maxTouchPoints`), `Emulation.setEmitTouchEventsForMouse` | |
| CPU throttling | `Emulation.setCPUThrottlingRate` | Combined with the resource container (§11) |
| Idle state | `Emulation.setIdleOverride` | |
| Sensors | `Emulation.setSensorOverrideEnabled`, `Emulation.setSensorOverrideReadings` | Accelerometer, gyroscope, orientation, ambient light |
| Compute Pressure | `Emulation.setPressureSourceOverrideEnabled` and the pressure-state override | |
| Geolocation | `Emulation.setGeolocationOverride` | |
| Virtual time | `Emulation.setVirtualTimePolicy` | |
| Request-level network conditions | `Network.emulateNetworkConditions` | Latency, throughput, offline |
| Extra headers | `Network.setExtraHTTPHeaders` | |
| Network lab interception | `Fetch.enable`, `Fetch.fulfillRequest`, `Fetch.continueRequest` | |
| Virtual authenticators | `WebAuthn.enable`, `WebAuthn.addVirtualAuthenticator`, `WebAuthn.addCredential` | Resident keys, user verification, PRF, large blobs |
| Device choosers (WebUSB, WebHID, Web Serial, Web Bluetooth) | `DeviceAccess.enable`, `DeviceAccess.selectPrompt` | |
| Simulated Bluetooth | `BluetoothEmulation.enable` and its peripheral commands | |
| Permissions | `Browser.setPermission` | Per origin, per context |

### 4.2 Launch switches

| Profile field | Switch |
|---|---|
| Language | `--lang=<locale>` |
| Colour profile of the display | `--force-color-profile=<srgb\|display-p3-d65\|...>` from the profile's display |
| GPU identity for blocklist and workaround decisions | `--gpu-testing-vendor-id`, `--gpu-testing-device-id`, `--gpu-testing-secondary-vendor-ids`, `--gpu-testing-secondary-device-ids`, `--gpu-testing-driver-date`, `--gpu-testing-gl-vendor`, `--gpu-testing-gl-renderer`, `--gpu-testing-gl-version` |
| ANGLE backend | `--use-angle=<d3d11\|d3d9\|metal\|vulkan\|gl\|gles\|swiftshader>` |
| DNS mapping to the network lab | `--host-resolver-rules=<rules>` |
| HTTP/2 off | `--disable-http2` |
| HTTP/3 off or forced | `--disable-quic`, `--origin-to-force-quic-on=<host:port>` |
| Insecure origins treated as secure | `--unsafely-treat-insecure-origin-as-secure=<origins>` (with the session's `--user-data-dir`) |
| Certificate pinning of the lab CA by SPKI | `--ignore-certificate-errors-spki-list=<hashes>` |
| Media capture from files | `--use-fake-device-for-media-stream`, `--use-file-for-fake-video-capture=<file.y4m>`, `--use-file-for-fake-audio-capture=<file.wav>` |
| Autoplay | `--autoplay-policy=<no-user-gesture-required\|user-gesture-required\|document-user-activation-required>` |
| Features | `--enable-features=<list>`, `--disable-features=<list>` |
| Automation and transport | `--enable-automation`, `--remote-debugging-pipe`, `--user-data-dir=<session>` |

### 4.3 Enterprise policies

| Area | Policies |
|---|---|
| TLS and protocols | `SSLVersionMin`, `QuicAllowed`, `PostQuantumKeyAgreementEnabled`, `EncryptedClientHelloEnabled`, `HttpsUpgradesEnabled`, `HttpsOnlyMode` |
| DNS | `DnsOverHttpsMode`, `DnsOverHttpsTemplates`, `BuiltInDnsClientEnabled` |
| Cookies and storage | `BlockThirdPartyCookies`, `CookiesAllowedForUrls`, `CookiesBlockedForUrls` |
| Content settings | `DefaultPopupsSetting`, `DefaultGeolocationSetting`, `DefaultNotificationsSetting`, `AutoplayAllowed` |
| Edge | `TrackingPrevention` (off, basic, balanced, strict) |
| Certificates | `CertificateTransparencyEnforcementDisabledForUrls`, client-certificate auto-selection (`AutoSelectCertificateForUrls`) |
| Proxy | `ProxySettings` |

**Scoping per OS.** Policies apply per session on every OS:

| OS | Where policies live | How they are scoped to one session |
|---|---|---|
| Linux | The build's managed-policy directory (for example `/etc/opt/chrome/policies/managed/` for Chrome, `/etc/chromium/policies/managed/` for Chromium, `/etc/opt/edge/policies/managed/` for Edge, `/etc/brave/policies/managed/` for Brave) | The session runs inside a bubblewrap sandbox whose private mount namespace binds the session's `policies/` directory over the build's policy directory |
| Windows | `HKCU\Software\Policies\<Vendor>\<Browser>` | Each session runs as its own local Windows user from a pre-provisioned pool, launched with `CreateProcessAsUserW`, with policies written to that user's hive; hosts are MDM-enrolled, so Chromium honours every policy. Policies the browser reads only from machine scope are written to `HKLM` on hosts the grid dedicates to one session at a time |
| macOS | Managed preferences installed by configuration profiles | Each session runs in its own macOS virtual machine enrolled in devicelab's MDM server, which installs a user-scoped configuration profile carrying the session's policies before the browser starts |

### 4.4 Preferences and `Local State`
- `Default/Preferences` carries profile-level settings: `intl.accept_languages`, `webkit.webprefs.default_font_size`, `webkit.webprefs.default_fixed_font_size`, `webkit.webprefs.minimum_font_size`, `profile.default_content_setting_values.*`, `download.default_directory`, zoom levels.
- `Local State` carries browser-wide state: `browser.enabled_labs_experiments`, first-run markers.
- Chromium protects a set of preferences with a MAC stored in `Secure Preferences` and resets protected keys changed outside the browser; protected settings are applied through policies or protocol commands, and direct writes are limited to unprotected keys.
- Brave Shields levels are written to the profile's Shields settings before launch.

### 4.5 Script-level values
- `navigator.deviceMemory`, the available screen area (`screen.availWidth`, `availHeight`, `availLeft`, `availTop`) and WebGL and WebGPU limits beyond what the GPU testing switches control are applied in every frame and every worker type through CDP auto-attach with pause-on-start: the instrumentation layer attaches to each new target while it waits, installs the values, and resumes it.
- Every such value carries the mechanism `script-override` and the list of realm types it reached.

### 4.6 GPU capabilities from the profile
- The profile's WebGL and WebGPU limits, extensions, features and adapter information are reported in full on any host: identity through the GPU testing switches, limits and extensions through script-level values, and real rendering on a host whose GPU matches when the grid places the session there.

**Usage (all of §4).**
```json
{
  "browser": { "name": "edge", "version": "131.0.2903.70",
    "settings": { "trackingPrevention": "balanced", "thirdPartyCookies": "block", "languages": ["en-GB", "en"] } },
  "gpu": { "ref": "gpu/nvidia-rtx-3060-laptop", "backend": "d3d11" },
  "display": { "ref": "display/1440p-125pct", "colorProfile": "display-p3-d65" },
  "network": { "tls": { "minVersion": "1.2" }, "protocols": { "http3": false } }
}
```
```ts
const env = await launch('win11-edge-stable-rtx3060-1440p');
const r = env.report();
r.fields['browser.settings.trackingPrevention'];   // { mechanism: 'native-hook', via: 'policy:TrackingPrevention', scope: 'session-user', status: 'exact' }
r.fields['gpu.deviceId'];                          // { via: 'switch:--gpu-testing-device-id', status: 'exact' }
r.fields['network.protocols.http3'];               // { via: 'switch:--disable-quic', verifiedBy: 'netlab' }
await env.update({ theme: { colorScheme: 'dark' } });   // Emulation.setEmulatedMedia, change events fire
```
```bash
devicelab launch win11-edge-stable-rtx3060-1440p --dry-run     # every switch, policy and preference it writes
devicelab report win11-edge-stable-rtx3060-1440p --section policies
```

## 5. The devicelab Chromium build

### 5.1 Expected behaviour
A Chromium build at every Chrome version that reads a profile config file and returns the profile's values from each value's source of truth inside the browser, so every field is native in every realm, with no script-level values.

### 5.2 Architecture
```text
 --devicelab-profile=/session/profile.devicelab.json
        |
        v
 devicelab::ProfileConfig (browser process; parsed once, passed to child processes on their command line)
   |-- system info hook ------> base::SysInfo (physical memory, processor count)
   |                            -> navigator.deviceMemory, navigator.hardwareConcurrency
   |-- display hook ----------> display::Screen implementation per platform
   |                            -> screens, work areas (available area), scale factors, colour spaces, refresh rates
   |-- GPU info hook ---------> gpu::GPUInfo collection
   |                            -> vendor, device, driver, GL strings, blocklist and workaround decisions
   |-- GPU limits hook -------> ANGLE capability reporting and Dawn adapter limits and features
   |                            -> WebGL getParameter values, extensions, precision formats; WebGPU adapter info and limits
   |-- font hook -------------> Skia font manager backed by the profile's font set
   |                            -> installed families, fallback chains, Local Font Access
   |-- native theme hook -----> ui::NativeTheme subclass reading harvested metrics
   |                            -> scrollbars, form controls, system colours
   '-- identity hook ---------> user-agent string and client-hint metadata defaults
```
- Each hook replaces the platform query at its source and leaves every consumer unchanged, so all realms, workers and worklets see the same values.
- The build exposes the same CDP surface stock Chromium's `--enable-automation` provides, without that switch's page-visible side effects: no `navigator.webdriver`, no automation infobar, no automation-only scheduling behaviour. The hook that would normally flip the webdriver-active flag is never reached.
    > **Out of scope (owner decision, 2026-12-25; docs/OWNER-QUESTIONS.md item 10).** devicelab does not implement this. Its purpose is to hide automation from pages or to pass bot, fraud or fingerprinting detection, which is not device-profile emulation for testing. Browsers keep their own automation indicators, and the code and ADRs list it as skipped.

### 5.3 Build infrastructure
- **Source:** the Chromium repository at each release tag (for example `131.0.6778.85`), with devicelab's patches kept as an ordered patch series in `packages/chromium/patches/`.
- **GN arguments:** `is_official_build=true`, `is_debug=false`, `is_component_build=false`, `symbol_level=0`, `use_remoteexec=true`, `proprietary_codecs=true`, `ffmpeg_branding="Chrome"`, `enable_nacl=false`, plus `chrome_pgo_phase=2` with the release's PGO profiles.
- **Build system:** Siso with remote execution against a self-hosted Remote Execution API cluster, so a full official build takes under an hour on about 1,000 remote cores.
- **Platforms:** Windows x64 and Arm64, macOS x64 and Arm64, Linux x64 and Arm64.
- **Rebase:** a bot applies the patch series to every new stable, beta and dev tag on the day it appears; conflicts open a review; a new milestone arrives every four weeks, with weekly stable updates.
- **Artifacts:** about 250–400 MB unpacked per platform, published to the browser cache with build provenance.

### 5.4 Usage
```json
"browser": { "name": "devicelab-chromium", "version": "131.0.6778.85" }
```
```ts
const env = await launch('win11-chrome-stable-rtx3060-1440p', { browser: 'devicelab-chromium' });
console.log(env.report().fields['device.deviceMemory']);   // { mechanism: 'native-hook', via: 'devicelab-chromium:sysinfo', status: 'exact' }
```
```bash
devicelab browsers pull devicelab-chromium@131.0.6778.85
devicelab chromium build --tag 131.0.6778.85 --platform linux-x64     # maintainers
```

### 5.5 Testing and acceptance criteria
- The probe reads every hooked value in every realm type and matches the profile on 100% of fields.
- The web-platform-tests results of the devicelab build equal stock Chromium's at the same tag, apart from tests that read hooked values.
- The patch series applies to every new tag within 24 hours of the tag.

## 6. Firefox

### 6.1 Protocol commands
- WebDriver BiDi direct to Firefox's Remote Agent: `emulation` commands (locale, time zone, geolocation, screen orientation), `browsingContext.setViewport` with `devicePixelRatio`, `script.addPreloadScript` for window realms, `network` interception, `permissions.setPermission`, `browser.createUserContext`, `webExtension.install`.

### 6.2 Preferences (`user.js`)

| Profile field | Preference |
|---|---|
| User agent | `general.useragent.override` |
| `hardwareConcurrency` | `dom.maxHardwareConcurrency` |
| Scaling factor | `layout.css.devPixelsPerPx` |
| Languages | `intl.accept_languages`, `intl.locale.requested` |
| Colour scheme | `layout.css.prefers-color-scheme.content-override`, `ui.systemUsesDarkTheme` |
| Reduced motion | `ui.prefersReducedMotion` |
| Colours and contrast | `browser.display.document_color_use`, `ui.*` colour preferences |
| Tracking protection | `browser.contentblocking.category` (`standard`, `strict`, `custom`) with `privacy.trackingprotection.*` |
| Cookies | `network.cookie.cookieBehavior` |
| TLS versions | `security.tls.version.min`, `security.tls.version.max` |
| HTTP/2 and HTTP/3 | `network.http.http2.enabled`, `network.http.http3.enable` |
| DNS over HTTPS to the network lab | `network.trr.mode`, `network.trr.uri` |
| Encrypted Client Hello | `network.dns.echconfig.enabled` |
| Proxy | `network.proxy.*` |
| Fake media streams | `media.navigator.streams.fake` and device-name preferences |
| Autoplay | `media.autoplay.default` |
| WebGL vendor and renderer strings | `webgl.vendor-string-override`, `webgl.renderer-string-override` |
| WebGPU | `dom.webgpu.enabled` |
| Automation preferences | `remote.prefs.recommended` |

The time zone is set by the `TZ` environment variable of the Firefox process and by `emulation.setTimezoneOverride`.

### 6.3 Enterprise policies
- `policies.json` in the `distribution/` folder of the Firefox installation. Each session runs a copy-on-write clone of the cached installation directory (APFS `clonefile`, XFS or Btrfs reflinks, ReFS block cloning) with its own `distribution/policies.json`, so policies are per session on every OS.

### 6.4 Certificate database
- Each session profile has its own NSS database (`cert9.db`, `key4.db`): the network lab's CA is added with `certutil -d sql:<profile> -A -t "C,,"`, and client certificates with `pk12util -d sql:<profile> -i <client.p12>`.

**Usage.**
```json
{
  "browser": { "name": "firefox", "version": "135.0", "settings": { "trackingProtection": "strict" } },
  "network": { "trust": { "extraRoots": ["certs/netlab-ca.pem"] }, "dns": { "dnsOverHttps": "lab" } }
}
```
```ts
const env = await launch('ubuntu24-firefox-stable-1080p');
console.log(env.report().fields['browser.settings.trackingProtection']);  // { via: 'pref:browser.contentblocking.category', status: 'exact' }
```
```bash
devicelab launch ubuntu24-firefox-stable-1080p --dry-run     # prints user.js, policies.json and certutil commands
```

## 7. Safari and WebKit

### 7.1 Safari on macOS
- Each session runs in its own macOS virtual machine cloned from the image for the profile's macOS and Safari versions, on an Apple-silicon host, through Apple's Virtualization framework (`VZVirtualMachineConfiguration` with `VZMacPlatformConfiguration`).
- An devicelab agent inside the VM, with Full Disk Access, writes the session's settings before Safari starts:
  - Safari's preferences in its container (`~/Library/Containers/com.apple.Safari/Data/Library/Preferences/com.apple.Safari.plist`): developer settings, feature flags, website settings, autoplay, pop-up blocking, privacy settings;
  - macOS appearance: `defaults write -g AppleInterfaceStyle Dark` for dark mode, accent and highlight colours;
  - accessibility: the session user's universal-access preferences for reduce motion, increase contrast, reduce transparency;
  - locale, region and time zone: `AppleLanguages`, `AppleLocale`, and `systemsetup -settimezone`;
  - display: the VM's virtual display (`VZMacGraphicsDisplayConfiguration`) at the profile's resolution and pixels per inch.
- safaridriver drives Safari (§13 of the session lifecycle); WebDriver BiDi sets viewport, emulation overrides and preload scripts.

### 7.2 Mobile Safari in the iOS Simulator and on devices
- Simulator devices are created per session with `xcrun simctl create <name> <device-type> <runtime>` and configured with `xcrun simctl ui <device> appearance dark|light`, `xcrun simctl ui <device> content_size <category>`, `xcrun simctl location <device> set <lat>,<lon>`, `xcrun simctl status_bar <device> override`, and locale and language through the device's global preferences before boot.
- Physical iPhones and iPads in the device farm are driven through safaridriver with `safari:deviceUDID`.

### 7.3 WebKit on Windows and Linux
- WebKit built from each Safari release's WebKit revision (WinCairo on Windows, WPE on Linux) runs with `WebKitWebDriver` from the same build; WebDriver BiDi applies viewport, scaling, locale, time zone, colour scheme, geolocation and permissions.

**Usage.**
```json
{ "browser": { "name": "safari", "version": "18.2" }, "os": { "name": "macos", "version": "15.2" },
  "theme": { "colorScheme": "dark", "reducedMotion": true } }
```
```ts
const mac = await launch('macos15-safari-18-m3');                         // grid starts a macOS VM for the session
const sim = await launch('ios18-safari-iphone15', { device: 'simulator' });
const webkit = await launch('ubuntu24-webkit-safari18-1080p');           // WebKit from Safari 18's revision
console.log(mac.report().fields['theme.colorScheme']);                   // { via: 'macos:AppleInterfaceStyle', status: 'exact' }
```
```bash
devicelab vm images                           # macOS images: macOS version, Safari version, digest
devicelab vm build --macos 15.2 --safari 18.2
devicelab devices list --ios                  # simulators and physical devices with iOS versions
```

## 8. Android

### 8.1 Chrome and Samsung Internet
- **Devices:** Google Play emulator images (`emulator -avd <name>`) and physical devices in the device farm, reached over ADB.
- **Launch-time switches:** written to `/data/local/tmp/chrome-command-line` (first token `_`, then the switches, including `--enable-automation`); Chrome reads the file when it is the device's debug app (`adb shell am set-debug-app --persistent com.android.chrome`) and its "command line on non-rooted devices" flag is on, which devicelab sets once per device through the flags page.
- **Protocol:** the DevTools abstract socket, found by listing UNIX sockets ending in `_devtools_remote`, forwarded with `adb forward tcp:0 localabstract:<socket>`, then CDP as on desktop.
- **Device settings:** `adb shell settings put` for system values (font scale, animation scales), `adb shell cmd uimode night yes|no`, `adb shell wm size` and `wm density` for display, `adb emu geo fix` on emulators for location.

### 8.2 Firefox for Android
- The APK from Mozilla's archive is installed with `adb install`; geckodriver connects to GeckoView with the Android package capability, and preferences are passed in the session's profile.

**Usage.**
```ts
const env = await launch('android15-chrome-pixel8', { device: 'emulator' });
const real = await launch('android14-samsung-internet-s24', { device: 'farm' });
console.log(env.report().automation.protocol);    // { name: 'cdp', transport: 'adb' }
```
```bash
devicelab devices list --android
devicelab devices prepare --serial emulator-5554     # debug app, command-line flag, ADB forwarding check
```

## 9. Virtual hardware

### 9.1 Expected behaviour
OS-level virtual devices appear to the browser as real hardware: HID devices, USB devices, cameras, microphones, speakers, gamepads and serial ports. WebHID, WebUSB, Web Serial, Gamepad and Media Capture then run against them unmodified, with the browser's own device choosers and permission flows.

### 9.2 Technique per OS

| Device | Linux | Windows | macOS (session VM) |
|---|---|---|---|
| HID | `uhid` (`/dev/uhid`, `UHID_CREATE2` with the profile's report descriptor) | Virtual HID Framework (VHF) driver | DriverKit HID device from the in-VM agent |
| USB | devicelab's device emulator implements the profile's device, configuration, interface and endpoint descriptors and exports the device over USB/IP; the kernel's USB/IP client (`vhci_hcd`) attaches it | the same emulator, attached by the usbip-win2 client driver | the same emulator, attached by a DriverKit USB/IP client in the session VM |
| Camera | `v4l2loopback` fed from the profile's video file | Windows virtual camera API (`MFCreateVirtualCamera`) with an devicelab media source | CoreMediaIO camera extension |
| Microphone and speakers | PipeWire virtual source and sink nodes | Virtual audio driver endpoints | Audio Server plug-in devices |
| Gamepad | `uhid` HID gamepad with the real controller's vendor ID, product ID and report descriptor | Virtual HID Framework gamepad with the same descriptor | DriverKit HID gamepad with the same descriptor |
| Serial | USB CDC-ACM devices from the same USB/IP emulator, so the OS creates a real serial port with the device's USB IDs | the same | the same |

- Devices are created per session in the session's namespace or user, named from the profile, and removed at teardown.
- Device behaviour (descriptors, reports, transfers, video and audio content) comes from scripts or recordings named in the profile.

### 9.3 Usage
```json
"devices": {
  "cameras": ["camera/integrated-hd"],
  "microphones": ["mic/array"],
  "hid": [{ "ref": "hid/yubikey-5", "script": "devices/yubikey.ts" }],
  "usb": [{ "ref": "usb/arduino-uno" }],
  "gamepads": ["gamepad/xbox-series"]
}
```
```ts
const env = await launch('ubuntu24-chrome-stable-1080p', { devices: 'virtual' });
await env.devices.camera('integrated-hd').play('fixtures/scan.y4m');
await env.devices.hid('yubikey-5').sendReport([0x01, 0x02]);
await env.devices.gamepad('xbox-series').press('A');
const page = await env.newPage();
page.on('device-chooser', c => c.select('Arduino Uno'));
```
```bash
devicelab vdev list            # virtual devices the host can create
devicelab doctor --vdev        # checks uhid, vhci_hcd (USB/IP), v4l2loopback, PipeWire
```

### 9.4 Testing and acceptance criteria
- WebHID, WebUSB, Web Serial, Gamepad and `getUserMedia` contract tests pass against every virtual device type on each OS listed.
- Device enumeration in the browser matches the profile's device list on 100% of entries.

## 10. Network profiles
- Every network knob in a profile maps to the browser's own mechanism: switches and policies for the Chromium family, preferences for Firefox, macOS network and trust settings in the session VM for Safari.
- The network lab (`@devicelab/netlab`) records what each connection negotiated (protocol, TLS version, cipher suite, key-exchange group, ALPN, ECH acceptance, client certificate) and confirms each knob on the wire.
- **Session-scoped trust:** the lab's CA is trusted by the session alone: the session's NSS database on Linux (the session's `HOME/.pki/nssdb`, private to the session's mount namespace) and for Firefox on every OS, the session user's certificate store on Windows, and the session VM's keychain on macOS.

**Usage.**
```json
"network": {
  "tls": { "minVersion": "1.3" },
  "dns": { "map": { "app.test": "127.0.0.1" } },
  "trust": { "extraRoots": ["certs/netlab-ca.pem"] }
}
```
```ts
const env = await launch('win11-chrome-stable-1080p', { netlab: true });
const site = await env.netlab.serve({ host: 'legacy.app.test', tls: { versions: ['1.2'] } });
const page = await env.newPage();
const err = await page.goto(site.url).catch(e => e);
expect(env.netlab.lastHandshake(site).outcome).toBe('rejected-by-client');
```

## 11. Resource shaping

### 11.1 Expected behaviour
The browser process tree gets exactly the profile's cores and a hard memory limit, CPU time calibrated to the target device's speed, disk throughput at the profile's disk speed, and GPU clocks at the target's.

### 11.2 Linux: cgroup v2 through systemd transient scopes
```text
/sys/fs/cgroup/
  user.slice/user-<uid>.slice/user@<uid>.service/      (cpu, cpuset, io, memory, pids delegated)
    devicelab.slice/
      session-<id>.scope/                               one per session
        cpu.max          "<quota> <period>"             calibrated CPU time
        cpuset.cpus      "0-3"                          exactly the profile's cores
        memory.max       "8G"                           hard limit
        memory.high      "7.5G"                         reclaim pressure before the limit
        memory.swap.max  "0"
        io.max           "<maj>:<min> rbps=... wbps=... riops=... wiops=..."
        pids.max         "4096"
          bwrap (session mount and network namespaces)
            browser process tree
```
- devicelab starts each session with `systemd-run --user --scope --slice=devicelab.slice -p AllowedCPUs=<set> -p CPUQuota=<pct> -p MemoryMax=<bytes> -p MemoryHigh=<bytes> -p MemorySwapMax=0 -p IOReadBandwidthMax="<dev> <bps>" -p IOWriteBandwidthMax="<dev> <bps>" -p TasksMax=<n>`, which creates the scope over D-Bus (`StartTransientUnit`) and places the bubblewrap process, and so the whole browser tree, inside it.
- Hosts enable controller delegation to the user manager with a `user@.service` drop-in setting `Delegate=cpu cpuset io memory pids`.

### 11.3 Windows: job objects
- The browser is created with `CREATE_SUSPENDED`, assigned to a new job object with `AssignProcessToJobObject`, then resumed with `ResumeThread`, so every child process starts inside the job; Chromium's own sandbox job objects nest inside it.
- Limits:
  - CPU time: `SetInformationJobObject(JobObjectCpuRateControlInformation)` with `JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP` and `CpuRate` in hundredths of a percent;
  - cores: `JOB_OBJECT_LIMIT_AFFINITY` within a processor group, and `JobObjectGroupInformationEx` on hosts with more than 64 logical processors;
  - memory: `JobObjectExtendedLimitInformation` with `JOB_OBJECT_LIMIT_JOB_MEMORY`, plus `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` for teardown;
  - disk: `SetIoRateControlInformationJobObject` with the profile's bandwidth and IOPS limits.

### 11.4 macOS: per-session virtual machines
- Each macOS session runs in a VM whose `cpuCount` and `memorySize` equal the profile's cores and memory, so the guest has exactly that hardware.
- The VM's disk is attached through `VZNetworkBlockDeviceStorageDeviceAttachment` to devicelab's block-device server, which paces reads and writes to the profile's disk speed.
- CPU speed for Safari sessions comes from host placement: the grid schedules them on Apple-silicon hosts whose single-core benchmark scores match the profile's CPU.

### 11.5 CPU speed and GPU clocks
- **CPU:** a calibration run measures Speedometer 3, JetStream and MotionMark on the host and compares them with the target device's scores; the ratio becomes the container's CPU quota (Linux, Windows) and, for Chromium-family sessions, `Emulation.setCPUThrottlingRate` for the renderer. Calibration is stored per host and browser version and recomputed when either changes; the target is within ±15% of the device.
- **GPU:** clocks are locked with `nvidia-smi --lock-gpu-clocks=<min>,<max>` on NVIDIA GPUs and `rocm-smi --setsclk` on AMD GPUs on host-pool machines, at the values calibrated with MotionMark against the target device.
- **Placement:** the grid places each session on a host with at least the profile's core count and a CPU fast enough to reach the target by throttling.

### 11.6 Usage
```json
"cpu": { "ref": "cpu/intel-core-i5-8250u" },
"memory": { "deviceMemoryGB": 8, "enforceGB": 8 },
"performance": { "cpuThrottle": "calibrated", "diskMBps": 400 }
```
```ts
const env = await launch('win11-chrome-lowend-laptop', { grid: true });
const r = env.report();
r.fields['performance.cores'];      // { value: 4, via: 'cgroup:cpuset.cpus', verifiedBy: 'probe', status: 'exact' }
r.fields['memory.enforceGB'];       // { value: 8, via: 'cgroup:memory.max', verifiedBy: 'oom-test' }
r.fields['performance.cpuThrottle'];// { value: 2.7, via: 'cgroup:cpu.max+cdp', measurements: { speedometer3: { target: 7.1, measured: 7.3 } } }
```
```bash
devicelab calibrate --browser chrome@131 --target cpu/intel-core-i5-8250u    # writes this host's calibration
devicelab doctor --resources        # cgroup delegation, job objects, VM support, GPU clock control
```

### 11.7 Testing and acceptance criteria
- In-page measurement confirms the core count (parallel worker throughput saturates at the profile's cores) on 100% of runs.
- Allocation tests reach out-of-memory at the profile's limit ±5%.
- Calibrated Speedometer 3 and JetStream scores land within ±15% of the target device.
- Disk throughput measured through IndexedDB and the origin private file system is within ±10% of the profile's disk speed.

## 12. Extensions

### 12.1 Technique per browser
- **Chromium family:** CDP `Extensions.loadUnpacked` with the extension directory, on browsers launched with `--enable-unsafe-extension-debugging` and `--remote-debugging-pipe`; the extension's ID is returned and recorded.
- **Firefox:** WebDriver BiDi `webExtension.install` with the extension path or archive, as a temporary add-on.
- **Safari:** the Safari web extension's containing app is installed into the session VM's `/Applications`, and the in-VM agent enables the extension in Safari's settings before Safari starts.

### 12.2 Usage
```json
"extensions": [{ "path": "extensions/ad-blocker" }, { "path": "extensions/password-manager.xpi", "browsers": ["firefox"] }]
```
```ts
const env = await launch('win11-chrome-stable-1080p');
console.log(env.report().extensions);   // [{ id: 'abcd...', name: 'Ad blocker', version: '2.1.0', via: 'cdp:Extensions.loadUnpacked' }]
const sw = await env.extensionServiceWorker('Ad blocker');   // evaluate in the extension's background
```

## 13. Session lifecycle

```text
test        @devicelab/full     cache      config      container     browser      instrumentation   probe
 | launch() ->|                  |           |             |            |                |             |
 |            |-- resolve+rules  |           |             |            |                |             |
 |            |-- acquire ------>|           |             |            |                |             |
 |            |<-- verified build|           |             |            |                |             |
 |            |-- write files ---------------->|           |            |                |             |
 |            |-- create container ----------------------->|            |                |             |
 |            |-- spawn suspended, assign, resume -------------------->|                |             |
 |            |-- connect protocol, auto-attach, overrides ------------------------------>|             |
 |            |-- self-check ------------------------------------------------------------------------->|
 |            |<------------------------------------------------------------------ report entries ----|
 |<- env -----|                  |           |             |            |                |             |
 | update() ->|-- runtime overrides ------------------------------------------------------>|             |
 | close() -->|-- traces, captures, report; kill job/scope/VM; remove devices, session root           |
```
1. Resolve and validate the profile.
2. Acquire the pinned browser and create the resource container.
3. Write launch-time configuration: switches, preferences, policies, certificate database, fonts, devices.
4. Launch, create a context, and apply protocol-level overrides.
5. Run the self-check.
6. Hand control to the test; apply runtime overrides as the test requests them, with the events a real browser fires.
7. Tear down: save the report, traces and captures; remove the session's container, devices and files.

**Usage.**
```ts
const env = await launch('win11-chrome-stable-1080p', { trace: true, keepSessionRoot: false });
await env.update({ display: { ref: 'display/4k-150pct' } });      // screen change, resize and media-query events fire
await env.update({ network: { shaping: { preset: 'slow-3g' } } });
await env.close({ saveTo: 'artifacts/run-42/' });                  // report.json, report.html, trace.zip, har
```

## 14. Self-check and harvest

### 14.1 Probe architecture
- The probe runs on the network lab's probe origins: `https://probe.lab.test/` (a secure context) and `http://probe-insecure.lab.test/` (for secure-context gating), each embedding a same-site iframe, a cross-site iframe (an out-of-process frame in Chromium) and a dedicated, shared and service worker, plus an audio worklet and a paint worklet.
- In window realms the probe runs in devicelab's isolated world; in workers and worklets it runs in their global scope on the probe origin.
- Results are posted through the protocol's binding channel (CDP `Runtime.addBinding`, BiDi `script.message`) to the probe collector.

### 14.2 What it reads (more than 300 values)

| Category | Examples |
|---|---|
| Navigator | `userAgent`, `userAgentData` (low- and high-entropy values), `platform`, `languages`, `hardwareConcurrency`, `deviceMemory`, `maxTouchPoints`, `webdriver`, `pdfViewerEnabled`, `cookieEnabled` |
| Screen and display | `screen.*`, `availWidth`/`availHeight`/`availLeft`/`availTop`, `devicePixelRatio`, `screen.orientation`, `getScreenDetails()` |
| Media queries | Every media feature the browser version supports, in light and dark |
| Client hints | Every `Sec-CH-UA*` header received by the lab after `Accept-CH` |
| WebGL | Every `getParameter` limit, extensions, shader precision formats, unmasked vendor and renderer, context attributes |
| WebGPU | Adapter info, limits, features, preferred canvas format |
| Intl and time | Resolved options of every `Intl` constructor, time-zone offset history samples, `Date` formatting |
| Timing | `performance.now()` resolution, cross-origin isolation state |
| Security | `isSecureContext`, `crossOriginIsolated`, presence of `[SecureContext]` interfaces |
| Fonts | `document.fonts.check()` on the profile's families, fallback probes per script |
| Media | `canPlayType`, Media Capabilities answers, WebCodecs `isConfigSupported` |
| Permissions | `navigator.permissions.query()` for every permission name |
| Storage | `navigator.storage.estimate()` quota |

### 14.3 Comparison rules
- **Exact match:** discrete values (strings, booleans, enumerations, lists).
- **Spec rounding:** values the spec buckets or rounds (`deviceMemory`, client-hint versions) are compared after applying the same rule.
- **Numeric tolerance:** values the spec allows to vary (timing resolution) compared within the stated tolerance.
- **Realm agreement:** a value must agree in every realm where it's exposed.
Every result is written to the report with `verifiedBy: "probe"`.

### 14.4 Harvest
- The harvest probe extends the self-check: on OS-matched reference hosts it records native-theme metrics, form-control sizes, system colours, font resolution, voices, codecs, keyboard maps and reference renders that lite mode reads.

### 14.5 Usage
```ts
const env = await launch('win11-chrome-stable-1080p', { probe: 'full' });     // 'full' | 'quick' | 'off'
const mismatches = env.report().probe.mismatches;                              // [] when every value matches
```
```bash
devicelab validate win11-chrome-stable-1080p --suite probe
devicelab harvest win11-chrome-stable-1080p                                       # on an OS-matched host
```

### 14.6 Acceptance criteria
- The self-check confirms every field the report marks exact, in every realm type, on every M1 profile.
- The quick probe completes in ≤ 150 ms; the full probe in ≤ 1.5 s.

## 15. Reference host pool

### 15.1 Hosts
- Self-hosted Windows, macOS and Linux machines with GPUs from each major vendor (Intel, AMD, NVIDIA, Apple), running full mode for profiles of their own OS, so OS-dependent areas (native theme, text rasterization, fonts, GPU drivers) are measured on the real thing.
- The pool also runs the device-cloud comparisons and the harvest.

### 15.2 Host preparation
| OS | Image | Prepared capabilities |
|---|---|---|
| Linux | Built with Packer from a pinned distribution image | cgroup v2 delegation, bubblewrap, `uhid`, `vhci_hcd` and the USB/IP tools, `v4l2loopback`, PipeWire, NVIDIA or AMD drivers with clock control, Xvfb |
| Windows | Built with Packer, MDM-enrolled | Session user pool, job-object support, Virtual HID Framework and virtual audio drivers, virtual camera source, USB/IP client, GPU drivers with clock control |
| macOS | Apple-silicon hosts running the Virtualization framework | macOS VM images per macOS and Safari version, devicelab MDM enrolment, Xcode with iOS Simulator runtimes |

- Each host runs `devicelab-agent`, which reports its OS, CPU model and benchmark scores, core count, memory, GPU model and driver, prepared capabilities and calibration to `@devicelab/grid`.

### 15.3 Usage
```bash
devicelab grid status                  # hosts, capabilities, load
devicelab grid hosts --gpu nvidia --os windows
devicelab agent install --grid https://grid.internal.test --labels gpu=rtx3060,os=win11
```
```ts
const env = await launch('win11-chrome-stable-rtx3060-1440p', { grid: true });
console.log(env.host);      // { id: 'win-gpu-07', os: 'windows 11 26100', gpu: 'NVIDIA GeForce RTX 3060 Laptop GPU' }
```

## 16. Full mode as the reference
- The parity harness runs the same pages, tests, probe and network scenarios in both engines with the same profile and compares the results.
- Full mode runs on its software path (ANGLE on SwiftShader with `--use-angle=swiftshader`) to compare with lite mode's software rendering, and on the host GPU to compare with lite mode's host-GPU backend.
- When lite mode meets the parity bar for a profile, full mode becomes optional for users of that profile and keeps running in CI as the reference.
- Every profile is also validated on its own physical device from the device farm.

**Usage.**
```bash
devicelab parity win11-chrome-stable-1080p                       # lite vs full, same profile
devicelab parity win11-chrome-stable-1080p --gpu swiftshader     # both engines on the software path
```

## 17. Performance budgets

| Measure | Budget |
|---|---|
| devicelab startup overhead per session, excluding browser launch | ≤ 300 ms |
| Session root creation, including policy, preference and certificate writes | ≤ 50 ms |
| Resource container creation (Linux scope, Windows job) | ≤ 30 ms |
| macOS VM clone and boot to safaridriver ready | ≤ 20 s cold; ≤ 3 s from a suspended VM snapshot |
| Android emulator from snapshot to CDP ready | ≤ 5 s |
| Teardown | ≤ 500 ms |

**Usage.**
```bash
devicelab bench full --profile win11-chrome-stable-1080p     # measures every budget on this host
```

## 18. Exit criteria
- **M1:** Chrome and Edge, with the self-check confirming every field the report marks exact, and resource containers enforcing cores and memory on all three host OSes.
- **M2:** Brave, Firefox over WebDriver BiDi and WebKit, each with a complete applied report; Safari on the macOS host pool.
- Every network knob is confirmed by the network lab in every browser family that has it.
- Startup overhead stays under 300 ms per session, not counting browser launch.
- Every browser in the profile set is acquired, verified and cached on every host platform it runs on.
