# R8: Network stacks, TLS and certificates (first pass, 2026-12-20)

Research sub-agent output for track R8 of `plans/01-research.md`. Review state: **draft** (nothing here is cross-checked yet).
Pins: Chromium `159.0.8154.112` (stable; beta `161.0.8219.4` for error and root-store tables), Firefox `FIREFOX_162_0_1_RELEASE` (ESR `FIREFOX_153_9_0esr_RELEASE` and beta `FIREFOX_163_0b6_RELEASE` for error and root-store tables), BoringSSL `7968531b8f882e3ab4c38fac8d8674231f40442e` (from Chromium `DEPS` line 345), QUICHE `ac027f3065b8dcdf268386040785a5dc759f79a9` (`DEPS` line 447), NSS `NSS_3_134_RTM` (Firefox 162), OpenSSL `openssl-3.6.5`, rustls `v/0.23.49`, Apple documentation retrieved 2026-12-20.

Machine-readable records are in `research/network/*.json` (schemas in `research/schemas/`). This file explains them and cites the same sources in short form: `cr:` = chromium/src at 159.0.8154.112, `ff:` = mozilla-firefox/firefox at FIREFOX_162_0_1_RELEASE, `bs:` = BoringSSL at the DEPS commit, `os:` = openssl-3.6.5, `rs:` = rustls v/0.23.49.

## 1. Findings that change the plan

1. **Chromium 159 has no TLS version or post-quantum policy.** `SSLVersionMin` is `supported_on chrome.*:66-97`, `SSLVersionMax` `58-74`, `PostQuantumKeyAgreementEnabled` `116-146`; all are `deprecated: true` (cr: `components/policy/resources/templates/policy_definitions/Miscellaneous/SSLVersionMin.yaml`, `SSLVersionMax.yaml`, `PostQuantumKeyAgreementEnabled.yaml`). The browser code still reads `prefs::kSSLVersionMin/Max` (cr: `chrome/browser/ssl/ssl_config_service_manager.cc` 139-141, 292-303), but //net rejects anything below TLS 1.2 (cr: `net/socket/ssl_client_socket_impl.cc` 747-757; defaults TLS 1.2-1.3 in `net/ssl/ssl_config.cc` 13-14). The profile rows `tls.minVersion`, `tls.maxVersion` and `tls.postQuantumKeyAgreement` in `plans/03-profiles-and-data.md` section 1.11 therefore have **no supported Chromium mechanism at 159**. The rules `net.tls-version-supported` and `net.pq-supported` must reject them for Chromium 159 unless an devicelab Chromium build adds a switch. The plan's sample record (`SSLVersionMin`, since 66) is correct only for Chromium 66-97.
2. **Cronet's native C API is gone from the pinned tag.** `components/cronet/native/` exists at 145.0.7632.159 but not at 159.0.8154.112, where `cronet_package` depends only on `//components/cronet/android` (cr: `components/cronet/BUILD.gn` 94-97; directory listings in `.cache/sources/r8-stacks/`). README: "Cronet is the networking stack of Chromium put into a library for use on Android"; iOS was dropped in M108 (cr: `components/cronet/README.md` 1-9). Exit check R8.4 ("Cronet's native build succeeds for the newest stable milestone on Windows, macOS and Linux") cannot be met as written. It needs an ADR choosing between (a) pinning Cronet to the last milestone that has `native/` and accepting version skew, (b) carrying `native/` as an devicelab patch, or (c) embedding //net directly.
3. **Socket limit per proxy chain is 128, not 32.** Per group 6, per pool 256 (cr: `net/socket/client_socket_pool_manager.cc` 40-66). Firefox: 6 per server, 32 per proxy, 900 total on desktop (ff: `modules/libpref/init/all.js` 1124-1145).
4. **Default key shares.** Chrome 159 sends X25519MLKEM768 and X25519 key shares (P-256 and P-384 are offered without shares) (cr: `net/ssl/ssl_config_service.cc` 19-38). Firefox 162 offers mlkem768x25519 first (pref `security.tls.enable_kyber`, default true) (ff: `security/manager/ssl/nsNSSIOLayer.cpp` 1595-1624). OpenSSL 3.5+ sends X25519MLKEM768 and X25519 by default (os: `CHANGES.md` 1805-1811). rustls (aws-lc-rs) prefers X25519MLKEM768 (rs: `rustls/src/crypto/aws_lc_rs/mod.rs` 250-270). Apple turns on quantum-secure TLS by default in URLSession and Network.framework from OS 26 (Apple Platform Security guide).
5. **Certificate compression differs by browser.** Chrome registers brotli only (cr: `net/ssl/cert_compression.cc` 44-50). Firefox registers zlib, brotli and zstd (ff: `nsNSSIOLayer.cpp` 1626-1660). This is a JA4-visible difference the lab can test.
6. **No ECH in OpenSSL 3.6.5**, and rustls has client-side ECH only, so the lab's ECH server has to be BoringSSL (`SSL_CTX_set1_ech_keys`) or NSS (`SSL_SetServerEchConfigs`).
7. **Firefox's HSTS preload list (127,116 hosts) is larger than Chromium's (95,543)**, with 89,008 force-HTTPS hosts in both. Firefox's list expires 2027-04-02. 58 TLD-level entries are preloaded in Chromium (e.g. `dev`, `app`, `foo`, `bank`), so lab hostnames must avoid them.

## 2. Stacks

### 2.1 Cronet (Chromium //net as a library)
- **Scope at the pin:** Android only (see finding 2). At 145.0.7632.159 the C API was `components/cronet/native/include/cronet_c.h`, generated from `native/cronet.idl`, and non-Android `cronet_package` copied the native headers plus a sample (`native/sample/main.cc`) (cr@145: `components/cronet/BUILD.gn` 98-230).
- **Build recipe (needs-build):** `./components/cronet/tools/cr_cronet.py gn [--release]` then `autoninja -C <out_dir> cronet_package`. Outputs go to `<out_dir>/cronet/`, native libraries under `libs/` (cr: `components/cronet/build_instructions.md` 19-75). For desktop, use the same steps at 145.0.7632.159 and add `cronet_native_unittests`. The full recipe is in `stack-internals.json#cronet.build.recipe`.
- **Configuration inputs:** `UrlRequestContextConfig` takes an experimental-options JSON (host-resolver rules, QUIC parameters) (cr: `components/cronet/url_request_context_config.cc`). How trust anchors and client certificates are passed through the C API is *unverified*: read the 145 IDL before the ADR.

### 2.2 What lives in //net, and what Cronet does not get
| Behaviour | Layer | Where (cr:) | Consequence for devicelab's fetch-semantics layer |
|---|---|---|---|
| TLS, HTTP/1.1/2/3, QUIC, socket pools, Alt-Svc, HSTS preload/state | //net | `net/http/transport_security_state.h` 73; `net/quic/quic_session_pool.h` 346 | In Cronet |
| Certificate verification (Chrome Certificate Verifier) | //net proc, created in cert-verifier service | `net/cert/cert_verify_proc_builtin.h` 64; `services/cert_verifier/cert_verifier_creation.cc` 211 | In Cronet, but Cronet must be given the Chrome Root Store and trust settings |
| CT policy enforcement | component | `components/certificate_transparency/chrome_ct_policy_enforcer.h` 52 | **Supply**: Cronet has no CT enforcement by default |
| CRLSet | //net format + browser component updater delivery | `net/cert/crl_set.h` 30; `chrome/browser/component_updater/crl_set_component_installer.cc` 35-143 | **Supply** a CRLSet file |
| HTTPS-Upgrades / HTTPS-First | browser (URLLoader interceptor) | `chrome/browser/ssl/https_upgrades_interceptor.h` 47 | **Supply** |
| Local/Private Network Access | network service | `services/network/local_network_access_checker.h` 49 | **Supply** |
| Network service hosting //net contexts | network service | `services/network/network_service.h` 100 | n/a |

### 2.3 Firefox: Necko, neqo, NSS
- TLS runs in NSS through PSM's `nsNSSIOLayer`. HTTP/3 runs in neqo 0.36.0, whose TLS goes through the `nss-rs` crate 0.16.2 (ff: `third_party/rust/neqo-transport/Cargo.toml` 16, 240-241; `third_party/rust/nss-rs/Cargo.toml` 16). neqo drives NSS with `SSL_SecretCallback` and `SSL_RecordLayerData`/`SSL_RecordLayerWriteCallback` (ff: `third_party/rust/nss-rs/src/secrets.rs` 21-27, `src/agentio.rs` 67-128).
- Certificate path building uses mozilla::pkix `BuildCertChain` through `NSSCertDBTrustDomain` (ff: `security/certverifier/CertVerifier.cpp` 36-184).
- **Build recipes (needs-build):** NSS `./nss/build.sh -o` per `security/nss/readme.md`; neqo `cargo build --release` with `NSS_DIR` (see `stack-internals.json`).

### 2.4 Apple: URLSession, Network.framework, WebKit NetworkProcess
- URLSession allows 6 HTTP/1.1 connections per host per session by default; HTTP/2 and later ignore the setting (Apple docs: `URLSessionConfiguration.httpMaximumConnectionsPerHost`).
- HTTP/3 is discovered via Alt-Svc/HTTPS records, or raced directly when `URLRequest.assumesHTTP3Capable` is true (default false, macOS 11.3+). Network.framework's QUIC is `NWProtocolQUIC` (macOS 12+).
- The negotiated protocol can be read back via `URLSessionTaskTransactionMetrics.networkProtocolName` (ALPN id) and `negotiatedTLSProtocolVersion`.
- WebKit wraps URLSession in `NetworkSessionCocoa` and implements ITP in `ResourceLoadStatisticsStore` (WebKit commit `b70ba622…`, not yet mapped to a Safari tag).
- The macOS helper is a Swift CLI over URLSession/Network.framework. Its recipe is in `stack-internals.json#apple-cfnetwork.helper.build` (needs-build on macOS).

## 3. HTTP and QUIC stack internals (`network/stack-internals.json`)
| Stack | Item | Value | Source |
|---|---|---|---|
| //net | Sockets per group / pool / proxy chain | 6 (WebSocket 255) / 256 / 128 | cr: `net/socket/client_socket_pool_manager.cc` 40-66 |
| //net | HttpStreamPool (Happy Eyeballs v3) | 6 per group, 256 per pool; `kHappyEyeballsV3` disabled by default | cr: `net/http/http_stream_pool.h` 96-141; `net/base/features.cc` 136 |
| //net | Job controller | main (TCP) job raced with alternative (QUIC) job; main delayed when a SPDY session is available | cr: `net/http/http_stream_factory_job_controller.cc` 143-239, 653 |
| //net | QUIC versions | RFCv1 by default (QUICHE supports 4, incl. RFCv2) | cr: `net/quic/quic_context.h` 23-46; quiche `quic_versions.cc` 42-117 |
| //net | Broken Alt-Svc backoff | 300 s initial, doubled per break up to shift 18, min 1 s | cr: `net/http/broken_alternative_services.cc` 24-51 |
| //net | HTTP/2 SETTINGS | ENABLE_PUSH 0, INITIAL_WINDOW_SIZE 6 MiB, session window 15 MiB, max concurrent streams 100 initial / 256 cap | cr: `net/http/http_network_session.cc` 48-84; `net/spdy/spdy_session.h` 78-84; `spdy_session.cc` 383 |
| //net | Partitioning | `NetworkAnonymizationKey` | cr: `net/base/network_anonymization_key.h` 71 |
| //net | NetLog event types | 650 `EVENT_TYPE` entries | cr: `net/log/net_log_event_type_list.h` |
| Necko | Connections | 900 total (Android 128), 6 per server, 32 per proxy, +3 urgent-start | ff: `modules/libpref/init/all.js` 1124-1145 |
| Necko/neqo | HTTP/3 | enabled (`network.http.http3.enable`), priorities on, CC = Cubic (`cc_algorithm` 1) | ff: `StaticPrefList.yaml` 17133, 17286, 17329-17335 |
| neqo | QUIC versions | Version2, Version1, Draft29 | ff: `third_party/rust/neqo-transport/src/version.rs` 17-22 |
| neqo | Idle timeout | 30 s | ff: `neqo-transport/src/connection/params.rs` 227 |
| Necko | MOZ_LOG | `nsHttp`, `HttpIO`, `nsIOService`; Rust crates by module path (needs-probe) | ff: `netwerk/protocol/http/nsHttpHandler.cpp` 146-147 |
| Necko | Socket process | needs-probe | not found in the prefs read |
| CFNetwork | Per-host connections | 6 (HTTP/1.1 only) | Apple docs |
| CFNetwork | Logging | `log stream` with the `com.apple.network` / `com.apple.CFNetwork` subsystems: needs-probe | |

## 4. TLS-library table (`network/tls-libraries.json`)
Every cell in the JSON has sources. Cells marked *probe* need lab observation.

| Question | BoringSSL (Chrome) | NSS 3.134 (Firefox) | Apple TLS | OpenSSL 3.6.5 | rustls 0.23.49 |
|---|---|---|---|---|---|
| Linked by | Chrome, Edge, Brave, Cronet (DEPS 345) | Firefox via PSM and neqo/nss-rs | Safari, macOS helper (OS-versioned) | lab only | lab only |
| API model | C, no API/ABI stability (bs: README 7-8) | stable C + `SSL_EXPERIMENTAL_API` | `sec_protocol_options_*`, URLSession config | stable 3.x C, providers | Rust builders + `CryptoProvider` |
| QUIC | `SSL_QUIC_METHOD` (bs: ssl.h 4394-4508; QUICHE `tls_connection.cc` 135-164) | secret callback + record-layer API via nss-rs | built into Network.framework | native QUIC client+server (os: `openssl-quic.pod` 10-20) | `rustls::quic`, QUIC v1/v2 |
| Groups / default shares | X25519MLKEM768+X25519 shares; P-256, P-384 listed (cr: `ssl_config_service.cc` 19-38) | mlkem768x25519, x25519, P-256, P-384, P-521 (+ffdhe) | hybrid PQ default from OS 26; list *probe* | default `?*X25519MLKEM768 / ?*X25519:...` | X25519MLKEM768, P-384, X25519, P-256 |
| ECH | client+server; Chrome GREASE + DNS configs + retry | client+server (`SSL_SetClient/ServerEchConfigs`) | *probe* | none (HPKE only) | client only |
| Cert compression | zlib, brotli codepoints; Chrome uses brotli | zlib, brotli, zstd | *probe* | brotli, zlib, zstd | brotli, zlib |
| Config surface | programmatic only; Chrome 159 exposes no version/group/cipher knob | `SSL_OptionSet`, prefs `security.tls.*`, `security.ssl3.*` | min/max version, suites, groups, OCSP/SCT, renegotiation, verify/challenge blocks | cipher_list, ciphersuites, groups, sigalgs, SECLEVEL, providers | builder API |
| Verifier | Chrome Certificate Verifier (`bssl::` path builder, 20 iterations) | mozilla::pkix | `SecTrustEvaluateWithError` | X509_verify_cert | rustls-webpki |
| Legacy | library has TLS 1.0/1.1; Chrome floor TLS 1.2 | TLS 1.0/1.1 off by pref; renegotiation requires RI | TLSv10/11 enums deprecated (macOS 12); Safari *probe* | SECLEVEL 0 re-enables TLS 1.0/1.1, SHA-1 | none by design |

## 5. Settings: the network-knob table (`network/net-knobs.json`)
- The `net-knobs` collector reads 77 Chromium policies, 45 network switches, 173 `net/base/features.cc` features, 324 Firefox prefs and 13 Firefox policies directly from the pinned sources. It emits one record per mechanism in the plan's sample shape (`knob`, `family`, `mechanism{kind,name,values,scope,since,until,deprecated}`, `observed`).
- 27 devicelab knobs are mapped (`mapped: true`): the `network.*` profile keys plus trust, HTTPS-upgrade, LNA and connection-limit extras.

| Knob | Chromium 159 | Firefox 162 |
|---|---|---|
| `protocols.http2` | `--disable-http2` | `network.http.http2.enabled` (true) |
| `protocols.http3` | policy `QuicAllowed` (since 43); `--enable-quic` / `--disable-quic` | `network.http.http3.enable` (true) |
| `protocols.forceQuicOn` | `--origin-to-force-quic-on` | `network.http.http3.alt-svc-mapping-for-testing` |
| `tls.minVersion` / `maxVersion` | **none** (policies ended at 97 / 74) | `security.tls.version.min/max` (3/4); policies `SSLVersionMin/Max` |
| `tls.postQuantumKeyAgreement` | **none** (policy ended at 146) | `security.tls.enable_kyber`, `network.http.http3.enable_kyber`; policy `PostQuantumKeyAgreementEnabled` |
| `tls.encryptedClientHello` | policy `EncryptedClientHelloEnabled` (since 105) | `network.dns.echconfig.enabled`; policy `DisableEncryptedClientHello` |
| `tls.cipherSuites` | none | 16 `security.ssl3.*` prefs |
| `tls.earlyData` | policy `TLS13EarlyDataEnabled` (since 138) | `security.tls.enable_0rtt_data` |
| `dns.map` | `--host-resolver-rules` | `network.dns.forceResolve`, `network.dns.localDomains` |
| `dns.dnsOverHttps` | `DnsOverHttpsMode` (78), `DnsOverHttpsTemplates` (80) | `network.trr.mode`, `network.trr.uri`; policy `DNSOverHTTPS` |
| `dns.httpsRecords` | `AdditionalDnsQueryTypesEnabled` (92) | `network.dns.native_https_query` |
| `proxy` | `--proxy-server`, `--proxy-bypass-list`, `--proxy-pac-url`; `ProxySettings` (18) | `network.proxy.type`; policy `Proxy` |
| `trust.extraRoots` | `CACertificates`, `CACertificatesWithConstraints` (132), `CAPlatformIntegrationEnabled` (131) | `security.enterprise_roots.enabled`; policy `Certificates` |
| `trust.clientCertificates` | `AutoSelectCertificateForUrls` (15) | `security.default_personal_cert`; policy `SecurityDevices` |
| `trust.treatAsSecure` | `--unsafely-treat-insecure-origin-as-secure`; `OverrideSecurityRestrictionsOnInsecureOrigin` (69) | `dom.securecontext.allowlist` **not found** at the tag (unverified) |
| `trust.ctEnforcement` | `CertificateTransparencyEnforcementDisabledForUrls` (53) / `ForCas` (67) | `security.pki.certificate_transparency.mode` (2) |
| `trust.revocation` | `EnableOnlineRevocationChecks` (19), `RequireOnlineRevocationChecksForLocalAnchors` (30) | `security.OCSP.enabled`, `security.pki.crlite_mode` (2) |
| `https.upgrades` | `HttpsUpgradesEnabled` (112), `HttpsOnlyMode` (94) | `dom.security.https_first` (true), `dom.security.https_only_mode` |
| `localNetworkAccess` | `--ip-address-space-overrides`; `LocalNetworkAccessRestrictionsEnabled` (138-144, ended) | policy `LocalNetworkAccess` |

- **First supporting version (R8.1):** Chromium policies carry `since`/`until` from `supported_on`. Switches, features and Firefox prefs cannot be dated from one tag, so they are recorded as `sinceStatus: needs-history`. The planned method is a bisect over release tags (Chromium milestone tags; Firefox `FIREFOX_<n>_0_RELEASE`), run as a living-track job.
- Edge and Brave inherit the Chromium records but are marked unverified. Edge's own policy documentation is R5's `edge-policies` collector.

## 6. Trust
### Root stores (`network/root-stores.json`, `root-stores-summary.json`)
| Store | Version | TLS roots | Other | Source |
|---|---|---|---|---|
| Chrome Root Store | `version_major` 45 at 159 and 161 (no change) | 95 trust anchors (53 EV, 145 entries flagged EUTL incl. additional certs) | 159 `additional_certs` (intermediates for elision; 15 with `tls_trust_anchor`/trust-anchor IDs); 44 roots with `sct_not_after` constraints starting at Chrome 153.0.8010.0 | cr: `net/data/ssl/chrome_root_store/root_store.textproto` |
| Mozilla (NSS builtins) | Firefox 162 = 163b | 113 TLS-trusted of 167 certificates | Firefox 153 ESR: 118 trusted of 169 (5 removed by 162: QuoVadis Root CA 1 G3 and 3 G3, Buypass Class 2 and 3, Certigna Root CA); `CKA_NSS_SERVER_DISTRUST_AFTER` on 7 roots (Entrust x3: 2024-11-30; Izenpe 2026-04-15; Firmaprofesional 2026-08-06; DigiCert Trusted Root G4 2026-09-14; emSign G1 2026-11-16) | ff: `security/nss/lib/ckfw/builtins/certdata.txt` |
| Apple | trust store 2026111800 (Dec 2026; iOS/macOS 27.3) | 137 roots (72 with EV policy) | constraints/distrust not in the table | support.apple.com/en-us/149945 |

Overlap (SHA-256): Chrome 159 ∩ Firefox 162 = 94 of 95; all three = 70; 55 Apple roots are in neither.

The Chrome constraint dates group as follows: 2026-04-14 Izenpe; 2026-05-28 D-TRUST 2009 and T-TeleSec; 2026-06-14 SSL.com x4; 2026-09-30 12 roots incl. COMODO and GlobalSign; through 2027-09-14 (Amazon CA 2/3, DigiCert G2/G3 and others). They are recorded per root; the policy reason for each date is not in the file.

### CT logs for the lab (`network/ct-logs.json`)
- Chromium 159 compiles in log list **97.3** (2026-11-16, 89 logs). The live Google list is **101.4** (2026-12-19T13:35:36Z, 89 logs: 60 usable, 20 qualified, 6 readonly, 3 retired). Firefox 162 `CTKnownLogs.h` has 89 logs plus 4 debug-only Mozilla test logs, expiring 2027-02-09. All 89 log IDs match across the three lists. Both RFC 6962 and static-ct-api (tiled) logs are present.
- **Lab plan:**
  - Chromium: Chrome enforces CT only for publicly trusted roots, so lab-CA certificates are exempt by default (claim *unverified*: probe it). To test enforcement end to end, either deliver a modified log list (component-updater format, matching the v3 schema in the JSON) or use the policies `CertificateTransparencyEnforcementDisabledForCas`/`ForUrls` for the negative cases.
  - Firefox: `security.pki.certificate_transparency.mode` (default 2) controls enforcement. Firefox's log list is compiled in, so lab logs need a build or a test hook (needs-build).
  - Apple: CT behaviour needs-probe.

### HSTS preload (`network/hsts-preload.json`)
- Chromium: 95,543 entries. Every entry has `name`, `policy`, `mode`; 95,398 have `include_subdomains`. By policy: bulk-1-year 85,502; public-suffix-requested 4,954; bulk-18-weeks 4,315; custom 394; bulk-legacy 215; google 105; public-suffix 58.
- Firefox: 127,116 entries (`host, includeSubdomains`).
- Each list's hash over normalised sorted entries is recorded for diffing on re-runs. Edge and Brave inherit the Chromium list (unverified).

### Revocation and distrust
- CRLSet: //net format with browser delivery (2.2).
- Firefox: CRLite (`security.pki.crlite_mode` 2, `security.remote_settings.crlite_filters.enabled` true) plus OCSP.
- Apple: needs-probe.
- AIA fetching and intermediate preloading: Chrome ships 159 `additional_certs` in the root store. Behaviour when intermediates are missing is needs-probe per browser in the lab ("server omits intermediate" config).

## 7. Errors
| Family | File | Versions | Count |
|---|---|---|---|
| `net::ERR_*` | `network/net-errors.json` | Chromium 159 (Chrome, Edge, Brave), 161 beta | 249 active at 159, 248 at 161 (`ERR_BLOCKED_BY_FINGERPRINTING_PROTECTION` -34 removed) + removed codes |
| `SEC_ERROR_*`, `SSL_ERROR_*`, `MOZILLA_PKIX_ERROR_*` | `network/nss-errors.json` | Firefox 162, 153 ESR, 163 beta | 174 SEC + 11 XP_ aliases, 193 SSL, 18 MOZILLA_PKIX per version, with NSS descriptions and en-US Fluent messages |
| Cert-error page strings | `network/firefox-cert-error-strings.json` | same | 347 (all three versions) |
| `NSURLErrorDomain`, `kCFErrorDomainCFNetwork` | `network/apple-errors.json` | current Apple docs | 48 NSURLError (codes from swift-corelibs-foundation), 84 CFNetwork (codes from dotnet/macios, unverified) |

How errors surface:
- **Chromium:** CDP `Network.loadingFailed.errorText` carries the `net::ERR_*` name; the protocol description links `net_error_list.h` (dataset devtools-protocol 0.0.1778351). Certificate errors can be handled with `Security.handleCertificateError` / `setIgnoreCertificateErrors`. Navigation error pages show the `ERR_*` name.
- **Page script:** a fetch network error is a `TypeError` with no code exposed (Fetch spec, "network error"). The exact message per browser is needs-probe (e.g. "Failed to fetch", Firefox "NetworkError when attempting to fetch resource.", Safari "Load failed").
- **Firefox:** `about:neterror` / `about:certerror` show the NSS/PKIX name. The Fluent ids are the lowercase-hyphenated error names. The BiDi `network.fetchError` errorText format is needs-probe.
- **Safari:** the error page text and the safaridriver error mapping are needs-probe.

## 8. Blocked here (needs-build / needs-probe)
- **R8.4 Cronet desktop builds:** blocked. Multi-hour Chromium checkouts, a macOS host, and the API removal in finding 2.
- **R8.5 neqo/NSS/macOS helper handshakes:** recipes drafted in `stack-internals.json`. Builds and handshakes need the lab (not built yet) and a macOS host.
- **R8.6 lab sweeps:** blocked. Needs `crates/netlab-tls` and `crates/netlab-quic`, plus reference hosts running Chrome 159, Edge 159, Brave 1.101 and Firefox 162. Each sweep records negotiated version, group, cipher, ALPN, cert-compression algorithm, ECH status and a JA4 string into each knob record's `observed`.

## 9. Files
- Collectors: `tools/collectors/{net-errors,nss-errors,apple-errors,root-stores,hsts-preload,ct-logs,net-knobs}/index.mjs`. All ran on 2026-12-20; re-running at the same revisions gives byte-identical output, except `ct-logs`, whose live list is cached by retrieval date.
- Hand-written records: `network/tls-libraries.json`, `network/stack-internals.json`.
- Notes: `research/notes/R8-notes.md`. Exit checks: `research/notes/R8-exit-checks.json`.
