# ADR 0003: Full-mode browser acquisition and version pinning

- Status: accepted (owner, 2026-12-25; drafted the same day). Open questions inside take their recommended options
- Records: where each browser version comes from, how it is verified and cached, and how "version" is defined per family (plans/02-architecture.md "ADRs", row 3).

## Context

- **Plan.** plans/04-full-engine.md §2:
  - §2.1: one verified build per profile and host platform, identical bytes everywhere;
  - §2.2: one source per browser;
  - §2.3: the cache manager, with integrity checks, a committed `devicelab.lock`, per-entry locks, LRU garbage collection and offline pulls;
  - §2.4 and §2.5: performance and acceptance.
- plans/02-architecture.md "Versioning and compatibility": every browser version a profile can name stays supported while its binaries are available.
- **Research pins.** research/decisions.md D-001 pins Chrome 159.0.8154.112, Edge 159.0.4402.72, Brave 1.101.67 and Firefox 162.0.1. research/pins.json records those pins plus the beta and ESR versions and each vendor's endpoint.
  - `packages/full/scripts/generate-pinned-data.mjs` turns them into `packages/full/src/data/pinned.generated.ts`. That file also holds `chromiumRevision` and `braveChromiumMajor: 159`.
  - research/release-watch.json and `tools/release-watch/` compare the pins against the vendors.
- **Code.**
  - `packages/full/src/acquisition/detect.ts`: installed-browser detection.
  - `cft.ts`: Chrome for Testing.
  - `vendors.ts`: Edge, Firefox and Brave.
  - `cache.ts`: the cache and the lockfile.
  - `platform.ts`: platform keys.
  - `pe-version.ts`: the Windows version resource reader.
  - `packages/full/src/plan/resolve-browser.ts`: offline resolution while planning.
  - `packages/full/src/session/lifecycle.ts`: the version read-back.
  - Tests: `packages/full/test/acquisition.test.ts`, `cache.test.ts`, `pinned-data.test.ts`.
- **Related findings.**
  - research/decisions.md D-011: GPU identity no longer comes from switches. It does not affect acquisition, but it is the reason the devicelab Chromium build (ADR 15) is a separate browser source.
  - research/gpu-dataset/phase0-plan.md §8.2 item 5: the dev host has Chrome 158, not the pinned 159.

## Decision

### 1. What "version" means per family

| Family | `browser.version` in a profile | Engine version | How the Chromium major is known |
|---|---|---|---|
| Chrome, Chromium | Four-part `159.0.8154.112` | Same | First component |
| Edge | Four-part `159.0.4402.72` | Same | First component |
| Brave | Brave's product version `1.101.67` | `159.1.101.67` on Windows (the version resource; `splitBraveVersion()`) | From the engine version when it is read from an install. Offline, from `braveChromiumMajor` in the pinned data, which is exact only for the pinned Brave release; other releases get a warning |
| Firefox | Mozilla's product string: `162.0.1`, `163.0b6`, `153.9.0esr` | Same | n/a (Gecko) |

**Accepted version specs.**
- `exact`: a four-part number.
- `major`: digits only. Resolves to the newest Chrome for Testing build of that major for the platform, and the planner warns that it is not exact.
- `channel`: `stable`, `beta`, `dev` or `canary`. For Firefox also `esr`, and for Brave also `nightly`.
- `pinned`: the research pin.

Relative aliases such as `stable-1` belong to the release watcher; Chrome for Testing resolution rejects them (`cft.ts`).

### 2. Two resolution stages
- **Planning is offline** (`resolve-browser.ts`). A channel alias resolves to the **research pin** in `pinned.generated.ts`, not to the vendor's current release. `launch --dry-run` and plan tests therefore need no network.
  - The planner warns when the browser's Chromium major (or Firefox version) differs from the revision the mechanism data was extracted at (`CHROMIUM_DATA_MAJOR` = 159). The plan's browser resolution records `mechanismDataMatchesVersion: false`.
- **Acquisition is online** (`cft.ts`, `vendors.ts`). It resolves the spec against the vendor endpoint named in the pins, and the cache then pins the bytes.
- **(deviation)** plans/04 §2.1 says a channel "resolves to one [version] on the day the session runs". Today the planner resolves it on the day the pins were generated. Moving the pins forward is the release watcher's job.

### 3. One source per browser

| Browser | Resolver | Index used | Artifact | Digest source |
|---|---|---|---|---|
| Chrome | `ChromeForTesting` | `last-known-good-versions.json` (channels) and `known-good-versions-with-downloads.json` (URLs), both in the Chrome for Testing directory | ZIP per platform. Chrome for Testing artifacts are `chrome`, `chromedriver` and `chrome-headless-shell`; platforms are `linux64`, `mac-arm64`, `mac-x64`, `win32` and `win64` | None published, so trust on first download, recorded in the lockfile |
| Chromium | Resolved like Chrome for Testing, with a warning | – | – | – |
| Edge | `resolveEdge` | `edgeupdates.microsoft.com/api/products`: Windows MSI, macOS PKG (universal), Linux DEB (x64) | Exact version if the API still lists it, else the newest for the channel | The API artifact `Hash`, normalised to lower-case hex (it has been seen as base64 or hex) |
| Brave | `resolveBrave` | GitHub Releases API, `releases/tags/v<version>` | `win32-<arch>.zip`, `.dmg` or `amd64.deb` | GitHub's `sha256:` asset digest when present, else trust on first download |
| Firefox | `firefoxArchive` | `archive.mozilla.org/pub/firefox/releases/<v>/<platform>/<locale>/` | `Firefox Setup <v>.exe`, `.dmg` or `.tar.xz` | `SHA512SUMS` (`parseChecksums`) |
| Local install | `detectInstalledBrowsers` | Conventional install paths on Windows, macOS and Linux | The installed browser, never started for detection | None. The source is recorded as `local-install` |

- **Detection.** Versions are read from files: the Windows `VS_FIXEDFILEINFO` resource (falling back to the version-named directory), macOS `Info.plist`, and Firefox `application.ini`. On Linux only, an opt-in `--version` probe reads the version of Chromium-family browsers.
- **Version check after launch.** The `browser.version` report entry is checked against the running product. A mismatch lowers it to `approximate` with the deviation stated (`lifecycle.ts`). Brave is excluded from this check, because the Brave version cannot be compared with the product string.
- **Not implemented, recorded here so the gap is visible:**
  - Chromium snapshot builds by revision;
  - Safari images, WebKit builds and mobile sources;
  - the devicelab Chromium source (ADR 15). `devicelab-chromium` is accepted by `@devicelab/schema` and `@devicelab/rules` but is not a `BrowserName` in `@devicelab/full`.

### 4. Cache and lockfile (`cache.ts`)
- **Layout.** `<root>/browsers/<browser>/<version>/<platform>/` holds the extracted build plus `.devicelab-meta.json`. Lock files live in `<root>/locks/` and work directories in `<root>/tmp/`.
  - `<root>` is `DEVICELAB_CACHE`, else `~/.cache/devicelab`.
  - Platform directories are `win64`, `win32`, `win-arm64`, `linux64`, `linux-arm64`, `mac-arm64` and `mac-x64`.
  - Chrome for Testing has no Windows Arm64 or Linux Arm64 builds, so `cftPlatform()` returns none for those hosts.
- **Lockfile.** `{ lockfileVersion: 1, entries }`, keyed `browser@version/platform`. Each entry holds `url`, `sha256`, optional `sha512`, `size`, optional `signer`, `digestSource` (`vendor` or `first-download`) and `recordedAt`. Entries are written sorted, through an atomic rename.
  - The default path is `<root>/devicelab.lock`. A project lockfile is used by passing `lockfilePath`.
- **Install order.**
  1. Download into a work directory under the cache root.
  2. Hash the archive (SHA-256, and SHA-512 when the vendor digest is SHA-512).
  3. Compare in this order: the lockfile entry if present, else the vendor digest if present, else record the digest (trust on first download). A mismatch throws `EB_INTEGRITY`.
  4. Extract, and check that the expected executable is present.
  5. Run the injected `SignatureVerifier`. `invalid` throws `EB_INTEGRITY`; `not-checked` is recorded in the metadata.
  6. Compute a tree digest over the sorted pairs of (relative path, file SHA-256).
  7. Move into place with an atomic rename.
  8. Append the lockfile entry if there was none.
- **`verify()`** re-hashes an installed tree against the tree digest recorded at install time.
- **Concurrency.** Concurrent installs of one entry in a process share one promise. Across processes, an exclusive lock file created with `open(…, 'wx')` serialises installs. A lock older than 30 minutes is treated as abandoned, and a waiter that sees finished metadata returns at once.
- **Garbage collection.** `gc({ maxBytes, keep })` evicts the least recently used entries above the budget. It never removes a lockfile entry or a key in `keep`. A cache hit updates `lastUsed`.

### 5. Pins
- research/pins.json is the single source of the default versions and endpoints. Code reads them only through the generated `PINNED` object. Changing a pin means editing pins.json (a research decision, D-001) and regenerating.

## Alternatives considered
- **Resolve channels live during planning.** Plans would match plans/04 §2.1 literally, but dry runs and plan tests would need the network and would change from day to day. Kept for acquisition only.
- **Download the newest Chrome binaries from the Chrome download page, or use system installs only.** Rejected: neither gives a reproducible, version-addressed build. Local installs remain a supported source for developers, labelled `local-install`.
- **OS file locks** (`flock`, `LockFileEx`) with shared reader locks, as plans/04 §2.3 says. Node has no portable binding. The `wx` lock file plus the in-process promise covers the main §2.5 criterion (50 concurrent requests, one download) within one machine. Readers take no lock, so a garbage-collection pass running alongside a session could remove its build. That is acceptable only while garbage collection is a manual command.
- **Trusting Chrome for Testing over TLS without recording a digest.** Rejected: §2.5 requires that a tampered artifact fails verification. Without a vendor digest, the first download's digest is the reference.

## Consequences
- **What works end to end today:** Chrome for Testing ZIPs on `win64`, `win32`, `linux64` and macOS; Brave ZIPs on Windows; Firefox `tar.xz` on Linux.
  - The extractor (`systemExtractor`) handles only `zip` and `tar.xz`. MSI, PKG, DMG, DEB and the Firefox Windows `.exe` installer throw `EB_COMPONENT_MISSING`, so Edge on every OS and Firefox on Windows and macOS cannot be installed through the cache yet. They can run as `local-install`.
- **Code signatures are not checked by default** (`noSignatureCheck`). The metadata records `not-checked`, and the report must not claim a verified signature.
- **The Mozilla checksums are not fully verified.** The GPG signature of `SHA512SUMS.asc` is not checked, and nothing in the install path fetches `SHA512SUMS` yet: the caller must parse it and pass the digest.
- **Unverified response shapes.** The Edge `Artifacts` fields and Brave's asset names are not checked against a live response (`vendors.ts` header). They must be confirmed before the first real download.
- **Old Edge versions.** The Edge update API keeps only recent releases, so an old Edge version a profile names cannot be fetched again unless devicelab mirrors it. This conflicts with plans/02 "Versioning" for Edge.
- **Error codes.** `EB_INTEGRITY` and `EB_NETWORK` exist in `packages/full/src/errors.ts` but not in the plans/02 "Error model" list. ADR 10 or an error-model update should list them.
- **Brave's Chromium major.** Every Brave version other than the pinned one is planned with the pinned Chromium major and a warning.

## Open questions
1. **When channels resolve.** Should `stable` resolve to the research pin (reproducible, as today) or to the vendor's current release on the day of the session (plans/04 §2.1)? If the latter, the plan records the live version, and offline planning needs an explicit `--pins` mode.
2. **Lockfile location.** Should the default lockfile be per project and committed (plans/04 §2.3) rather than in the cache root? A project path would mean one lockfile per repository, found by searching upward from the profile directory.
3. **Signature verification.** Implement Authenticode (`WinVerifyTrust` through a native helper, or PowerShell `Get-AuthenticodeSignature`), `codesign` and `spctl`, GPG for Mozilla, and `apksigner`, or accept digest-only verification for a first release?
4. **Installer formats.** Extract MSI (`msiexec /a` administrative install, or `lessmsi`), PKG, DMG and DEB without installing system-wide, or use Edge's and Firefox's portable archives where they exist?
5. **Mirroring.** Should devicelab mirror vendor artifacts that vendors remove (old Edge releases), and under what redistribution terms?
6. **Brave major mapping.** Generate a Brave release → Chromium version table from `brave-core` tags, so offline planning is exact for every Brave release?
7. **Local installs.** Are `local-install` sessions acceptable in CI, or only on developer machines? They are not reproducible across machines, and the dev host's Chrome 158 shows that installed versions drift from the pins.
8. **Readers and garbage collection.** Add shared reader locks, or a "last used within N minutes" guard, before garbage collection runs automatically? Also decide the default budget (30 GB in plans/04; no default in code).
