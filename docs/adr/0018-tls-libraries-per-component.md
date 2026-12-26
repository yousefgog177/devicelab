# ADR 0018: TLS libraries per component

- Status: proposed (drafted 2026-12-26, needs owner review); the current code follows it in full mode (each browser's own TLS library, with TLS 1.2/1.3 bounds through stock Chromium switches) and in the network lab's v1 servers and Node clients (the OpenSSL that Node links). No lite transport other than Node's own stack exists, and no lab server runs on BoringSSL, rustls or NSS
- Records: the TLS library each transport, lab server and helper uses, and how its version is tracked (plans/02-architecture.md "ADRs", row 18). It also settles the profile-schema question of research/decisions.md D-007, which ADR 9 §5 left to ADRs 18 and 19.
- Scope: browser-environment emulation for testing. Nothing in this ADR concerns hiding automation or detection, and no part of it is about imitating another client's handshake.

## Context

- **Plans.**
  - plans/02-architecture.md "Core interfaces → `NetTransport`": `stack { name, version, tls: 'boringssl' | 'nss' | 'openssl' | 'apple', quic? }`. "Packages": `@devicelab/netlab` (TLS servers in `crates/netlab-tls`) and `@devicelab/lite-net` (transports `cronet`, `gecko-components`, `apple`, `node`). "Rust crates": `crates/lite-net-cronet`, `crates/netlab`, `crates/netlab-tls` ("BoringSSL, OpenSSL and rustls, each scenario naming the library it needs"). "Native build and distribution": C++ components build at the revision in `third_party/pins.json`. "Security model of devicelab itself": the lab CA's keys are generated per run and held in memory.
  - plans/11-networking-tls-and-security.md §2.3 (one TLS library per transport: BoringSSL, OpenSSL, NSS, Apple's stack), §2.4–§2.7 (component tables with "Source and version tracking": BoringSSL as the "DEPS-pinned revision of the same tag", NSS as "the NSS version pinned by the release", OpenSSL as "the 3.x release Node links", Apple's stack per macOS release), Part 4 introduction (lab servers on BoringSSL, OpenSSL and rustls), §4.6 (TLS behaviour per family and transport), §4.7 (cipher-suite surfaces per library), **§4.9 "TLS libraries compared (ADR 18)"** (property table and the "Which component uses which" diagram), §4.13 (ECH), §11.1 and §11.3 (lab TLS front ends), §11.6 (ClientHello capture hooks per library: `select_certificate_cb`, `SSL_CTX_set_client_hello_cb`, rustls `Acceptor`), Part 14 (BoringSSL, OpenSSL 3.5 and rustls with `aws-lc-rs` "vendored and pinned" for the lab), Part 15 (M2: lab v1 on BoringSSL, OpenSSL and rustls).
  - plans/08-validation.md "TLS and HTTP validation → Technologies and components": lab libraries "at their latest releases"; "Lab self-conformance" (testssl.sh, tlsfuzzer); "Handshake parity of lite transports" (`node` is validated on outcomes only and labelled as Node's own OpenSSL handshake).
  - plans/01-research.md R8 "Questions: TLS-library internals" (per library: linked by, API model, QUIC integration, key exchange, ECH, certificate compression, configuration surface, verifier, legacy range), exit checks R8.3 and R8.5, and "Feeds ADRs 9, 18 and 19".
- **Research.**
  - research/network.md header pins: BoringSSL `7968531b…` (Chromium 159.0.8154.112 `DEPS` line 345), NSS `NSS_3_134_RTM` (Firefox 162), OpenSSL `openssl-3.6.5`, rustls `v/0.23.49`. §4 and research/network/tls-libraries.json fill the R8 table with sources; cells marked *probe* (Apple's groups, ECH and certificate compression) are unverified.
  - research/network.md findings 4–6: default key shares differ per library (Chrome 159 X25519MLKEM768 + X25519; Firefox 162 mlkem768x25519 first; OpenSSL 3.5+ and rustls with `aws-lc-rs` also prefer the hybrid group). Chrome registers only brotli for certificate compression, Firefox zlib, brotli and zstd. OpenSSL 3.6.5 has no ECH and rustls has client-side ECH only, so a lab ECH server needs BoringSSL or NSS.
  - research/components/{boringssl,nss,neqo,quiche,cronet}.json: a `versionMap` per browser version (for example `chrome-159` → BoringSSL `7968531b…`, `firefox-162` → NSS 3.134), written from `DEPS`, `moz.yaml` and NSS `TAG-INFO` by `tools/collectors/deps-map`. Edge's mapping is assumed from the Chrome pin and marked unverified there. Every build status is `needs-build`.
  - research/decisions.md **D-007**: at Chromium 159 the policies `SSLVersionMin` (66–97), `SSLVersionMax` (58–74) and `PostQuantumKeyAgreementEnabled` (116–146) are out of support, and `//net` refuses versions below TLS 1.2. **D-008**: Cronet's native C API is gone at 159; ADR 9 proposes the `chromium-net` transport instead.
  - research/network/net-knobs.json also records the switches `chromium.switch.ssl-version-min` and `chromium.switch.ssl-version-max` at 159 (`chrome/common/chrome_switches.h` lines 704 and 707: "tls1.2" or "tls1.3"), with `mapped: false`. D-007 does not mention them.
- **Code.**
  - `packages/netlab/src/server.ts`: one lab server per scenario on `node:https` or `node:http2`, so its TLS is `node:tls` over the OpenSSL that Node links (3.5.6 in Node 24.16.0 on this PC, per `packages/netlab/README.md`). A TCP front hands each socket to the TLS server. The connection log records SNI, ALPN, TLS version and cipher, but not the library, the group or the ClientHello. `src/scenario.ts` allows `TLSv1.2` and `TLSv1.3` only.
  - `packages/netlab/src/pki.ts`: keys come from `node:crypto`, but certificates are signed by the `openssl` command line (`NETLAB_OPENSSL`, then the Git for Windows copies, then `PATH`). It needs OpenSSL 3.4 or newer for `-not_before` / `-not_after` (docs/adr/notes/ci.md). Its version is not recorded.
  - `packages/netlab/src/probe.ts`: Node clients (`https`, `http2`), so OpenSSL again. `src/browser.ts`, `src/chromium.ts` and `src/browser-expectations.ts` drive Chromium-family browsers over CDP. `packages/netlab/BROWSER-RESULTS.md`: 44/44 expectations pass in Edge 159.0.4402.78. The rows `tls12-only` and `alpn-negotiation` show `--ssl-version-min=tls1.3` and `--ssl-version-max=tls1.2` taking effect.
  - `packages/netlab/README.md` "Blocked: Encrypted Client Hello": `node:tls` has no ECH API and OpenSSL 3.5.6 has no ECH, so a lab ECH server needs BoringSSL or another ECH-capable stack.
  - `packages/lite/src/fetch.ts` and `src/page.ts`: lite loads documents and runs `window.fetch` over Node's `fetch()` (undici), so its TLS is Node's OpenSSL. `src/report.ts` reports `transport: 'node'`, and its `components` map lists `jsdom`, `node` and `v8`, not OpenSSL.
  - `packages/full/src/plan/chromium.ts` (`tlsVersion`): TLS 1.2 and 1.3 bounds go to `--ssl-version-min` / `--ssl-version-max` with `expected: 'exact'`. TLS 1.0 and 1.1 go to the old policies, or become `unsupported` with D-007 as the reason. `PostQuantumKeyAgreementEnabled` is used where the policy is supported, `on` falls back to the browser default, and `off` is `unsupported`. `packages/full/test/network.test.ts` covers the switches. `packages/full/src/plan/firefox.ts` maps the same fields to Firefox preferences.
  - `packages/rules/src/rules/network.ts`: `net.tls-version-supported` checks only the policy's `supported_on`. It therefore **fails any** `minVersion` or `maxVersion` on Chrome, Chromium, Brave and `devicelab-chromium` 159, TLS 1.2 included (`packages/rules/test/network.test.ts`, "fails a TLS minimum on Chrome 159"). Edge is outside the rule's browser set because its policy data is not bundled. The full-mode switch path is therefore reachable for Edge profiles, but a Chrome 159 profile that sets a bound fails resolution first.
  - There is no `crates/` directory. No code links BoringSSL, rustls or NSS.
- **Related ADRs.** ADR 9 (transports, `chromium-net`, §3 "defaults are reproduced, not configured", §5 D-007 knobs). ADR 10 (statuses, reasons `no-mechanism` and `version-mismatch`). ADR 15 (the devicelab Chromium build). ADR 19 (QUIC stacks, which drive TLS through these libraries).

## Decision (proposed)

### 1. The rule: a client handshake comes from the family's own library
- Every client-side TLS handshake in a session comes from the TLS library that the profile's browser links, **at the revision that browser version pins**. devicelab does not pin these libraries separately; it derives them from the browser version.
- A transport that is not the family's own (`node` for a Chrome profile) uses its own library openly. Its handshake entries are `approximate` with `version-mismatch` (ADR 9 §3), and its identity names that library.
- No transport configures one library to look like another family's library. Key shares, extension order, GREASE and certificate compression are whatever the real library does (ADR 9 §3).

### 2. Library per component

| Component | TLS library | Revision comes from | State on `main` |
|---|---|---|---|
| Full mode: Chrome, Edge, Brave, devicelab Chromium | BoringSSL inside the browser | Chromium `DEPS` `boringssl_revision` of the browser's tag | In use (the browser) |
| Full mode: Firefox | NSS (+ `nss-rs` for neqo) | Firefox release (`security/nss/TAG-INFO`, `moz.yaml`, `Cargo.lock`) | In use (the browser) |
| Full mode: Safari | Apple's stack | macOS / iOS version | Not used on this PC |
| Lite `chromium-net` (ADR 9 option C) | BoringSSL, built in the same Chromium tree as `//net` | Same `DEPS` revision | Not built |
| Lite `gecko-components` | NSS from the Firefox release's `xpcshell` host | Same as full-mode Firefox | Not built |
| Lite `apple` | Apple's stack in `devicelab-net-apple` | The helper's macOS version | Not built |
| Lite `node` | OpenSSL that Node links | `process.versions.openssl` | In use through Node's `fetch()`, not reported |
| Lab v1 servers and Node probes (`packages/netlab`) | OpenSSL that Node links (`node:tls`) | `process.versions.openssl` | In use |
| Lab TLS front ends (`crates/netlab-tls`) | BoringSSL first, then rustls (`aws-lc-rs`); OpenSSL stays covered by the v1 servers | `Cargo.lock` and `third_party/pins.json`, per devicelab release | Not built |
| Lab certificate issuing (`pki.ts`) | `openssl` command line ≥ 3.4 | Whatever is on the host | In use; version not recorded |

- **BoringSSL first in the lab.** It is the only library on the plans/11 list that serves ECH (finding 6) and ALPS (§4.8), and it is Chrome's own peer library. rustls follows for "another implementation" coverage. A second OpenSSL front end in Rust is not needed while the Node-based servers cover OpenSSL, including TLS 1.0 and 1.1 at `@SECLEVEL=0` once the scenario format allows them.
- **NSS as a server** comes only through neqo-server for QUIC (ADR 19). A TCP NSS server is not planned. If BoringSSL's ECH server is not enough, NSS (`SSL_SetServerEchConfigs`) is the fallback.

### 3. How versions are tracked
- **Family libraries:** from the browser version, through `tools/collectors/deps-map` into `research/components/*.json` (`versionMap`), which exists today. A browser pin change moves the library revision with it. `research/pins.json` stays a list of browser pins and gets no library entries.
- **Node's libraries:** read at run time (`process.versions.openssl`), never assumed. They go into the report's `components` map and into the transport identity (`node 24.16.0, OpenSSL 3.5.6`).
- **Lab libraries:** pinned per devicelab release (`Cargo.lock` for the crates, the Node version for v1 servers) and moved by the release watcher, not "latest" as plans/08 has it. Recorded outcomes (plans/11 §11.8) must be reproducible (§11.10), and a library change can change a server's behaviour. Every lab connection record names the library and its version, and `devicelab netlab libs` lists them (plans/11 §4.9 "Usage").
- **The lab's `openssl` CLI** is a certificate-issuing tool, not a TLS endpoint. Its `openssl version` output is written into the run's PKI record.

### 4. D-007: what the profile fields mean per family (the schema question ADR 9 §5 deferred)
- **Keep all three fields in the schema** (`packages/schema/src/sections.ts` already keeps them and leaves the decision to rules).
- **`tls.minVersion` / `maxVersion` = 1.2 or 1.3 on Chromium 159:** applied with the stock switches `--ssl-version-min` / `--ssl-version-max`, as full mode does today. A real Chrome 159 can be put into that state, which BROWSER-RESULTS.md shows for Edge 159. D-007's "no Chromium mechanism" therefore holds only for policies. `net.tls-version-supported` must accept these values when the switch exists (a rules change, not made here). Under ADR 9, `chromium-net` then applies the same bounds through `//net`'s SSL configuration, with the same mechanism name (this amends ADR 9 §5 for the two version fields).
- **TLS 1.0 / 1.1 on Chromium ≥ 98:** `unsupported` / `no-mechanism`, and the rule keeps rejecting them, because `//net` refuses versions below 1.2.
- **`postQuantumKeyAgreement` on Chromium ≥ 147:** `default` and `on` are the browser default; `off` is rejected by `net.pq-supported`, as today. Whether a `base::Feature` or switch can turn the hybrid group off at 159 is **unverified**. Neither the stock browser nor the devicelab build (ADR 15 covers device hooks only) gets one in this ADR.
- **Firefox** uses `security.tls.version.min/max` and `security.tls.enable_kyber`; **`node`** uses OpenSSL options (`minVersion`, `maxVersion`, `ecdhCurve`) under its `approximate` status.

### 5. Reporting
- `NetTransport.stack.tls` keeps the plans/02 enum, and `stack` gains `tlsVersion` (a revision or release string). `network.transport`'s `mechanismDetail` names the library and revision (for example `chromium-net 159.0.8154.112, BoringSSL 7968531b`).
- The lite report adds `openssl` to `components` while lite runs on Node's stack.
- Lab connection records gain `library` and `libraryVersion`.

## Alternatives considered
- **One library for every lite transport** (OpenSSL or rustls), configured per family. This would be one build, but the result would not be the family's verifier, error names, ALPS, certificate-compression set or key-share behaviour, and it goes against "use the components real browsers use" (plans/05 "Strategy"). Rejected.
- **The lab on Node's OpenSSL only.** This works today and needs no toolchain, but gives no ECH server, no ALPS, no BoringSSL peer and no QUIC. It is kept as the v1 lab and as the OpenSSL coverage, not as the end state.
- **Lab libraries at their latest releases (plans/08).** Rejected for reproducibility (§3).
- **Library pins in `research/pins.json`.** They would duplicate what `DEPS` and the release's own files already fix, and could drift from the browser. Rejected in favour of `deps-map`.
- **Treating D-007 as "drop the fields".** That would lose Firefox's working preferences and the Chromium switches that work. Rejected.

## Consequences
- `crates/netlab-tls` brings a Rust toolchain and a BoringSSL build into the repository (the `boring` crate builds BoringSSL with CMake; its Windows requirements are unverified on this PC). ADR 1's tooling and the CI notes need a Rust row when it lands.
- A host has two OpenSSLs: Node's linked library (TLS) and the CLI (issuing). CI's "OpenSSL 3.4+" step applies to the CLI only.
- Code changes follow from acceptance, none made here: `net.tls-version-supported` accepts switch-backed 1.2/1.3 bounds; `packages/lite/src/report.ts` adds `openssl` to `components`; `packages/netlab/src/server.ts` connection records name the library; `pki.ts` records the CLI version.
- ADR 9 §5 should be amended for the two version fields after acceptance. plans/08's "latest releases" and research/decisions.md D-007 need updating by their owners; this ADR edits neither.

## Open questions
1. **D-007 version bounds.** Accept the stock switches as the Chromium 159 mechanism for 1.2/1.3 and relax `net.tls-version-supported` (recommended)? Or keep rejecting every bound on Chrome 159, which leaves full mode's switch path reachable only for Edge?
2. **Post-quantum off on Chromium 159.** Keep `off` rejected (recommended), or look for a feature switch and, if one exists, use it in both full mode and `chromium-net`?
3. **Lab pinning.** Pin lab libraries per devicelab release (recommended), or follow plans/08's "latest releases"?
4. **First Rust lab library.** BoringSSL first, for ECH and ALPS (recommended), or rustls first, because it is pure Rust and builds more easily on Windows?
5. **Certificate issuing.** Keep the `openssl` CLI and record its version (recommended), or issue X.509 in process with a JavaScript library to drop the host requirement (a new dependency)?
6. **Edge in the rules.** Bundle Edge's policy data so `net.*` rules cover Edge (recommended), or keep Edge outside them?
