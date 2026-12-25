# Sub-plan 11: Networking, TLS and secure contexts

## Goal
Make the network behave as the profile's browser behaves, in both engines: the same protocols negotiated, the same certificate decisions, the same secure-context and isolation rules, and the same values visible to the page. Then let users configure that behaviour across the full range the real browser supports, test it against controlled servers, and see on the wire exactly what happened.

## How this plan is organised
1. What a page and a test can observe
2. Architecture: the fetch-semantics layer and the `NetTransport` layer, and the four transports
3. Browser-native and Node.js networking architectures compared
4. TLS and SSL: versions, handshakes, extensions, key exchange, cipher suites, ALPN, TLS libraries, certificate validation, custom CAs, client certificates and mutual TLS, ECH, diagnostics and error names
5. HTTP protocols: HTTP/1.1, HTTP/2, QUIC and HTTP/3, discovery and racing, WebSocket, EventSource and WebTransport, connection management and multiplexing
6. DNS
7. Proxies, PAC and proxy authentication
8. Fetch semantics, cookies, the HTTP cache and security policies
9. Secure contexts and isolation
10. Network profiles: schema and knob tables
11. The network lab
12. Shaping
13. Instrumentation, observability and automation unawareness on the network
14. Dependencies, platform compatibility and performance budgets
15. Phases and exit criteria

Per-version names, defaults and mechanisms (switches, policies, preferences, error names, root stores, extension lists) are extracted by collector scripts from each browser's source for every version, and confirmed by the harvest, which runs every browser version against the network lab and records what it does. Network events and interception reach devicelab through `@devicelab/instrumentation`, the layer that speaks CDP, WebDriver BiDi and safaridriver.

---

## Part 1. What a page and a test can observe
The parity harness compares all of these between lite and full mode, and the network lab compares them with what it saw on the wire:
- **Resource timing:** `PerformanceResourceTiming` and `PerformanceNavigationTiming`: `nextHopProtocol` (`http/1.1`, `h2`, `h3`), the connection and TLS phases (`domainLookupStart`, `connectStart`, `secureConnectionStart`, `connectEnd`), `requestStart`, `responseStart`, `firstInterimResponseStart` (103 Early Hints), `transferSize` (0 for cache hits, 300 bytes more than `encodedBodySize` for revalidations in Chromium per its rules), `encodedBodySize`, `decodedBodySize`, `serverTiming`, `deliveryType`, `renderBlockingStatus`, `responseStatus`.
- **Success and failure:** whether a request succeeds, and the failure reported to the test: Chromium's `net::ERR_*` names (for example `ERR_CERT_DATE_INVALID`), Firefox's `SEC_ERROR_*`, `SSL_ERROR_*`, `MOZILLA_PKIX_ERROR_*` and `NS_ERROR_*` names, Safari's `NSURLError*` codes, and the page-level result (a `TypeError` from `fetch`, an `error` event on an element, an error page or interstitial for a navigation).
- **Request headers the browser adds:** `Accept` per destination, `Accept-Language`, `Accept-Encoding` (including `br` and `zstd` per version), `User-Agent`, client hints (`Sec-CH-UA*`), `Sec-Fetch-Site`, `Sec-Fetch-Mode`, `Sec-Fetch-Dest`, `Sec-Fetch-User`, `Sec-Fetch-Storage-Access`, `Origin`, `Referer` under each referrer policy, `Priority` (RFC 9218), `Upgrade-Insecure-Requests`, cookies, and `Sec-GPC` where Global Privacy Control is on.
- **Protocol choice and timing:** Alt-Svc and HTTPS-record upgrades to HTTP/3, races between QUIC and TCP, connection reuse and HTTP/2 coalescing, WebSockets over HTTP/1.1, HTTP/2 (RFC 8441) or HTTP/3 (RFC 9220), WebTransport over HTTP/3 or HTTP/2.
- **Security decisions:** HSTS, HTTPS upgrades and HTTPS-First, mixed-content blocking or auto-upgrading, certificate errors and interstitials, secure-context gating, cross-origin isolation, Private Network Access and Local Network Access prompts, CORS and CORP outcomes.
- **Connection details through automation:** CDP `Network.responseReceived` carries `response.protocol` and `securityDetails` (TLS protocol, key exchange, key-exchange group, cipher, MAC, subject, SAN list, issuer, validity, SCT list, CT compliance, server signature algorithm, and whether ECH was used); WebDriver BiDi `network.responseCompleted` and `network.fetchError` carry timings and error text. `@devicelab/instrumentation` normalises both into one event model, and lite mode emits the same model.
- **`navigator.connection` (Chromium):** `effectiveType`, `rtt` and `downlink` with Chromium's own rounding and noise (`rtt` to 25 ms, `downlink` to 25 kbit/s steps), `saveData`, driven by the shaping preset.
- **Wire facts (seen by the network lab):** the negotiated TLS version, cipher suite, key-exchange group, signature algorithm, ALPN, ECH acceptance, client-certificate presence, resumption and 0-RTT use, QUIC version and transport parameters, and a JA4-style ClientHello summary (Part 11).

### Usage
Every observable is readable from a test in both engines, through the same calls:
```ts
const env = await launch('win11-chrome-stable-1080p', { engine: 'lite', transport: 'cronet', netlab: true });
const page = await env.newPage();
await page.goto('https://app.test/');

// page-visible values, exactly as the app sees them
const nav = await page.evaluate(() => {
  const [n] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  return { proto: n.nextHopProtocol, tls: n.connectEnd - n.secureConnectionStart };
});

// connection details from the engine (CDP securityDetails in full mode, TlsDetails in lite mode)
const req = await env.network.lastResponse('https://app.test/');
req.protocol;           // 'h2'
req.security;           // { version: 'TLS 1.3', cipher: 'TLS_AES_128_GCM_SHA256', group: 'X25519MLKEM768', ech: false, ... }
req.requestHeaders;     // headers as sent, in order: Sec-Fetch-*, client hints, Priority, cookies

// failures carry the family's own error name
const err = await page.goto('https://expired.app.test/').catch(e => e);
err.netError;           // 'net::ERR_CERT_DATE_INVALID' (Chromium), 'SEC_ERROR_EXPIRED_CERTIFICATE' (Firefox)

// wire facts from the lab
env.netlab.connections({ host: 'app.test' });   // [{ tls: {...}, alpn: 'h2', clientHello: { summary: 't13d...' } }]
```
- `env.network.events()` streams the normalised network events (Part 13); `env.network.har()` exports a HAR file with TLS details and the transport identity in `_devicelab` fields.
- CLI: `devicelab net inspect <profile> <url>` loads a URL and prints protocol, TLS details, headers, timing and any error name; `--engine lite|full` picks the engine; `--json` prints machine-readable output.
- The report's `network` section lists, per observable area, its status, mechanism and evidence (for example `nextHopProtocol: exact, real-component (cronet 140), verifiedBy: netlab`).

---

## Part 2. Architecture

### 2.1 Two layers
**Fetch semantics (devicelab's code, from the specs, per browser version):** the Fetch standard's request and response processing, CORS, CORP and COEP, CSP, mixed content, HTTPS upgrades, HSTS (with the preload list of that browser version), referrer policy, cookies (`SameSite` defaults, prefixes, partitioned cookies), the HTTP cache with its partitioning keys, client hints, Private Network Access and Local Network Access, and service-worker interception. Version-dependent rules (for example when a browser started auto-upgrading mixed images or upgrading navigations to HTTPS) come from data.

**Transport (`NetTransport`, pluggable):** DNS, connections, TLS, certificate verification, HTTP/1.1, HTTP/2, QUIC and HTTP/3, ALPN, Alt-Svc, proxies, connection pooling.

```text
  lite-mode realms: window, iframe, dedicated/shared/service worker, worklet
     fetch()  XMLHttpRequest  navigation  <img>/<script>/<link>  WebSocket  EventSource  WebTransport  sendBeacon
        │
        ▼
 ┌──────────────────────── @devicelab/lite-net : fetch-semantics layer (TypeScript) ────────────────────────┐
 │ 1 request construction (destination, mode, credentials, referrer, priority, client hints, Sec-Fetch-*) │
 │ 2 CSP connect-src/img-src/...  →  3 mixed content (block | auto-upgrade, per version)                  │
 │ 4 HSTS + preload list  →  5 HTTPS-Upgrades / HTTPS-First  →  6 PNA / LNA preflight and permission     │
 │ 7 service-worker interception (FetchEvent)  →  8 HTTP cache (partition key per family)                │
 │ 9 cookie jar (partitioned, SameSite defaults, third-party setting)  →  10 transport dispatch          │
 │ 11 redirects (status, method rewrite, header stripping)  →  12 CORS / CORP / COEP checks, tainting    │
 │ 13 response body streams, decoding (gzip, br, zstd)  →  14 timing entries, Server-Timing, NetEvents   │
 └──────────────────────────────────────────────┬──────────────────────────────────────────────────────────┘
                                                │ TransportRequest { url, method, headers (ordered as
                                                │ the fetch layer produced them), body stream, partition
                                                │ key, priority, privacy mode, timing sink, netlog sink }
        ┌───────────────────┬───────────────────┼─────────────────────┬────────────────────────┐
        ▼                   ▼                                         ▼                        ▼
   cronet               node                               gecko-components               apple
   //net + BoringSSL    undici dispatcher + node:tls       Necko (Http2Session, neqo,     helper process:
   + QUICHE             + node:http2 + node:quic           NSS, PSM) in an xpcshell       URLSession,
                        (OpenSSL)                          host process                   Network.framework
```

### 2.2 The `NetTransport` interface (ADR 9)
```ts
interface NetTransport {
  readonly id: 'cronet' | 'node' | 'gecko-components' | 'apple';
  readonly identity: TransportIdentity;          // stack, TLS library + version, browser milestone it tracks
  configure(profile: NetworkProfile): Promise<AppliedKnobs>;   // every knob: applied | unsupported, mechanism
  resolve(host: string, opts: ResolveOptions): Promise<DnsAnswer>;            // A/AAAA/HTTPS, TTLs, source
  request(req: TransportRequest, events: TransportEvents): TransportHandle;   // streaming, cancellable
  openWebSocket(req: TransportRequest, events: WsEvents): WsHandle;           // H1 Upgrade, RFC 8441, RFC 9220
  openWebTransport(req: TransportRequest, events: WtEvents): WtHandle;        // H3 or H2 WebTransport
  preconnect(origin: string, partition: PartitionKey, sockets: number): void;
  closeConnections(filter?: { partition?: PartitionKey; origin?: string }): Promise<void>;
  clearTransportState(kind: 'alt-svc' | 'tls-sessions' | 'dns' | 'hsts' | 'all'): Promise<void>;
  netLog(): AsyncIterable<NetEvent>;             // normalised NetLog-style events for diagnostics and reports
}
```
- `TransportEvents` carries `dnsResolved`, `connectStart`, `tlsHandshakeDone` (with `TlsDetails`), `requestSent`, `earlyHints`, `responseHeaders`, `data`, `trailers`, `complete`, `error` (with the family error name and the transport's own code).
- `TlsDetails` = version, cipher suite, group, signature algorithm, ALPN, resumed, early data accepted, ECH status, peer chain (DER), SCTs, OCSP response, verification result and the verifier that produced it.

**Responsibility split.** Each concern belongs to exactly one layer per transport; where a stack already owns a browser behaviour, the fetch layer defers to it, so the behaviour comes from the real component.

| Concern | Fetch-semantics layer | `cronet` | `node` | `gecko-components` | `apple` |
|---|---|---|---|---|---|
| CORS, CORP, COEP, CSP, mixed content, Sec-Fetch | owns | — | — | — | — |
| HSTS dynamic state and preload list | owns with `node` and `apple` | `//net` `TransportSecurityState` | — | Necko `nsSiteSecurityService` | CFNetwork HSTS store, checked against the layer |
| HTTP cache | owns for `node` and `apple` (per-family partition keys) | `//net` `HttpCache` | — | Necko `cache2` | URLCache disabled; layer owns |
| Cookies | owns for `cronet`, `node` and `apple` (per-family rules) | layer owns; Cronet cookie store disabled | — | Necko cookie service | `HTTPCookieStorage` disabled; layer owns |
| Certificate verification | — | Chrome Certificate Verifier + Chrome Root Store | OpenSSL + devicelab policy (root store data, CT, revocation data) | PSM `CertVerifier` (mozilla::pkix, CRLite, CT) | `SecTrust` |
| Connection pooling, coalescing, Alt-Svc cache | — | `//net` | undici + devicelab Alt-Svc cache | Necko `nsHttpConnectionMgr` | CFNetwork |
| DNS | — | `//net` HostResolver | devicelab resolver (c-ares, pointed at the lab or the system) | Necko `nsHostResolver` with TRR | system resolver via helper |

#### Usage
- Tests use the layers through ordinary page APIs; the split is visible in the report, where each network area names the layer and component that served it (`cors: implementation (fetch-semantics, chrome-140 rules)`, `hsts: real-component (cronet 140 TransportSecurityState)`).
- Transport state can be reset between steps of a test, as a user clearing site data or a browser restart would:
```ts
await env.network.clear('alt-svc');       // forget HTTP/3 alternatives: next request starts on TCP
await env.network.clear('tls-sessions');  // next handshake is a full one, no resumption or 0-RTT
await env.network.closeConnections({ origin: 'https://app.test' });
```
- Embedders who build their own transport implement `NetTransport` and pass it as `launch(profile, { engine: 'lite', transport: myTransport })`; the contract suite `devicelab validate --transport-contract ./my-transport.js` runs the shared transport tests against it.

### 2.3 The four transports
| Transport | What it is | TLS library | HTTP/2 | HTTP/3 | Profiles |
|---|---|---|---|---|---|
| `cronet` | Chromium's own network stack (`//net`), with BoringSSL, QUIC, the certificate verifier and the HSTS preload list, built per Chromium milestone | BoringSSL | `//net` `SpdySession` | `//net` QUIC (QUICHE, Chromium's QUIC library) | Chrome, Edge, Brave |
| `node` | undici and `node:tls`, with HTTP/2 through undici and HTTP/3 through `node:quic`, configurable across OpenSSL's full range | OpenSSL (the 3.x release Node links) | undici (`allowH2`) over `node:http2` | `node:quic` plus an HTTP/3 and QPACK layer | Every profile; the quick-start default |
| `gecko-components` | Firefox's Necko, with neqo (Mozilla's HTTP/3 and QUIC stack in Rust) and NSS for TLS and certificates, hosted in an `xpcshell` process from the matching Firefox build | NSS | Necko `Http2Session` | neqo-http3 | Firefox |
| `apple` | Apple's URLSession and Network.framework, driven by a macOS helper process on the host or in the host pool | Apple's TLS stack (Network.framework and the Security framework) | CFNetwork | CFNetwork (`assumesHTTP3Capable`, Alt-Svc) | Safari |

Every profile runs on its own browser family's network stack. The applied report names the transport in use, its identity (stack and TLS-library version) and, for `cronet`, the Chromium milestone it was built from.

#### Usage
```ts
// default: the profile's own family stack (cronet for Chromium profiles, gecko-components for Firefox, apple for Safari)
const env = await launch('ubuntu-firefox-stable-1080p', { engine: 'lite' });
env.report().network.transport;
// { id: 'gecko-components', identity: 'Necko + neqo + NSS (Firefox 141 xpcshell host)' }

// explicit choice, for example the quick-start transport on any host
await launch('win11-chrome-stable-1080p', { engine: 'lite', transport: 'node' });

// the apple transport on a remote macOS helper from the host pool
await launch('macos15-safari18-m3', { engine: 'lite', transport: { id: 'apple', helper: 'grid' } });
```
- Profile key: `network.transport` (`auto` by default) sets the transport per profile; the `launch()` option overrides it per session.
- CLI: `devicelab net transports` lists the transports installed on this host, their identities and the milestones of the Cronet libraries present; `devicelab net transports install cronet@140` fetches a milestone's prebuilt library.

### 2.4 The `cronet` transport
**Expected behaviour.** For every behaviour `//net` owns, lite mode with `cronet` at milestone N behaves as Chrome N: the same ClientHello (confirmed by the lab's handshake capture, GREASE values normalised), the same ALPN and ALPS, the same HTTP/2 SETTINGS and priorities, the same QUIC version, transport parameters and connection racing, the same certificate decisions and error names, and the same socket-pool limits.

**Components.**
| Component | Role | Source and version tracking | Licence | Platforms |
|---|---|---|---|---|
| Cronet native API (`components/cronet/native`, `cronet_c.h`) | Engine, requests, executors, callbacks | Chromium tag per milestone, built in CI | BSD-3-Clause | Linux, Windows, macOS, Android, iOS |
| `//net` | HTTP/1.1, HTTP/2, socket pools, proxy resolution, HostResolver, HSTS, cert verification | same tag | BSD-3-Clause | all |
| QUICHE (Chromium's QUIC and HTTP/3 library) | QUIC, HTTP/3, QPACK | same tag | BSD-3-Clause | all |
| BoringSSL | TLS, X.509 parsing, crypto | DEPS-pinned revision of the same tag | OpenSSL-derived, permissive (ISC and Apache-2.0) | all |
| `crates/lite-net-cronet` | napi-rs binding, thread-safe callbacks into Node, buffer pooling | devicelab | devicelab's licence | six targets |
| `cronet_devicelab_ext` (compiled into the same library) | C entry points for the `//net` internals the Cronet C API leaves out: `NetworkAnonymizationKey` per request, CT policy, CRLSet loading, extra trust anchors, client identities, ALPS, HSTS state | devicelab, rebased per milestone | BSD-3-Clause | six targets |

**Architecture.**
```text
 Node main thread                         Cronet network thread (one per engine)
 ┌──────────────────────────┐            ┌──────────────────────────────────────────────┐
 │ fetch-semantics layer    │  napi-rs   │ Cronet_Engine ── URLRequestContext           │
 │  └ TransportRequest  ────┼──────────► │   ├ HostResolver (+ HostResolverRules)       │
 │                          │            │   ├ HttpNetworkSession                       │
 │  TransportEvents  ◄──────┼────────────┤   │   ├ ClientSocketPoolManager (H1, TLS)    │
 │  (ThreadsafeFunction,    │  callbacks │   │   ├ SpdySessionPool (H2)                 │
 │   zero-copy buffers)     │            │   │   └ QuicSessionPool (H3)                 │
 │                          │            │   ├ CertVerifier (Chrome Root Store)         │
 │  netLog() ◄──────────────┼── NetLog ──┤   ├ TransportSecurityState (HSTS, preload)   │
 └──────────────────────────┘  observer  │   └ HttpServerProperties (Alt-Svc, broken)   │
                                         └──────────────────────────────────────────────┘
 one Cronet_Engine per session; NetworkAnonymizationKey set per request through cronet_devicelab_ext
```

**Technique: Cronet with an `//net` extension, built per milestone.** devicelab builds the Cronet native library from each Chromium release tag with one extra source set, `cronet_devicelab_ext`, compiled into the same shared library. The Cronet C API (`Cronet_Engine`, `Cronet_UrlRequest`, `Cronet_Executor`, `Cronet_UrlRequestCallback`) carries the request path; the extension exposes the `//net` internals the C API leaves out, through C functions that take the engine handle:
- setting a `NetworkAnonymizationKey` on each `URLRequest`, so socket pools, session tickets, the HTTP cache and Alt-Svc state are partitioned by top-frame site exactly as in Chrome;
- installing the CT policy enforcer and the CT log list of the milestone, loading a CRLSet file, and adding session trust anchors to the Chrome Certificate Verifier's trust store;
- supplying client identities (`SSLClientCertIdentity`) per origin, and setting ALPS application settings;
- reading and writing `TransportSecurityState` (HSTS dynamic entries) and `HttpServerProperties` (Alt-Svc and broken-alternative marks) for `env.network.clear()`.
napi-rs binds both the C API and the extension; callbacks reach Node through thread-safe functions, and response bodies arrive in pooled buffers without copies.

**Configuration.** `Cronet_EngineParams`: `enable_http2`, `enable_quic`, `enable_brotli`, `quic_hints`, `public_key_pins`, `user_agent`, `accept_language`, `storage_path`, `http_cache_mode`, `http_cache_max_size`, and `experimental_options`, a JSON string for options without dedicated fields (host-resolver rules, QUIC connection options, the NetLog file); the extension's calls cover the rest.

**Build and distribution.** depot_tools, `gn`, `ninja`, a Chromium checkout of about 100 GB per build host, and roughly 1–2 hours per target per milestone on a 32-core builder; output `libcronet.<milestone>` for the six platform targets, published as per-milestone optional dependencies (`@devicelab/cronet-<milestone>-<target>`), so a profile at Chrome 140 loads the milestone-140 library. The extension is rebased onto each new milestone in CI on the day of the Chrome release.

**Technical constraints.** Several Chrome behaviours live outside `//net`: CT policy configuration, CRLSet delivery (component updater), Private Network Access and Local Network Access (`services/network` and the browser), HTTPS-Upgrades and HTTPS-First (browser layer), mixed-content decisions (Blink and browser), and enterprise policies. The extension installs the CT policy and CRLSet into `//net`; the fetch-semantics layer provides the rest from the same data the browser uses.

**Performance.** Engine start under 40 ms with a warm disk cache; per-request overhead of the binding under 0.2 ms at p50; the library adds about 10–15 MB per milestone to the install.

**Usage.**
```ts
const env = await launch('win11-edge-stable-rtx3060-1440p', { engine: 'lite', transport: 'cronet' });
// the milestone follows the profile's browser version; a specific one can be pinned:
await launch(profile, { engine: 'lite', transport: { id: 'cronet', milestone: 140 } });
// write Chromium's own NetLog for the session, viewable in the NetLog viewer
await launch(profile, { engine: 'lite', transport: 'cronet', netLog: { path: 'out/netlog.json', capture: 'everything' } });
```
- `devicelab net parity cronet --profile win11-chrome-stable-1080p` runs the network lab's parity pack against both Chrome and lite `cronet` at the same milestone and prints every scenario whose outcome, error name, ALPN, negotiated parameters or ClientHello summary differ.
- The report shows `transport: cronet 140` and, per knob, whether it reached `//net` through `Cronet_EngineParams`, `experimental_options` or `cronet_devicelab_ext`.

**Testing and acceptance.** For every Chromium milestone in the profile set: 100% of network lab scenarios give the same outcome as Chrome; 100% of handshakes produce the same JA4-style summary and the same field lists as Chrome after GREASE normalisation, with extension order compared as a set because Chromium permutes it per connection; NetLog event sequences for the connection-racing pack match Chrome's at the level of job types and outcomes.

### 2.5 The `node` transport
**Expected behaviour.** Node's own stack, configured across OpenSSL's full range, under devicelab's fetch semantics. Its TLS handshake, HTTP/2 SETTINGS and QUIC parameters are Node's and OpenSSL's, and the report says so (`identity: node/<version> openssl/<version>`). It is the quickest transport to start and works on every host.

**Components.**
| Component | Role | Version tracking | Licence | Platforms |
|---|---|---|---|---|
| undici (`Agent`, `Pool`, `Client`, `ProxyAgent`, `EnvHttpProxyAgent`, dispatcher interceptors) | HTTP/1.1 and HTTP/2 connection management | the version bundled with Node 24 LTS, or pinned from npm | MIT | all |
| `node:tls` | TLS client over OpenSSL | Node release | MIT (OpenSSL Apache-2.0) | all |
| `node:http2` | HTTP/2 framing (nghttp2) used by undici `allowH2` | Node release | MIT | all |
| `node:quic` | QUIC (ngtcp2 over OpenSSL), enabled with `--experimental-quic` | Node release | MIT | all |
| `crates/lite-net-h3` | HTTP/3 framing and QPACK (nghttp3) over `node:quic` streams | devicelab | MIT | all |
| c-ares / `dns.Resolver` | DNS, including `resolveAny` and HTTPS records where supported | Node release | MIT | all |

**Use of undici.** devicelab uses undici's dispatcher API (`dispatch()` with handlers), not undici's `fetch()`. undici's `fetch()` implements Fetch for servers: it has no origin, no CORS, allows forbidden request headers, has no cookie jar, no partitioned cache and no mixed-content rules. devicelab's fetch-semantics layer supplies all of that above the dispatcher.

**Configuration** (the `node` column of the knob table in Part 10): `minVersion`, `maxVersion`, `ciphers` (an OpenSSL cipher string; TLS 1.3 suite names beginning `TLS_` set the TLS 1.3 suites), `ecdhCurve` (key-exchange groups, including `X25519MLKEM768` where the linked OpenSSL is 3.5 or later), `sigalgs`, `ALPNProtocols`, `servername`, `ca`, `cert`, `key`, `pfx`, `passphrase`, `secureOptions`, `session`, `requestOCSP`, `checkServerIdentity`, and undici's `connections`, `pipelining` (kept at 1, as browsers don't pipeline), `keepAliveTimeout`, `allowH2`, `maxConcurrentStreams`.

**Technical constraints.** `node:tls` has no ECH API, no GREASE and no ALPS; certificate verification is OpenSSL's path building with Node's bundled Mozilla-derived root list (`tls.rootCertificates`) unless `--use-system-ca` or `--use-openssl-ca` is set; there's no AIA fetching, no revocation checking and no CT, so devicelab's verifier policy adds root-store data, revocation data and CT checks per family on top.

**Performance.** No native load beyond Node itself; first request under 5 ms to a loopback lab server; per-request overhead of the fetch-semantics layer under 0.5 ms at p50.

**Usage.**
```ts
const env = await launch('win11-chrome-stable-1080p', {
  engine: 'lite',
  transport: { id: 'node', tls: { groups: ['X25519MLKEM768', 'X25519'], sigalgs: 'ecdsa_secp256r1_sha256:rsa_pss_rsae_sha256' } },
});
env.report().network.transport.identity;   // 'node 24.x, OpenSSL 3.x (handshake: Node/OpenSSL)'
```
- Profile keys under `network.tls` and `network.protocols` (Part 10) map onto the options above; transport-specific extras go under `transport.tls` in `launch()` options.
- `devicelab net transports --detail node` prints the OpenSSL version, the groups, signature algorithms and TLS 1.3 suites it offers, and whether `node:quic` is available in this Node build.

### 2.6 The `gecko-components` transport
**Expected behaviour.** Firefox profiles on Firefox's own network code: Necko's connection manager, HTTP/1.1 and HTTP/2, neqo for QUIC and HTTP/3, NSS for TLS, PSM's certificate verifier (mozilla::pkix with CRLite, intermediate preloading and CT), Necko's cache, cookie service, HSTS store and resolver (native and TRR), all from the matching Firefox release.

**Technique: Necko in an `xpcshell` host process.** `xpcshell` is Gecko's XPCOM shell, the harness Firefox's own network unit tests run in: it starts XPCOM, Necko and PSM without a browser window. devicelab runs the `xpcshell` from each Firefox release's build as a transport process and drives it over a local IPC channel. Inside it, a small devicelab component (privileged JavaScript, loaded as a JS module) opens `nsIChannel`s for each `TransportRequest`, sets origin attributes for partitioning, streams bodies back, and reads `nsITimedChannel`, `nsITransportSecurityInfo` and `nsIHttpChannelInternal` for timings, TLS details and the negotiated protocol.

**Components.**
| Component | Role | Version tracking | Licence | Platforms |
|---|---|---|---|---|
| `xpcshell` + libxul from the Firefox release build | XPCOM, Necko, PSM | built from each Firefox release tag (`mach build`), cached per version | MPL-2.0 | Windows, macOS, Linux |
| Necko (`nsHttpConnectionMgr`, `nsHttpConnection`, `Http2Session`, `Http3Session`, `nsHostResolver`, `cache2`, cookie service) | HTTP stack, DNS, cache, cookies | same release | MPL-2.0 | all |
| neqo (`neqo-transport`, `neqo-http3`, `neqo-qpack`, `neqo-crypto`) | QUIC, HTTP/3, QPACK | the neqo revision vendored by the release | MIT/Apache-2.0 | all |
| NSS (`libssl`, `libnss`, `libnssckbi`, mozpkix) and PSM | TLS, certificate database, PKCS#11, Mozilla roots, verification policy | the NSS version pinned by the release | MPL-2.0 | all |
| `devicelab-necko-host` (JS module + IPC bridge) | maps `TransportRequest` to channels and back | devicelab | MPL-2.0 | all |

**Configuration.** Firefox preferences from the profile (Part 10) are written to the host's `prefs.js` before start and changed at runtime through `Services.prefs`; the session's certificate database (`cert9.db`, `key4.db`, `pkcs11.txt`) is the host's profile directory; CRLite filters and intermediate preloads are loaded from the harvested Remote Settings data for that Firefox version.

**Performance.** `xpcshell` host start under 400 ms, reused across sessions with the same Firefox version (each session gets its own origin-attribute namespace and profile directory); per-request IPC overhead under 0.3 ms at p50.

**Usage.**
```ts
const env = await launch('ubuntu-firefox-stable-1080p', { engine: 'lite', transport: 'gecko-components' });
// Firefox's own network logging for the session
await launch(profile, { engine: 'lite', transport: 'gecko-components', mozLog: 'nsHttp:5,nsSocketTransport:5,nsHostResolver:5' });
```
- `devicelab net transports install gecko-components@141` fetches the `xpcshell` host bundle for Firefox 141.
- The report names the Firefox release the host came from, with its Necko, neqo and NSS versions, and marks connection management, HTTP/2, HTTP/3, TLS and verification `real-component`.

### 2.7 The `apple` transport
**Expected behaviour.** Safari profiles on Apple's network stack: CFNetwork's HTTP/1.1, HTTP/2 and HTTP/3, Apple's TLS stack, `SecTrust` evaluation and Apple's root store, with metrics read from `URLSessionTaskMetrics`.

**Architecture.**
```text
 devicelab host (any OS)                              macOS host (local, or in the host pool)
 ┌───────────────────────────┐   framed messages    ┌────────────────────────────────────────────┐
 │ fetch-semantics layer     │   (length-prefixed   │ devicelab-net-apple (Swift helper)           │
 │  └ AppleTransport client ─┼── CBOR over a Unix ─►│  ├ URLSession per partition (ephemeral cfg) │
 │                           │   socket, or over    │  │   ├ URLSessionDataTask / WebSocketTask  │
 │  TransportEvents ◄────────┼── mutually-auth TLS ─┤  │   └ delegate: serverTrust → SecTrust     │
 │                           │   to remote hosts)   │  │        (session anchors), client identity│
 │                           │                      │  ├ NWConnection for WebTransport probes     │
 │                           │                      │  └ URLSessionTaskMetrics → TlsDetails       │
 └───────────────────────────┘                      └────────────────────────────────────────────┘
```
- One helper per session; each runs under the session's own macOS user, so keychain trust settings and identities are per session.
- Server trust: `SecTrustSetAnchorCertificates` plus `SecTrustSetAnchorCertificatesOnly(false)` with the session's extra roots, then `SecTrustEvaluateWithError`; the system policy (CT, validity limits, revocation) still runs.
- Metrics: `networkProtocolName` (`http/1.1`, `h2`, `h3`), `negotiatedTLSProtocolVersion`, `negotiatedTLSCipherSuite`, `isReusedConnection`, `isProxyConnection`, `isMultipath`, and phase timestamps for resource timing.
- HTTP/3: `URLRequest.assumesHTTP3Capable` for forced-QUIC scenarios; Alt-Svc discovery otherwise.

**Technical constraints.** URLSession is the OS stack, not WebKit's NetworkProcess, which adds its own logic on top (Intelligent Tracking Prevention, cookie partitioning, HSTS storage, content blockers, Private Relay routing); the fetch layer supplies the WebKit-level rules from data. Every request from a non-macOS host travels to the helper host and back.

**Performance.** Local helper start under 150 ms; per-request IPC overhead under 0.5 ms at p50 locally; remote helpers add one round trip to the helper host per request and stream bodies in 64 KiB frames.

**Usage.**
```ts
// on a Mac: the helper starts locally under the session's macOS user
const env = await launch('macos15-safari18-m3', { engine: 'lite', transport: 'apple' });
// from Linux or Windows: the grid supplies a helper on a pool Mac
await launch('ios18-safari-iphone15', { engine: 'lite', transport: { id: 'apple', helper: 'grid' } });
```
- `devicelab net helper apple start --listen 0.0.0.0:7443 --client-ca grid-ca.pem` runs a helper on a Mac for other hosts; `devicelab grid status` lists available helpers and their macOS versions.
- The report shows the macOS version of the helper, `negotiatedTLSProtocolVersion` and `networkProtocolName` per request, and the round-trip cost of a remote helper.

---

## Part 3. Browser-native and Node.js networking architectures
Lite mode reproduces browser networking by putting each family's real components in the right places. These are the architectures it copies.

### 3.1 Chromium
```text
 Renderer process (Blink)              Browser process                    Network service (utility process)
 ┌──────────────────────┐   Mojo      ┌───────────────────────┐   Mojo    ┌────────────────────────────────────────┐
 │ fetch / loader       │────────────►│ URLLoaderFactory      │──────────►│ network::URLLoader                     │
 │ (ResourceFetcher)    │ URLLoader   │ params, PNA/LNA perms,│           │  ├ CORS (network::cors), ORB, CORP     │
 │ mixed content checks │ Client      │ HTTPS-Upgrades, policy│           │  ├ URLRequest → HttpCache              │
 └──────────────────────┘◄────────────│ CT/CRLSet config      │           │  │   └ HttpNetworkTransaction           │
                                      └───────────────────────┘           │  │       ├ HttpStreamFactory (job race)│
                                                                          │  │       │   ├ TCP+TLS pool (H1)       │
                                                                          │  │       │   ├ SpdySessionPool (H2)    │
                                                                          │  │       │   └ QuicSessionPool (H3)    │
                                                                          │  ├ HostResolver (built-in DNS, DoH)    │
                                                                          │  ├ CertVerifier (Chrome Root Store)    │
                                                                          │  └ CookieManager, TransportSecurityState│
                                                                          └────────────────────────────────────────┘
```
- Socket pools are keyed by a group ID that includes scheme, host, port, privacy mode, the `NetworkAnonymizationKey` (top-frame site and whether the request is cross-site), and the secure-DNS policy, so connections aren't shared across top-level sites.
- `HttpStreamFactory` races a QUIC job against a TCP job when an alternative service is known, and marks a failing alternative as broken with exponential backoff.

### 3.2 Firefox
```text
 Content process                     Parent process                         Socket process
 ┌────────────────────┐   IPDL      ┌───────────────────────────────┐ IPDL ┌───────────────────────────────┐
 │ HttpChannelChild   │────────────►│ HttpChannelParent             │─────►│ nsSocketTransportService       │
 │ (fetch, loaders)   │             │ nsHttpChannel (cache, CORS,   │      │ neqo (HTTP/3, QUIC)            │
 └────────────────────┘             │  HSTS, cookies, CSP, upgrades)│      │ NSS sockets (TLS)              │
                                    │ nsHttpConnectionMgr           │      └───────────────────────────────┘
                                    │  ├ nsHttpConnection (H1)      │
                                    │  ├ Http2Session (H2)          │
                                    │  └ Http3Session (neqo)        │
                                    │ nsHostResolver (native, TRR)  │
                                    │ PSM: CertVerifier (mozilla::pkix, CRLite, CT) │
                                    └───────────────────────────────┘
```

### 3.3 WebKit and Safari
```text
 WebContent process                 NetworkProcess (one per browser session)
 ┌──────────────────┐   IPC         ┌────────────────────────────────────────────────────────────┐
 │ loaders, fetch,  │──────────────►│ NetworkResourceLoader, NetworkLoadChecker (CORS, CSP)       │
 │ mixed content    │               │ ITP, cookie partitioning, content blockers, HSTS storage    │
 └──────────────────┘               │ platform backend:                                          │
                                    │  ├ Apple ports: CFNetwork / NSURLSession (+ Network.framework)│
                                    │  ├ GTK and WPE: libsoup 3 (GnuTLS or OpenSSL via GIO)       │
                                    │  └ Windows (WinCairo, Playwright's WebKit): libcurl          │
                                    └────────────────────────────────────────────────────────────┘
```
WebKit on Windows and Linux therefore has a different TLS and HTTP stack from Safari; Safari profiles take their network behaviour from the `apple` transport and from real Safari on macOS hosts.

### 3.4 Node.js
```text
 user code ── undici fetch() (server-side Fetch: no origin, no CORS, no cookie jar)
                 │
           undici Dispatcher (Agent → Pool per origin → Client per connection)
                 ├ HTTP/1.1 parser (llhttp)              ├ HTTP/2 (node:http2 / nghttp2) when allowH2
                 └ net.Socket / tls.TLSSocket (OpenSSL)   └ node:quic (ngtcp2, experimental)
 DNS: dns.lookup (getaddrinfo on the libuv threadpool) or dns.Resolver (c-ares)
```

### 3.5 Comparison
| Aspect | Chromium | Firefox | Safari (Apple ports) | Node.js | devicelab lite |
|---|---|---|---|---|---|
| Process boundary | network service process | parent and socket processes | NetworkProcess | in process | in process, or helper process (`apple`, Necko host) |
| TLS library | BoringSSL | NSS | Apple's stack | OpenSSL | per transport |
| HTTP/2 | `//net` SpdySession | Necko Http2Session | CFNetwork | nghttp2 via `node:http2` | per transport |
| HTTP/3 | QUICHE | neqo | CFNetwork | `node:quic` (experimental) | per transport |
| DNS | built-in async resolver, DoH | native and TRR (DoH) | system resolver | getaddrinfo or c-ares | per transport, or the lab |
| Fetch semantics (CORS, cookies, cache partitioning) | network service and Blink | Necko and DOM | NetworkProcess and WebCore | none (server-side Fetch) | the fetch-semantics layer |
| Socket partitioning | `NetworkAnonymizationKey` | origin attributes (first-party domain, partition key) | per session and ITP rules | none | per family rules from data |
| Per-host HTTP/1.1 limit | 6 | `network.http.max-persistent-connections-per-server` (6) | 6 | unlimited by default | per family data |
| Certificate verifier | Chrome Certificate Verifier | mozilla::pkix + PSM | SecTrust | OpenSSL | per transport plus policy data |

### Usage
- `devicelab net arch <profile>` prints the architecture a session of that profile uses in each engine: which process owns each layer, which component provides it, and the report status of each (`real-component`, `implementation`, `data`).
- `env.report().network.layers` holds the same table for a running session, so a test can assert on it, for example that a Chromium profile's HTTP/3 came from `cronet` and not from `node`:
```ts
expect(env.report().network.layers.http3).toMatchObject({ component: 'cronet', mechanism: 'real-component' });
```

---

## Part 4. TLS and SSL
TLS is where browser families differ most on the wire and in their decisions. devicelab models each family's TLS client as data (versions, extensions, groups, suites, verification policy), runs each family's real TLS library where a transport provides it, configures the real browsers through their own switches, policies and preferences, and confirms every result with the network lab, which runs servers on BoringSSL, OpenSSL and rustls (`crates/netlab-tls`) and records every handshake.

### 4.1 Protocol versions
**Specs.** SSL 3.0 (RFC 6101, prohibited by RFC 7568), TLS 1.0 (RFC 2246), TLS 1.1 (RFC 4346), both deprecated by RFC 8996; TLS 1.2 (RFC 5246); TLS 1.3 (RFC 8446); DTLS 1.3 (RFC 9147) for WebRTC data channels; QUIC-TLS (RFC 9001).

| Property | TLS 1.2 | TLS 1.3 |
|---|---|---|
| Full handshake round trips | 2-RTT | 1-RTT (0-RTT with early data) |
| Key exchange | RSA, DHE, ECDHE (browsers: ECDHE) | (EC)DHE only, including hybrid post-quantum groups |
| Cipher suite names | key exchange + auth + AEAD + PRF (`TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256`) | AEAD + hash only (`TLS_AES_128_GCM_SHA256`) |
| Encrypted handshake | no (certificate in clear) | everything after ServerHello |
| Resumption | session IDs, session tickets (RFC 5077) | PSK from `NewSessionTicket`, with or without (EC)DHE |
| Renegotiation | yes (RFC 5746 secure renegotiation) | removed; post-handshake auth and `KeyUpdate` instead |
| Downgrade protection | `TLS_FALLBACK_SCSV` (RFC 7507), finished MAC | ServerHello.random sentinel (`DOWNGRD\x01` / `DOWNGRD\x00`) |
| Extended master secret | RFC 7627 | built in |
| Version negotiation | `ClientHello.version` | `supported_versions` extension; legacy version fixed at 0x0303 |

**TLS 1.2 full handshake (ECDHE).**
```text
 Client                                              Server
 ClientHello (versions, suites, groups, sigalgs, ALPN, SNI) ─────────►
                         ◄───────── ServerHello (suite, ALPN), Certificate,
                                    [CertificateStatus], ServerKeyExchange,
                                    [CertificateRequest], ServerHelloDone
 [Certificate], ClientKeyExchange, [CertificateVerify],
 ChangeCipherSpec, Finished ────────────────────────────────────────►
                         ◄───────── [NewSessionTicket], ChangeCipherSpec, Finished
 Application data ◄────────────────────────────────────────────────► (2 RTT before the first request)
```

**TLS 1.3 full handshake.**
```text
 Client                                              Server
 ClientHello + key_share (X25519MLKEM768, X25519), supported_versions,
 signature_algorithms, ALPN, SNI, psk_key_exchange_modes ───────────►
                         ◄───────── ServerHello + key_share
                                    {EncryptedExtensions (ALPN, ALPS)}, {CertificateRequest}
                                    {Certificate (+ OCSP, SCTs)}, {CertificateVerify}, {Finished}
 {Certificate}, {CertificateVerify}, {Finished} ────────────────────►
 HTTP request ─────────────────────────────────────────────────────► (1 RTT before the first request)
                         ◄───────── NewSessionTicket (one or more)
```

**HelloRetryRequest** (the server wants a group the client didn't send a key share for):
```text
 ClientHello (key_share: X25519 only) ───────────────►
                ◄─────────────── HelloRetryRequest (selected_group: P-256, cookie)
 ClientHello (key_share: P-256, cookie) ─────────────►
                ◄─────────────── ServerHello ... (one extra round trip, visible in secureConnectionStart → connectEnd)
```

**Resumption and 0-RTT.**
```text
 ClientHello + pre_shared_key (ticket identity, binder) + key_share + early_data
 (0-RTT) GET /  ─────────────────────────────────────────►
                ◄─────────────── ServerHello (pre_shared_key selected), {EncryptedExtensions (early_data)}, {Finished}
 EndOfEarlyData, {Finished} ─────────────────────────────►
```
- **Replay.** 0-RTT data can be replayed by an attacker (RFC 8446 §8); browsers send only idempotent requests as early data, and servers answer `425 Too Early` (RFC 8470) when they refuse it; the lab serves both cases.
- **Ticket partitioning.** Chromium keys session-ticket caches by `NetworkAnonymizationKey`; Firefox by origin attributes; Safari by the WebKit session and its partitioning rules. Resumption across top-level sites therefore differs per family, and the lab's resumption scenarios record it.
- **Key update.** `KeyUpdate` after a configurable number of records; the lab triggers it to check that long-lived streams survive it.

**Usage.**
```ts
// a server that speaks only TLS 1.2, and one that only speaks TLS 1.0
const t12 = await env.netlab.serve({ host: 'tls12.app.test', tls: { versions: ['1.2'] } });
const t10 = await env.netlab.serve({ host: 'tls10.app.test', tls: { versions: ['1.0'] } });
await page.goto(t12.url);                         // succeeds; nextHopProtocol 'h2' over TLS 1.2
const e = await page.goto(t10.url).catch(e => e); // e.netError: 'net::ERR_SSL_VERSION_OR_CIPHER_MISMATCH'
env.netlab.lastHandshake(t10);                    // { outcome: 'rejected-by-client', clientMaxVersion: '1.3', alert: 'protocol_version' }

// resumption and 0-RTT
const site = await env.netlab.serve({ host: 'rt.app.test', tls: { versions: ['1.3'], tickets: 2, earlyData: 'accept' } });
await page.goto(site.url); await env.network.closeConnections(); await page.goto(site.url);
env.netlab.lastHandshake(site);                   // { resumed: true, earlyData: 'accepted' | 'not-offered' }
```
- Profile keys: `network.tls.minVersion`, `network.tls.maxVersion`, `network.tls.zeroRtt` (Part 10 lists how each family applies them).
- CLI: `devicelab netlab serve tls/versions-matrix` runs one server per version from SSL 3.0 to TLS 1.3 on the lab's loopback names and prints, per browser, which ones connected.
- Report: `tls.versions` with the enabled range, the mechanism (`SSLVersionMin` policy, `security.tls.version.min` preference, `minVersion` option), and `verifiedBy: netlab`.

### 4.2 Extensions
| Extension | Spec | Purpose | `node` transport | Lab servers |
|---|---|---|---|---|
| `server_name` (SNI) | RFC 6066 | virtual hosting | `servername` | select certificates per name |
| `application_layer_protocol_negotiation` | RFC 7301 | ALPN | `ALPNProtocols` | configurable lists, refusal (alert 120) |
| `application_settings` (ALPS) | draft-vvv-tls-alps | HTTP/2 SETTINGS and Accept-CH carried in the handshake (Chromium) | — | BoringSSL server answers ALPS |
| `status_request` | RFC 6066, RFC 8446 §4.4.2.1 | OCSP stapling | `requestOCSP` | staple good, revoked, stale or none |
| `signed_certificate_timestamp` | RFC 6962 | SCT delivery | — | SCTs from the lab's CT logs |
| `compress_certificate` | RFC 8879 | certificate compression | OpenSSL's support in the linked release | brotli, zlib, zstd |
| `supported_groups`, `key_share` | RFC 8446, RFC 7919 | key exchange | `ecdhCurve` | any group set and preference |
| `signature_algorithms`, `signature_algorithms_cert` | RFC 8446 | signature schemes | `sigalgs` | any set |
| `psk_key_exchange_modes`, `pre_shared_key`, `early_data` | RFC 8446 | resumption and 0-RTT | `session` reuse | tickets, PSK modes, early data accept or reject |
| `encrypted_client_hello` | draft-ietf-tls-esni | encrypts the inner ClientHello | — | BoringSSL ECH server with DNS-published configs |
| `record_size_limit` | RFC 8449 | maximum record size | — | enforces announced limits |
| `extended_master_secret` | RFC 7627 | TLS 1.2 session binding | yes | can be refused |
| `renegotiation_info` | RFC 5746 | secure renegotiation | yes | renegotiation scenarios |
| `session_ticket` | RFC 5077 | TLS 1.2 tickets | yes | tickets on or off |
| `ec_point_formats` | RFC 8422 | TLS 1.2 elliptic curves | yes | — |
| GREASE values | RFC 8701 | keep extension points open | — | accepted and recorded |
| `padding` | RFC 7685 | ClientHello size shaping | — | recorded |

Which extensions each browser version sends, in which order, is recorded per version by the harvest: every browser version connects to the lab, and the lab stores its parsed ClientHello. Chromium, for example, sends GREASE values, ALPS, brotli certificate compression and a permuted extension order; Firefox sends `record_size_limit`; the profile's `browser` part carries its version's list.

**Usage.**
```ts
const h = env.netlab.lastHandshake(site);
h.clientHello.extensions;     // ['server_name', 'extended_master_secret', 'renegotiation_info', 'supported_groups', ..., 'GREASE']
h.clientHello.alps;           // { protocol: 'h2', settings: {...} } when sent
h.serverStapledOcsp;          // 'good' | 'revoked' | 'none'
```
- `devicelab netlab handshakes --host app.test --format table` prints every extension each recorded ClientHello carried, in order, with GREASE values marked.
- The harvest stores each browser version's extension list, so `devicelab profile diff chrome-139 chrome-140 --area tls` shows extension changes between releases.

### 4.3 Key exchange and post-quantum groups
- **Groups.** X25519 (RFC 7748), secp256r1, secp384r1, secp521r1, X448, FFDHE groups (RFC 7919), and the hybrid post-quantum group `X25519MLKEM768` (codepoint 0x11EC, draft-ietf-tls-ecdhe-mlkem) combining X25519 with ML-KEM-768 (FIPS 203). Chrome 124–130 used the pre-standard `X25519Kyber768Draft00` (0x6399); the harvest records which group each browser version sends.
- **Key-share prediction.** Browsers send key shares for one or two groups and list more in `supported_groups`; a server that wants an unlisted share forces a HelloRetryRequest.
- **Handshake size.** An ML-KEM-768 hybrid key share is 1,216 bytes, which pushes the ClientHello past 1,500 bytes: on TCP it spans two segments, and on QUIC it needs more than one Initial packet. Servers and middleboxes that assume a single-packet ClientHello fail; the lab's `pq-handshake-size` pack reproduces those failures, including a server that resets on a split ClientHello and one that buffers only the first segment.

| Family | Post-quantum default | How a session turns it off or on |
|---|---|---|
| Chromium | `X25519MLKEM768` offered with a key share, next to X25519 (since Chrome 131; Chrome 124–130 sent `X25519Kyber768Draft00`) | `PostQuantumKeyAgreementEnabled` enterprise policy in the session user's policy store |
| Firefox | `mlkem768x25519` offered with a key share on desktop | the `security.tls.*` boolean preference for ML-KEM key exchange, written to the session's `prefs.js` |
| Safari | `X25519MLKEM768` in the releases that ship it (macOS 26, iOS 26) | the macOS or iOS release of the host or device |
| `node` | `X25519MLKEM768` when the linked OpenSSL is 3.5 or later and it is listed | `ecdhCurve` |

**Usage.**
```json
"network": { "tls": { "postQuantumKeyAgreement": "disabled" } }
```
```ts
const pq = await env.netlab.serve({ host: 'pq.app.test', tls: { groups: ['X25519MLKEM768'] } });
await page.goto(pq.url);
env.netlab.lastHandshake(pq).group;        // 'X25519MLKEM768', or HelloRetryRequest recorded when the client lacks it
await env.netlab.pack('pq-handshake-size').run(env);   // middlebox-style failures, outcome per scenario
```
- The report lists the groups the session offered as seen by the lab, and the mechanism that set them.

### 4.4 Signature algorithms
- Schemes from RFC 8446 §4.2.3: `ecdsa_secp256r1_sha256`, `ecdsa_secp384r1_sha384`, `rsa_pss_rsae_sha256/384/512`, `rsa_pss_pss_*`, `rsa_pkcs1_sha256/384/512` (certificates and TLS 1.2), `ed25519`, `ed448`, and legacy `rsa_pkcs1_sha1`/`ecdsa_sha1` for TLS 1.2 certificate signatures.
- Families differ in which schemes they accept for certificate signatures and for `CertificateVerify`: SHA-1 certificate signatures are rejected by all current browsers; Ed25519 certificates are accepted by some stacks and not others; the lab's `signatures` pack records each family's answer per version. The lab issues chains signed with each scheme to measure it.

**Usage.** `env.netlab.serve({ host, certificate: { key: 'ed25519' } })`, `{ key: 'rsa-2048', signature: 'sha1WithRSA' }`; `devicelab netlab pack run signatures --profile <id>` prints acceptance per scheme and engine.

### 4.5 Downgrade protection and GREASE
- TLS 1.3 clients check the ServerHello random sentinel; a server negotiating TLS 1.2 with a TLS 1.3 client while writing the sentinel triggers an abort (`ERR_TLS13_DOWNGRADE_DETECTED` in Chromium, a protocol-error alert in Firefox and Safari). Browsers no longer use version fallback, so `TLS_FALLBACK_SCSV` appears only in old versions' records.
- GREASE (RFC 8701): reserved values in cipher suites, extensions, groups, signature algorithms, versions and ALPN, plus QUIC transport-parameter GREASE and HTTP/2 and HTTP/3 reserved frame types and settings. Lab servers accept them and record them; intolerant-server scenarios reject them so a test can see the client's behaviour.

**Usage.** `env.netlab.serve({ host, tls: { faults: ['downgrade-sentinel'] } })` and `{ faults: ['grease-intolerant'] }`; the lab records the client's alert and the page shows the family's error name.

### 4.6 TLS behaviour per family and transport
| Behaviour | Chrome, Edge, Brave | Firefox | Safari | lite `cronet` | lite `gecko-components` | lite `apple` | lite `node` |
|---|---|---|---|---|---|---|---|
| TLS library | BoringSSL | NSS | Apple's stack | BoringSSL | NSS | Apple's stack | OpenSSL |
| Versions (default) | 1.2–1.3 | 1.2–1.3 | 1.2–1.3 | as Chrome | as Firefox | as the helper's macOS | 1.2–1.3 |
| Post-quantum hybrid | on | on (desktop) | on (macOS 26, iOS 26) | as Chrome | as Firefox | as the helper's macOS | OpenSSL 3.5+ |
| ECH | with HTTPS records | with DNS over HTTPS | as the OS release ships it | as Chrome | as Firefox | as the helper's macOS | — |
| ALPS | yes | — | — | yes | — | — | — |
| GREASE | yes | as the harvested ClientHello shows | as the harvested ClientHello shows | yes | as Firefox | as the helper's macOS | — |
| Session cache partitioning | `NetworkAnonymizationKey` | origin attributes | WebKit session rules | `NetworkAnonymizationKey` | origin attributes | one URLSession per partition | per partition (devicelab) |
| Certificate verifier | Chrome Certificate Verifier | PSM + mozilla::pkix | SecTrust | Chrome Certificate Verifier | PSM + mozilla::pkix | SecTrust | OpenSSL + devicelab policy |
| Handshake on the wire | Chrome's | Firefox's | Safari's (Apple's stack) | Chrome's (same BoringSSL and `//net` code) | Firefox's (same NSS and Necko code) | Apple's stack as URLSession uses it | Node's own (OpenSSL) |

Every cell that varies by version is filled from the harvest's lab captures for that version.

**Usage.** `devicelab net diag tls <profile>` prints this table for a profile, filled from data and confirmed against the lab, with each cell's evidence; `--engine lite --transport node` shows what a lite session on another transport sends instead.

### 4.7 Cipher-suite configuration
**What exists.** TLS 1.3 has five suites (`TLS_AES_128_GCM_SHA256`, `TLS_AES_256_GCM_SHA384`, `TLS_CHACHA20_POLY1305_SHA256`, and the rarely used `TLS_AES_128_CCM_SHA256` and `TLS_AES_128_CCM_8_SHA256`). Browsers offer the first three. TLS 1.2 browser suites are ECDHE with AES-GCM or ChaCha20-Poly1305, plus legacy CBC and RSA key-exchange suites per version.

| Surface | What it configures | Notes |
|---|---|---|
| Chromium | No suite list. BoringSSL fixes the TLS 1.3 suites and puts AES-GCM or ChaCha20-Poly1305 first according to hardware AES support | Suite behaviour is tested from the server side |
| Firefox | `security.ssl3.*` boolean preferences, one per TLS 1.2 suite (for example `security.ssl3.ecdhe_rsa_aes_128_gcm_sha256`) | Applied in the session's `prefs.js` |
| Safari | none exposed | Server-side testing |
| OpenSSL (`node`) | `ciphers` (TLS 1.2 and below, OpenSSL cipher-string syntax including `@SECLEVEL=n`), `ciphersuites` (TLS 1.3), `ecdhCurve`/groups, `sigalgs`, `secureOptions` (`SSL_OP_*`) | Full range |
| Lab servers | any suite, order, preference mode, group and signature list on BoringSSL, OpenSSL (including legacy provider and `@SECLEVEL=0` for RC4, 3DES, export and RSA key exchange) and rustls | The main way to test suite compatibility |

**Usage.**
```json
"network": { "tls": { "cipherSuites": { "firefox": { "security.ssl3.ecdhe_rsa_aes_128_gcm_sha256": false } } } }
```
```ts
// the question "which of my servers' configurations does this browser accept?" asked from the server side
const r = await env.netlab.matrix({ host: 'suites.app.test', tls: { cipherSuites: 'each-tls12-suite' } }).run(page);
r.table();   // suite → connected | rejected (error name) for this profile and engine
```
- The rules engine accepts `cipherSuites` keys only for families that expose them, and lists the mechanism per key.
- CLI: `devicelab netlab pack run cipher-suites --profile win11-chrome-stable-1080p --engine full` prints one row per suite.

### 4.8 ALPN negotiation
- **TCP.** Browsers offer `h2` and `http/1.1`; the server picks one in EncryptedExtensions (TLS 1.3) or ServerHello (TLS 1.2). A server without ALPN gets HTTP/1.1. A server that answers `no_application_protocol` (alert 120) fails the connection. HTTP/2 over TLS 1.2 requires an AEAD suite and ephemeral key exchange (RFC 9113 §9.2); a server that negotiates `h2` with a blocklisted suite gets `INADEQUATE_SECURITY`.
- **QUIC.** ALPN `h3` travels in the QUIC handshake's TLS ClientHello, alongside QUIC transport parameters (RFC 9000 §18) in their own TLS extension; there's no HTTP/1.1 fallback inside QUIC, so a failed QUIC handshake falls back to TCP.
- **ALPS.** Chromium sends HTTP/2 settings and `Accept-CH` through `application_settings` in the handshake, so client hints can be applied on the first request; the lab's BoringSSL server answers ALPS to test it.
- **Cleartext HTTP/2 (`h2c`)** is not offered by browsers; lab `h2c` servers show the HTTP/1.1 result.

**Usage.**
```ts
const s = await env.netlab.serve({ host: 'alpn.app.test', tls: { alpn: ['http/1.1'] } });
await page.goto(s.url);
await page.evaluate(() => performance.getEntriesByType('navigation')[0].nextHopProtocol);   // 'http/1.1'
await env.netlab.serve({ host: 'noalpn.app.test', tls: { alpn: 'reject' } });                // alert 120 → family error name
```
- `devicelab netlab pack run alpn` covers no ALPN, `http/1.1` only, `h2` only, alert 120, `h2` with a TLS 1.2 blocklisted suite, ALPS on and off.

### 4.9 TLS libraries compared (ADR 18)
| Property | OpenSSL | BoringSSL | NSS | rustls | Apple's stack |
|---|---|---|---|---|---|
| Lineage and licence | Apache-2.0 (3.x) | Google's OpenSSL fork; permissive (ISC and Apache-2.0) | MPL-2.0 | Apache-2.0, MIT or ISC | Apple's (Network.framework; Security framework sources published under APSL) |
| API stability | stable public API across 3.x | no stability promise; consumers pin a revision | stable C API | semver Rust API | stable OS API |
| QUIC API | native client QUIC (3.2) and server QUIC (3.5), plus a TLS-callback API for external QUIC stacks (3.5) | `SSL_QUIC_METHOD` (used by QUICHE, quiche and ngtcp2) | record-layer hooks used by neqo through `neqo-crypto` | `rustls::quic` | inside Network.framework |
| Post-quantum hybrid | ML-KEM (3.5) | yes | yes | yes (`aws-lc-rs` provider, default) | macOS 26, iOS 26 |
| Async private keys | providers | `SSL_PRIVATE_KEY_METHOD` | PKCS#11 | `SigningKey` trait | keychain and Secure Enclave |
| Renegotiation | full | client side, off unless enabled (`SSL_set_renegotiate_mode`) | secure renegotiation | not implemented | client side |
| Legacy protocols and suites | SSL 3.0 to TLS 1.3 with the legacy provider and `@SECLEVEL=0` | TLS 1.0 to 1.3 | TLS 1.0 to 1.3 | TLS 1.2 and 1.3 | TLS 1.0 to 1.3 |
| FIPS | FIPS provider | BoringCrypto module | FIPS mode | `aws-lc-rs` FIPS | corecrypto module |
| Used by | Node.js (`node` transport), lab servers | Chromium, Cronet, Android, QUICHE, quiche, lab servers (including ECH) | Firefox, `gecko-components` | lab servers | Safari, URLSession, `apple` transport |

**Which component uses which.**
```text
 Chrome / Edge / Brave ──► BoringSSL        lite cronet ──────────► BoringSSL (same revision as the milestone)
 Firefox ───────────────► NSS (+ neqo)      lite gecko-components ► NSS + neqo (Firefox's pinned versions)
 Safari ────────────────► Apple's stack     lite apple ───────────► Apple's stack (helper's macOS)
 Node.js ───────────────► OpenSSL           lite node ────────────► OpenSSL (Node's own handshake)
 network lab servers ───► BoringSSL, OpenSSL, rustls (crates/netlab-tls); quiche, ngtcp2/nghttp3, neqo (crates/netlab-quic)
```

**Usage.** A lab server picks its library per scenario, so a compatibility question can be asked against each server implementation a site might run:
```ts
await env.netlab.serve({ host: 'a.app.test', tls: { library: 'openssl', versions: ['1.2', '1.3'] } });
await env.netlab.serve({ host: 'b.app.test', tls: { library: 'rustls' } });
await env.netlab.serve({ host: 'c.app.test', quic: { library: 'ngtcp2' } });
```
- `devicelab netlab libs` lists the lab's linked library versions; the report records which library each lab server used.

### 4.10 Certificate validation
**Pipeline.**
```text
 server chain (leaf, intermediates) + stapled OCSP + SCTs (TLS ext, OCSP, embedded)
      │
      ▼
 path building: intermediates from the handshake, cache, AIA fetch (Chromium, Safari), preloaded intermediates (Firefox)
      │
      ▼
 per-certificate checks: signature algorithm and key size, validity period, basicConstraints, keyUsage,
 extendedKeyUsage (serverAuth), name constraints, policy constraints, critical extensions
      │
      ▼
 trust: anchor in the family root store or a locally trusted anchor; distrust rules (dates, per-CA constraints)
      │
      ▼
 revocation: CRLSets (Chromium), CRLite (Firefox), OCSP/Apple revocation service (Safari), stapled OCSP
      │
      ▼
 policy: CT compliance (number and diversity of SCTs for publicly trusted roots), maximum validity, HSTS/pinning
      │
      ▼
 hostname match (SAN dNSName/iPAddress; CN not used) → result + family error name
```

| Aspect | Chromium | Firefox | Safari | `node` transport |
|---|---|---|---|---|
| Verifier | Chrome Certificate Verifier (builtin `CertVerifyProc`) | mozilla::pkix inside PSM's `CertVerifier` | `SecTrustEvaluateWithError` | OpenSSL `X509_verify_cert` + `checkServerIdentity` |
| Root store | Chrome Root Store (from `net/data/ssl/chrome_root_store`, per milestone), plus locally trusted roots from the OS | Mozilla's root list in NSS `libnssckbi`, plus enterprise roots when imported | Apple's trust store per OS release | `tls.rootCertificates` (Mozilla-derived), system store with `--use-system-ca` |
| Missing intermediate | AIA fetching | intermediate preloading via Remote Settings | AIA fetching | fails (`UNABLE_TO_VERIFY_LEAF_SIGNATURE`) |
| Revocation | CRLSets; online OCSP off by default | CRLite filters delivered through Remote Settings | Apple's revocation service and OCSP | none by default |
| CT | required for publicly trusted roots; locally trusted roots exempt | required for publicly trusted roots on desktop (Firefox 135 onwards); locally trusted roots exempt | required for publicly trusted roots | none |
| Validity limits | CA/Browser Forum limits per issuance date | same | 398 days since 2020, CA/B Forum schedule after | none |

- **Distrust events as data.** Each event has the CA, the affected roots, the effective browser version and the cut-off (for example Chrome's distrust of Entrust certificates issued after 11 November 2024, effective from Chrome 131), so a profile at a given version gives that version's answer.
- **Name constraints.** Constraints on roots and intermediates are evaluated per family; Chromium's enterprise CA policies can attach name constraints to roots they add, and the verifier enforces them.
- **Maximum validity.** The CA/Browser Forum reduces maximum TLS certificate validity in steps (ballot SC-081: 200 days from March 2026, 100 days from March 2027, 47 days from March 2029); the rules data records each family's enforcement per version.

**Usage.**
```ts
// each certificate scenario is a host name the lab serves
for (const sc of ['expired', 'wrong-host', 'self-signed', 'untrusted-root', 'missing-intermediate',
                  'revoked-crlset', 'revoked-crlite', 'sha1-intermediate', 'name-constraint-violation',
                  'no-sct', 'too-long-validity', 'distrusted-ca-after-cutoff']) {
  const s = await env.netlab.serve({ host: `${sc}.app.test`, certificate: sc });
  const r = await page.goto(s.url).catch(e => e);
  expect(r.netError ?? 'ok').toBe(env.expected('certificates', sc));   // per-family expected outcome from data
}
```
- `devicelab netlab pack run certificates --profile <id> --engine lite,full` prints a table of scenario × engine × outcome and flags any difference from the recorded real-browser outcome.
- Report: `certificates.verifier` (component and version), `certificates.rootStore` (store and version), `certificates.revocation` and `certificates.ct` (mechanism and evidence).

### 4.11 Custom certificate authorities
Sessions trust the network lab's CA, and users' own test or corporate CAs, as locally trusted roots through each browser's own trust configuration, scoped to the session. A locally trusted root is a real trust path: path building, name constraints, CT exemptions for local roots and each family's local-anchor rules apply exactly as they do for a corporate CA.

| Browser or transport | Mechanism | Scope |
|---|---|---|
| Chrome, Edge, Brave (every OS) | Chromium's enterprise CA policies, available from Chrome 131: one adds CA certificates, one adds them with name constraints, one distrusts certificates; written to the user-level policy store of the session's OS user | the session's OS user |
| Firefox | the session profile's certificate database (`certutil -A -d sql:<profile> -n <name> -t C,,` into `cert9.db`); distrust with empty trust flags | the session's profile directory |
| Safari on macOS | trust settings in the login keychain of the session's macOS user (`security add-trusted-cert -r trustRoot -k login.keychain-db`), provisioned with the user's authorisation when devicelab creates the session user | the session's macOS user |
| Mobile Safari in the iOS Simulator | `xcrun simctl keychain <device> add-root-cert <file>` | the simulator device |
| Mobile Safari on iPhone and iPad | a configuration profile carrying the root, with full trust enabled in Certificate Trust Settings, installed by the device farm's provisioning | the device |
| Chrome on Android emulators and devices | the user CA store, which Chrome trusts | the device |
| lite `cronet` | `cronet_devicelab_ext` adds the roots to the Chrome Certificate Verifier's trust store as locally trusted anchors | the engine |
| lite `gecko-components` | the `xpcshell` host's profile certificate database, as for Firefox | the host's session namespace |
| lite `apple` | `SecTrustSetAnchorCertificates` with `SecTrustSetAnchorCertificatesOnly(false)` in the helper's trust delegate, so the system policy still runs | the helper session |
| lite `node` | the `ca` option, appended to Node's root list | the session |

- The lab CA is generated per run with a name constraint to the lab's test domains, so trusting it covers exactly those names.
- Distrust entries (`network.trust.distrust`) use the same mechanisms: Chromium's distrust policy, empty trust flags in NSS, `Deny` trust settings in the keychain, and removal from the anchor set in lite transports.

**Usage.**
```json
"network": {
  "trust": {
    "extraRoots": ["certs/netlab-ca.pem", "certs/corp-root.pem"],
    "distrust": ["certs/old-intermediate.pem"]
  }
}
```
```ts
const env = await launch(profile, { engine: 'full', netlab: true });   // the lab CA is added automatically
env.report().network.trust;
// [{ root: 'devicelab netlab CA (run 7f3c)', mechanism: 'chromium CA policy (session user)', verifiedBy: 'netlab' },
//  { root: 'Corp Root CA', mechanism: 'chromium CA policy (session user)', verifiedBy: 'netlab' }]
```
- CLI: `devicelab trust show <profile>` prints how each root reaches each browser on this host; `devicelab trust check <profile> --root certs/corp-root.pem` launches the browser and confirms on the lab that a leaf under that root validates and that a leaf under a distrusted intermediate fails with the family's error name.

### 4.12 Client certificates and mutual TLS
**Flow (TLS 1.3).**
```text
 ClientHello ─────────────────────────────────────►
                ◄──── ServerHello, {EncryptedExtensions}, {CertificateRequest (signature_algorithms,
                      certificate_authorities hint list)}, {Certificate}, {CertificateVerify}, {Finished}
 client selects an identity (the session's selection policy or preference)
 {Certificate (client chain)}, {CertificateVerify (signed with the client key)}, {Finished} ───►
                ◄──── application data, or alert certificate_required (116) / bad_certificate (42)
```
- TLS 1.2 differs: `CertificateRequest` precedes `ServerHelloDone`, and some servers (IIS-style) request client certificates only after the first request through renegotiation; the lab serves both.
- TLS 1.3 post-handshake authentication (RFC 8446 §4.6.2) is off by default in browsers; the lab's PHA scenario records each client's response.

**Technique: the identity in the session's own store, selected automatically by the browser's own setting.** devicelab imports each identity into the store the browser reads, and writes the browser's automatic-selection setting for the origin, so the browser itself presents the certificate in its own handshake.

| Browser or transport | Identity store | Automatic selection |
|---|---|---|
| Chrome, Edge, Brave | the platform store of the session's OS user: the NSS database on Linux, the user `MY` store on Windows, keychain identities on macOS | `AutoSelectCertificateForUrls` policy: URL pattern plus issuer or subject filter |
| Firefox | the session profile's `cert9.db`/`key4.db`; smart cards and HSMs as PKCS#11 modules in `pkcs11.txt` | `security.default_personal_cert` set to `Select Automatically` |
| Safari | keychain identities of the session's macOS user | an identity preference per host |
| lite `cronet` | `cronet_devicelab_ext` | per-origin `SSLClientCertIdentity` |
| lite `gecko-components` | the host profile's certificate database | as Firefox |
| lite `apple` | keychain identities of the helper's session user | `URLCredential(identity:certificates:persistence:)` returned from the challenge delegate |
| lite `node` | `key`, `cert`, `pfx`, `passphrase` per origin | per origin, from the profile |

- **Hardware tokens in tests:** SoftHSM2 serves as a PKCS#11 token holding test identities, loaded into NSS-based stores, so smart-card flows (PIN, token removal) are testable.
- The applied report records the store and selection setting that presented the certificate; the lab confirms it (`clientCertificate.subject`, and the handshake's stack as observed).

**Usage.**
```json
"network": {
  "trust": {
    "clientCertificates": [
      { "origin": "https://mtls.app.test", "pfx": "certs/alice.p12", "passphrase": "env:ALICE_P12_PASS" },
      { "origin": "https://hsm.app.test", "pkcs11": { "module": "softhsm2", "token": "test", "label": "bob", "pin": "env:BOB_PIN" } }
    ]
  }
}
```
```ts
const lab = env.netlab;
const portal = await lab.serve({ host: 'mtls.app.test', tls: { clientAuth: 'required', clientCAs: ['certs/users-ca.pem'] } });
await page.goto(portal.url);
expect(lab.lastHandshake(portal)).toMatchObject({ clientCertificate: { subject: 'CN=alice' }, stack: 'boringssl' });

// what a user without a certificate sees
await env.update({ network: { trust: { clientCertificates: [] } } });
const e = await page.goto(portal.url).catch(e => e);    // 'net::ERR_BAD_SSL_CLIENT_AUTH_CERT' in Chromium; the family's name elsewhere
```
- CLI: `devicelab netlab pack run mtls --profile <id>` covers required, optional, wrong CA, expired client certificate, empty `certificate_authorities`, TLS 1.2 renegotiation-based client auth, PHA, and token removal mid-session.

### 4.13 Encrypted Client Hello
- **How it works.** The client fetches an `ECHConfigList` from the `ech` parameter of the site's HTTPS DNS record (RFC 9460), encrypts the real (inner) ClientHello to the client-facing server's key, and sends an outer ClientHello with a public name. A server that can't decrypt returns retry configs authenticated with the public name's certificate; the client retries or falls back.
- **Per family.** Chromium uses ECH when its resolver returns HTTPS records with `ech`; Firefox uses ECH when DNS over HTTPS is active (`network.dns.echconfig.enabled`, `network.dns.http3_echconfig.enabled`); Safari uses it as the OS release ships it. GREASE ECH (a dummy extension) is sent when no config is known, per family.
- **Error names.** Chromium reports ECH-specific failures such as `ERR_ECH_FALLBACK_CERTIFICATE_INVALID`; CDP `securityDetails.encryptedClientHello` says whether ECH was used.
- **Lab.** The BoringSSL lab server holds ECH keys; the lab's DNS and DoH servers publish matching HTTPS records; scenarios cover accepted, rejected with retry configs, stale configs, mismatched public name, and ECH with HTTP/3.

**Usage.**
```json
"network": { "tls": { "encryptedClientHello": "enabled" }, "dns": { "httpsRecords": true, "dnsOverHttps": "lab" } }
```
```ts
const s = await env.netlab.serve({ host: 'private.app.test', tls: { ech: { publicName: 'public.app.test' } } });
await page.goto(s.url);
env.netlab.lastHandshake(s).ech;   // { offered: true, accepted: true, innerSni: 'private.app.test', outerSni: 'public.app.test' }
```

### 4.14 TLS diagnostics
| Tool | Engine and family | How it's turned on | What it gives |
|---|---|---|---|
| Key log (NSS key log format) | Chromium: `--ssl-key-log-file=<path>` and `SSLKEYLOGFILE`; Firefox: `SSLKEYLOGFILE` (NSS key logging); Node: `--tls-keylog=<path>` and the `keylog` event; `cronet` and `gecko-components` through their options; lab servers always | `launch(..., { keyLog: true })` | Decrypts captures in Wireshark |
| Packet capture | the lab's interfaces (libpcap) and the shaper's sockets | `netlab: { capture: true }` | `pcapng` per scenario with the key log embedded as a Decryption Secrets Block |
| Chrome NetLog | Chromium full mode (`--log-net-log=<path>`, `--net-log-capture-mode=Everything`, `chrome://net-export`), lite `cronet` | `netLog: { path, capture }` | Every socket, handshake, job race and stream, viewable in the NetLog viewer |
| CDP network events | Chromium | always on through `@devicelab/instrumentation` | `securityDetails`, `Network.loadingFailed.errorText`, timings |
| Firefox logging | `MOZ_LOG` modules (`nsHttp`, `nsSocketTransport`, `nsHostResolver`, `pipnss`, neqo's Rust log targets), `about:logging`, `about:networking` | `mozLog: '...'` | Necko and NSS decisions |
| WebDriver BiDi network events | Firefox, Chromium | through `@devicelab/instrumentation` | `network.fetchError` text, timings |
| Apple logging | `log stream --predicate 'subsystem == "com.apple.network"'` on the session's Mac, Web Inspector's network tab, `URLSessionTaskMetrics` | `appleNetLog: true` | CFNetwork and Network.framework decisions |
| Node diagnostics | `NODE_DEBUG=tls,http2,net`, `tlsSocket.enableTrace()`, undici `diagnostics_channel` events (`undici:request:create`, `undici:client:connected`, ...) | `nodeTrace: true` | OpenSSL handshake trace and undici lifecycle |
| ClientHello capture with a JA4-style summary | every client that connects to the lab | always on in the lab | Raw ClientHello, parsed fields and a stable summary string |
| Lab self-scan | lab servers | `devicelab netlab scan` | testssl.sh- and sslyze-style scan of each lab server, confirming it serves the configuration a scenario claims |

**ClientHello capture.** Lab TLS servers capture the raw ClientHello before processing it (BoringSSL's `select_certificate_cb`, OpenSSL's `SSL_CTX_set_client_hello_cb`, rustls's `Acceptor`), and lab QUIC servers capture it from the CRYPTO frames of the Initial packets. `crates/netlab-tls` parses it into fields (version, SNI, ALPN list, cipher suites, extensions in order, groups, key shares, signature algorithms, GREASE positions) and a JA4-style summary: transport (`t` TCP or `q` QUIC), TLS version, SNI present, suite and extension counts, first ALPN, and truncated hashes of the sorted suite and extension lists. Uses:
- **Knob verification:** a knob such as `postQuantumKeyAgreement` or `encryptedClientHello` is reported as applied once its effect appears in the captured ClientHello.
- **Transport parity:** lite `cronet` at milestone N and Chrome N produce the same summary and the same field lists (extension order compared as a set, since Chromium permutes it per connection); a difference is filed as a `cronet` integration bug with both captures attached. The `node` transport's capture shows Node's own OpenSSL ClientHello, and the report labels it that way.
- **Release diffs:** the harvest stores each browser version's captures, so changes between releases show up in `devicelab profile diff`.

**Usage.**
```ts
const env = await launch(profile, { engine: 'full', netlab: { capture: true }, keyLog: true, netLog: { capture: 'everything' } });
// ... run the test ...
const bundle = await env.netlab.exportCapture({ host: 'app.test' });   // out/app.test.pcapng with embedded secrets
env.netlab.handshakes({ host: 'app.test' }).map(h => h.clientHello.summary);
```
- `devicelab net diag tls win11-chrome-stable-1080p https://app.test/ --engine lite,full` runs both engines against the URL (through the lab when it's a lab host), prints both ClientHello field lists side by side, and highlights differences.
- `devicelab netlog view out/netlog.json` opens the NetLog viewer on a recorded log; `devicelab netlab scan --all` self-scans every running lab server.

### 4.15 Error names per family
| Situation | Chromium (`net::`) | Firefox | Safari (`NSURLError`) | `node` code | Page-visible result |
|---|---|---|---|---|---|
| Expired certificate | `ERR_CERT_DATE_INVALID` | `SEC_ERROR_EXPIRED_CERTIFICATE` | `ServerCertificateHasBadDate` (-1201) | `CERT_HAS_EXPIRED` | interstitial / `TypeError` |
| Not yet valid | `ERR_CERT_DATE_INVALID` | `MOZILLA_PKIX_ERROR_NOT_YET_VALID_CERTIFICATE` | `ServerCertificateNotYetValid` (-1204) | `CERT_NOT_YET_VALID` | interstitial / `TypeError` |
| Wrong host | `ERR_CERT_COMMON_NAME_INVALID` | `SSL_ERROR_BAD_CERT_DOMAIN` | `ServerCertificateUntrusted` (-1202) | `ERR_TLS_CERT_ALTNAME_INVALID` | interstitial / `TypeError` |
| Self-signed | `ERR_CERT_AUTHORITY_INVALID` | `MOZILLA_PKIX_ERROR_SELF_SIGNED_CERT` | `ServerCertificateUntrusted` (-1202) | `DEPTH_ZERO_SELF_SIGNED_CERT` | interstitial / `TypeError` |
| Unknown root | `ERR_CERT_AUTHORITY_INVALID` | `SEC_ERROR_UNKNOWN_ISSUER` | `ServerCertificateHasUnknownRoot` (-1203) | `SELF_SIGNED_CERT_IN_CHAIN` / `UNABLE_TO_GET_ISSUER_CERT_LOCALLY` | interstitial / `TypeError` |
| Missing intermediate | succeeds via AIA | succeeds if preloaded, else `SEC_ERROR_UNKNOWN_ISSUER` | succeeds via AIA | `UNABLE_TO_VERIFY_LEAF_SIGNATURE` | depends on family |
| Revoked | `ERR_CERT_REVOKED` | `SEC_ERROR_REVOKED_CERTIFICATE` | `ServerCertificateUntrusted` (-1202) | — | interstitial / `TypeError` |
| Weak signature | `ERR_CERT_WEAK_SIGNATURE_ALGORITHM` | `SEC_ERROR_CERT_SIGNATURE_ALGORITHM_DISABLED` | `ServerCertificateUntrusted` (-1202) | per OpenSSL security level | interstitial |
| Missing CT | `ERR_CERTIFICATE_TRANSPARENCY_REQUIRED` | the mozilla::pkix CT-insufficiency error | `ServerCertificateUntrusted` (-1202) | — | interstitial |
| No common version or suite | `ERR_SSL_VERSION_OR_CIPHER_MISMATCH` | `SSL_ERROR_NO_CYPHER_OVERLAP` / `SSL_ERROR_UNSUPPORTED_VERSION` | `SecureConnectionFailed` (-1200) | `ERR_SSL_*` from OpenSSL | error page / `TypeError` |
| Protocol error | `ERR_SSL_PROTOCOL_ERROR` | `SSL_ERROR_RX_*` family | `SecureConnectionFailed` (-1200) | OpenSSL reason | error page |
| Client certificate needed | `ERR_SSL_CLIENT_AUTH_CERT_NEEDED` / `ERR_BAD_SSL_CLIENT_AUTH_CERT` | the NSS error for a `certificate_required` or `handshake_failure` alert | `ClientCertificateRequired` (-1206) / `ClientCertificateRejected` (-1205) | `ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED` | error page |
| Downgrade detected | `ERR_TLS13_DOWNGRADE_DETECTED` | the NSS malformed-ServerHello error | `SecureConnectionFailed` (-1200) | — | error page |
| ECH failure | `ERR_ECH_FALLBACK_CERTIFICATE_INVALID` | the NSS ECH retry errors | `SecureConnectionFailed` (-1200) | — | error page |
devicelab's collectors extract the exact names from each browser's source per version; lite mode reports failures with the target family's own names, mapped from the transport's native code by this table.

**Usage.** `err.netError` on any failed navigation or request gives the family name; `env.network.lastFailure()` gives `{ familyName, transportCode, transport, phase: 'dns'|'connect'|'tls'|'http' }`; `devicelab net errors --family firefox --version 141` prints the version's full table.

### 4.16 TLS testing and acceptance
- **Methods:** the lab's TLS packs (versions, suites, groups, signatures, extensions, ALPN, resumption, 0-RTT, ECH, certificates, mTLS, downgrade, GREASE intolerance) run in full mode for every profile and in lite mode on every transport; expected outcomes come from the unmodified browsers.
- **Criteria:** 100% of TLS scenarios give the recorded outcome in full mode for every profile; lite mode on the profile's family transport matches full mode on 100% of scenarios (outcome, error name, negotiated version, suite, group, ALPN); `cronet` ClientHello field lists equal Chrome's at the same milestone on 100% of captures after GREASE normalisation (extension order compared as a set); every TLS knob is confirmed on the wire or rejected by the rules engine; the lab issues a leaf certificate in under 5 ms (ECDSA P-256) and a complete scenario server is ready in under 50 ms.

---

## Part 5. HTTP protocols
HTTP semantics (RFC 9110) and caching (RFC 9111) are shared by every version; the wire protocols differ in framing, multiplexing, prioritisation and connection management. Each transport runs its family's own implementation of each protocol (ADR 19), and the lab serves every protocol from independent server implementations so each browser's behaviour is measured against more than one peer.

### 5.1 HTTP/1.1
**Expected behaviour (RFC 9112).** Persistent connections with keep-alive, `Transfer-Encoding: chunked` and trailers, `Content-Length` framing, `100 Continue`, `101 Switching Protocols` for WebSocket, informational `103 Early Hints`, and one request at a time per connection: browsers open parallel connections instead of pipelining.

| Behaviour | Chromium | Firefox | Safari | `node` |
|---|---|---|---|---|
| Connections per host (same partition) | 6 | 6 (`network.http.max-persistent-connections-per-server`) | 6 | `connections` (set to 6 for browser profiles) |
| Total connections | 256 per socket pool | `network.http.max-connections` (900) | per CFNetwork | unlimited |
| Connections per proxy | 32 | per Necko preferences | per CFNetwork | per `ProxyAgent` |
| Pipelining | no | no | no | `pipelining: 1` |
| Idle connection reuse | per `//net` idle timeouts | per Necko keep-alive preferences | per CFNetwork | `keepAliveTimeout` from the server's `Keep-Alive` |
| Retry on a stale reused connection | idempotent requests retried once | same | same | devicelab retry rule per family |

**Lab.** HTTP/1.1 servers with keep-alive on or off, `Connection: close` mid-stream, chunked bodies with trailers, `100 Continue` and its absence, early `Content-Length` mismatches, header folding, very long headers, 103 Early Hints with `Link: rel=preconnect` and `rel=preload`, and slow-loris style slow headers.

**Usage.**
```ts
const h1 = await env.netlab.serve({ host: 'h1.app.test', http: { versions: ['1.1'], keepAlive: true, earlyHints: [{ link: '</app.css>; rel=preload; as=style' }] } });
await page.goto(h1.url);
env.netlab.connections({ host: 'h1.app.test' }).length;          // 6 when the page loads 20 images in parallel
await page.evaluate(() => performance.getEntriesByName(location.href)[0].firstInterimResponseStart > 0);  // 103 seen
```
- Pack: `devicelab netlab pack run http1` (connection limits, keep-alive, stale-connection retry, chunked and trailers, Early Hints, malformed framing).

### 5.2 HTTP/2
**Expected behaviour (RFC 9113).** One TLS connection per origin group carrying many streams; HPACK header compression (RFC 7541) with its dynamic table; SETTINGS exchange; connection and stream flow control (`WINDOW_UPDATE`); `RST_STREAM`; `GOAWAY` with the last processed stream ID; PING; priorities; extended CONNECT (RFC 8441) for WebSockets and WebTransport over HTTP/2; the ORIGIN frame (RFC 8336).

| Behaviour | Chromium | Firefox | Safari | `node` |
|---|---|---|---|---|
| Implementation | `//net` `SpdySession` | Necko `Http2Session` | CFNetwork | nghttp2 via `node:http2` |
| SETTINGS, initial windows, header-list size | Chromium's values per milestone | Necko's values per version | CFNetwork's per release | Node's defaults or undici options |
| Priority signals | RFC 9218 `Priority` header plus frame-level priority in HEADERS | RFC 9218 `Priority` header plus Necko's dependency scheme | per release | none |
| Server push | disabled (`SETTINGS_ENABLE_PUSH = 0`; push removed in Chrome 106) | as the harvested SETTINGS show | as the harvested SETTINGS show | off |
| Connection coalescing | certificate covers the host and DNS returns an IP the connection already uses | certificate covers the host and IP sets overlap; ORIGIN frame honoured | per CFNetwork | none (one connection per origin) |
| Extended CONNECT | WebSockets over HTTP/2 | WebSockets over HTTP/2 | per release | `node:http2` |
| GOAWAY handling | in-flight streams above last-stream-ID retried on a new connection | same | same | undici retry per family rule |

The harvest records each browser version's SETTINGS, window updates, priority frames and header order as the lab sees them; lite `cronet` and `gecko-components` produce the same frames because they run the same code, which the parity pack confirms frame by frame.

**Lab.** `h2` servers on nghttp2 (through `crates/netlab-tls` TLS front ends), with: configurable SETTINGS (tiny windows, `MAX_CONCURRENT_STREAMS = 1`, small header lists), HPACK table-size changes, GOAWAY at chosen points (graceful, with errors, with a last-stream-ID below in-flight streams), `RST_STREAM` with each error code, PING floods, `CONTINUATION` sequences, ORIGIN frames, `421 Misdirected Request` for coalesced requests the server refuses, and RFC 8441 WebSocket support toggled.

**Usage.**
```ts
const s = await env.netlab.serve({ host: 'h2.app.test', http: { versions: ['2'], settings: { maxConcurrentStreams: 2 }, faults: [{ at: 'stream:5', goaway: 'NO_ERROR' }] } });
await page.goto(s.url);
const frames = env.netlab.h2Frames({ host: 'h2.app.test' });    // ordered frames per direction, decoded
frames.client.filter(f => f.type === 'HEADERS').map(f => f.headers.priority);   // ['u=0, i', 'u=1', ...]
env.netlab.connections({ host: 'h2.app.test' }).length;          // 2: the GOAWAY forced a second connection
```
- Coalescing: `env.netlab.serve({ hosts: ['a.app.test', 'b.app.test'], certificate: { sans: ['a.app.test', 'b.app.test'] }, sameIp: true })`, then `env.netlab.coalescing()` reports which requests shared a connection; `{ http: { origin: ['https://b.app.test'] } }` adds an ORIGIN frame.
- Pack: `devicelab netlab pack run http2` (settings, flow control, GOAWAY, RST_STREAM codes, coalescing and 421, ORIGIN, extended CONNECT, priority signals).

### 5.3 QUIC and HTTP/3
**Expected behaviour.** QUIC v1 (RFC 9000) with TLS 1.3 inside the handshake (RFC 9001) and its loss detection and congestion control (RFC 9002); QUIC v2 (RFC 9369) and compatible version negotiation (RFC 9368); HTTP/3 (RFC 9114) with QPACK (RFC 9204); extensible priorities (RFC 9218) with `PRIORITY_UPDATE`; datagrams (RFC 9221, RFC 9297); WebSockets over HTTP/3 (RFC 9220); WebTransport over HTTP/3.

```text
 Client                                                      Server
 Initial[CRYPTO: ClientHello (ALPN h3, quic_transport_parameters, key_share)] ─────►   (padded to ≥ 1200 bytes)
                 ◄───── Initial[CRYPTO: ServerHello], Handshake[EncryptedExtensions, Certificate, CertificateVerify, Finished]
 Handshake[Finished], 1-RTT[SETTINGS, QPACK streams, HEADERS (GET /)] ─────────────►
                 ◄───── 1-RTT[HANDSHAKE_DONE, NEW_CONNECTION_ID, NEW_TOKEN, HEADERS, DATA]
 resumption: Initial + 0-RTT[HEADERS] in the first flight when a ticket allows early data
```

| Behaviour | Chromium (QUICHE) | Firefox (neqo) | Safari (CFNetwork) | `node` (`node:quic` + nghttp3) |
|---|---|---|---|---|
| QUIC versions offered | as the harvested Initial packets show | same | same | `node:quic` defaults |
| Transport parameters | QUICHE's per milestone | neqo's per version | CFNetwork's per release | ngtcp2 defaults or devicelab options |
| Congestion control | QUICHE's (BBR or Cubic per milestone) | neqo's (Cubic, NewReno) | per release | ngtcp2's (Cubic, BBR) |
| 0-RTT | for safe requests with a valid ticket | same | same | session tickets via `node:quic` |
| Connection migration | on network change (mobile) | per version | per release | ngtcp2 path validation |
| Datagrams | for WebTransport | for WebTransport | per release | ngtcp2 datagram frames |

**Lab.** `crates/netlab-quic` runs HTTP/3 servers on quiche (BoringSSL), ngtcp2 with nghttp3 (OpenSSL 3.5's QUIC TLS API or BoringSSL) and neqo-server (NSS), on Linux with UDP GSO and GRO for line-rate tests. Faults: dropped or reordered Initial packets, ClientHello split across Initials (post-quantum key shares), Retry with address-validation tokens, Version Negotiation, stateless reset, `CONNECTION_CLOSE` with each transport and application error, `H3_*` errors, QPACK blocked streams, path MTU black holes, NAT rebinding to exercise migration, UDP blocked entirely, and 0-RTT rejected.

**Usage.**
```ts
const q = await env.netlab.serve({ host: 'h3.app.test', http: { versions: ['3', '2'] }, quic: { library: 'quiche', versions: ['v1', 'v2'] } });
await page.goto(q.url);                       // first load: h2, Alt-Svc advertised
await page.goto(q.url);                       // second load: h3 via the Alt-Svc cache
env.netlab.quic({ host: 'h3.app.test' }).at(-1);
// { version: 'v1', alpn: 'h3', transportParameters: {...}, zeroRtt: 'accepted', clientHello: { summary: 'q13d...' } }

await env.netlab.update(q, { quic: { faults: ['udp-blocked'] } });
await env.network.clear('alt-svc'); await page.goto(q.url);
env.network.lastResponse(q.url).protocol;     // 'h2', with the alternative marked broken in the transport's state
```
- Pack: `devicelab netlab pack run http3` (versions, Retry, 0-RTT, migration, MTU, UDP blocked, every `CONNECTION_CLOSE` and `H3_*` code, QPACK).

### 5.4 Protocol discovery and racing
```text
 navigation to https://app.test/
   │
   ├─ DNS: A/AAAA + HTTPS record (RFC 9460) ── alpn="h3,h2", ech=..., ipv4hint/ipv6hint
   │
   ├─ Alt-Svc cache (RFC 7838) for (origin, partition)?  h3=":443"; ma=86400
   │
   ├─ alternative known (HTTPS record or Alt-Svc, not marked broken)
   │     ├─ QUIC job ───────────────┐  race: QUIC starts first; TCP job starts after a short delay
   │     └─ TCP+TLS job (h2/h1.1) ──┤  winner serves the request; the loser is cancelled
   │                                └─ QUIC failure → alternative marked broken (exponential backoff from 5 min)
   └─ no alternative → TCP+TLS with Happy Eyeballs (RFC 8305: IPv6 first, IPv4 after 250 ms; v3 draft adds HTTPS-record-aware ordering)
```
- **HTTPS records.** Chromium, Firefox and Safari use the `alpn` parameter of HTTPS records to start HTTP/3 without a prior Alt-Svc, and use HTTPS records to upgrade `http://` navigations; Firefox does this with DoH active.
- **Alt-Svc.** Entries are cached per origin and network partition, with `ma` lifetimes and `persist`; `Alt-Svc: clear` removes them.
- **Broken alternatives.** A failed QUIC attempt marks the alternative broken; the mark doubles in duration on each failure and is cleared on network change.
- **Happy Eyeballs.** Attempt order and delays per family come from the harvest's dual-stack scenarios.

**Usage.**
```ts
await env.netlab.dns.set('app.test', { https: { alpn: ['h3', 'h2'], ipv4hint: ['127.0.0.1'] } });
await page.goto('https://app.test/');
env.network.lastResponse('https://app.test/').protocol;   // 'h3' on the first load, discovered from DNS
env.network.state().altSvc;                                // [{ origin, partition, alternative: 'h3', expires, broken: false }]
```
- Packs: `discovery` (HTTPS records, Alt-Svc lifetimes and clearing, broken marking and recovery), `happy-eyeballs` (IPv6 broken, IPv6 slow, IPv4-only, NAT64).

### 5.5 WebSocket, EventSource and WebTransport
| API | Specs | Wire | Lab |
|---|---|---|---|
| WebSocket | WHATWG WebSockets, RFC 6455, RFC 7692 (permessage-deflate) | HTTP/1.1 Upgrade; HTTP/2 extended CONNECT (RFC 8441); HTTP/3 (RFC 9220) in the browser versions that ship it | all three, with close codes, fragmentation, ping/pong, compression parameters, oversized frames |
| EventSource | WHATWG HTML server-sent events | a long-lived HTTP response, `text/event-stream` | `retry:`, `Last-Event-ID` reconnection, comments, chunk boundaries inside events, 204 to stop |
| WebTransport | W3C WebTransport, draft-ietf-webtrans-http3, draft-ietf-webtrans-http2 | HTTP/3 extended CONNECT with `:protocol = webtransport`, bidirectional and unidirectional streams, datagrams; HTTP/2 capsules | both, with `serverCertificateHashes` (self-signed, ≤ 14 days, ECDSA) |

**Usage.**
```ts
const ws = await env.netlab.serve({ host: 'ws.app.test', websocket: { over: ['h2'], deflate: true, script: 'echo' } });
await page.evaluate(u => new Promise(r => { const s = new WebSocket(u); s.onopen = () => s.send('hi'); s.onmessage = e => r(e.data); }), ws.wsUrl);
env.netlab.websockets({ host: 'ws.app.test' })[0];   // { over: 'h2', extensions: 'permessage-deflate', frames: [...] }

const wt = await env.netlab.serve({ host: 'wt.app.test', webtransport: { script: 'datagram-echo' }, certificate: { selfSignedForHashes: true } });
// the page uses new WebTransport(url, { serverCertificateHashes: [{ algorithm: 'sha-256', value }] })
```
- Pack: `realtime` (WebSocket over each version, close codes, compression; EventSource reconnection; WebTransport streams, datagrams and certificate hashes).

### 5.6 Connection management and multiplexing
**Partitioning.** Chromium keys socket pools, HTTP/2 and QUIC sessions, TLS session caches and Alt-Svc state by `NetworkAnonymizationKey` (top-frame site plus whether the request is cross-site); Firefox by origin attributes (first-party isolation and network partitioning by top-level site); Safari by WebKit session and its partitioning rules. A third-party resource embedded under two different top-level sites uses two different connections.

```text
 Chromium socket-pool group key
 ┌──────────────────────────────────────────────────────────────────────────────┐
 │ scheme://host:port │ privacy mode │ NetworkAnonymizationKey │ secure-DNS policy │
 │                    │ (credentials)│ (top-frame site, cross-site bit)            │
 └──────────────────────────────────────────────────────────────────────────────┘
 requests with crossorigin=anonymous (no credentials) use a separate group from credentialed ones
```

**Speculative connections.** `<link rel=preconnect>` (with or without `crossorigin`, which selects the credentials group), `<link rel=dns-prefetch>`, `Link` headers in 103 Early Hints, and the browser's own predictors open connections before requests need them; `PerformanceResourceTiming` then shows zero connect time for the request that reuses the connection.

**Reuse and lifetimes.** Idle sockets are reused per family timeouts; HTTP/2 and HTTP/3 sessions are reused for every request in the same partition while open; connections close on network change, on `GOAWAY`, and on idle timeout (QUIC `max_idle_timeout`).

**HTTP cache partitioning.** Chromium keys the cache by top-frame site, frame site and URL (with the cross-site bit); Firefox by top-level site; Safari by top-frame. The fetch-semantics layer applies the family's key with `node` and `apple`; `cronet` and `gecko-components` run the browser's own cache.

**Usage.**
```ts
// a third-party font under two top-level sites
await page.goto('https://site-a.test/');  await page.goto('https://site-b.test/');
env.netlab.connections({ host: 'fonts.cdn.test' }).map(c => c.partition);   // ['https://site-a.test', 'https://site-b.test']

// preconnect shows up as a connection with no request on it until the font loads
await page.setContent('<link rel=preconnect href="https://fonts.cdn.test" crossorigin>');
env.netlab.connections({ host: 'fonts.cdn.test', idle: true }).length;      // 1
```
- `env.network.state()` returns the transport's live state: open connections per group, Alt-Svc entries, broken alternatives, HSTS entries, TLS sessions; `devicelab net state <session-id>` prints it for a running session.
- Pack: `connections` (per-host limits, partitioning, preconnect with and without `crossorigin`, Early Hints preconnect, idle reuse, network change).

### 5.7 Protocol compatibility matrix
| Feature | Chromium | Firefox | Safari | lite `cronet` | lite `gecko-components` | lite `apple` | lite `node` |
|---|---|---|---|---|---|---|---|
| HTTP/1.1 | yes | yes | yes | `//net` | Necko | CFNetwork | undici |
| HTTP/2 | yes | yes | yes | `//net` | Necko | CFNetwork | undici + nghttp2 |
| HTTP/3 (QUIC v1) | yes | yes | yes | QUICHE | neqo | CFNetwork | `node:quic` + nghttp3 |
| HTTPS-record discovery | yes | with DoH | yes | `//net` | Necko | CFNetwork | devicelab resolver |
| Alt-Svc | yes | yes | yes | `//net` | Necko | CFNetwork | devicelab cache |
| WebSocket over HTTP/2 | yes | yes | per release | `//net` | Necko | per release | `node:http2` |
| WebTransport over HTTP/3 | yes | yes | per release | `//net` WebTransport client | Necko | per release | devicelab over `node:quic` |
| 103 Early Hints | preconnect and preload honoured | per version | per release | `//net` + fetch layer | Necko | fetch layer | fetch layer |
| zstd content encoding | per milestone | per version | per release | `//net` | Necko | fetch layer | fetch layer (`zlib.zstdDecompress`) |
Cells that vary by version are filled from the harvest, and the report quotes them per profile.

**Usage.** `devicelab net matrix <profile>` prints the matrix for one profile with each cell's evidence; `devicelab net matrix --compare chrome-140,firefox-141,safari-18` prints several side by side.

### 5.8 HTTP testing and acceptance
- **Methods:** every HTTP pack in full mode for every profile (expected outcomes recorded from the unmodified browsers), and in lite mode on the profile's family transport and on `node`; frame-level comparison of HTTP/2 and HTTP/3 between Chrome and lite `cronet`, and between Firefox and lite `gecko-components`.
- **Criteria:** 100% of HTTP scenarios match the recorded outcome in full mode; lite on the family transport matches full mode on 100% of scenarios (outcome, `nextHopProtocol`, connection count, coalescing, error name); HTTP/2 SETTINGS, window updates and priority signals from `cronet` equal Chrome's at the same milestone on 100% of captures; protocol discovery picks the same protocol on the first and second load in 100% of discovery scenarios; lab HTTP/3 servers sustain 1 Gbit/s on loopback with GSO on Linux.

---

## Part 6. DNS
**Expected behaviour.** Each family resolves names with its own resolver: Chromium's built-in asynchronous resolver with DNS over HTTPS (RFC 8484), Firefox's native resolver and TRR (its DoH client), Safari's system resolver, and Node's c-ares resolver; each queries A, AAAA and HTTPS (RFC 9460) records, caches answers by TTL and partition, and exposes timing in `domainLookupStart`/`domainLookupEnd`.

**Technique: every session resolves through the lab's DNS service over DoH.** The lab runs an authoritative test zone and a DoH endpoint (with DoT, RFC 7858, and DoQ, RFC 9250, on the same zone); each session's browser or transport is configured to use the lab's DoH endpoint in strict mode, so the browser's own resolver code runs, HTTPS records and ECH configs arrive as in production, and every mapping in `network.dns.map` is a record in the zone. Names outside the zone are forwarded by the lab resolver to the host's upstream resolver, so real sites stay reachable.

| Browser or transport | Configuration |
|---|---|
| Chromium | `DnsOverHttpsMode` = `secure` and `DnsOverHttpsTemplates` = the lab's DoH URL, as policies of the session user |
| Firefox | `network.trr.mode` = 3 and `network.trr.uri` = the lab's DoH URL; the lab CA in the profile's database |
| Safari (macOS host) | a DNS-settings configuration profile pointing the session host's encrypted DNS at the lab |
| Mobile Safari (Simulator and devices) | a DNS-settings configuration profile on the device |
| lite `cronet` | secure DNS mode and the DoH server set through `cronet_devicelab_ext` |
| lite `gecko-components` | the same TRR preferences in the host's `prefs.js` |
| lite `apple` | `NWParameters.PrivacyContext.default.requireEncryptedNameResolution(true, fallbackResolver: .https(<lab DoH URL>, serverAddresses: [...]))` in the helper |
| lite `node` | devicelab's DoH client (RFC 8484 over undici) as the lookup function of the session's dispatcher |

**Lab zone features.** A, AAAA, CNAME chains, HTTPS and SVCB with `alpn`, `port`, `ipv4hint`, `ipv6hint`, `ech` and `no-default-alpn`, TTLs from 0 upward, NXDOMAIN, SERVFAIL, truncated UDP answers, slow answers, answers that change mid-session, and wildcard records for generated host names.

**Usage.**
```json
"network": { "dns": { "map": { "app.test": "127.0.0.1", "api.app.test": "::1" }, "httpsRecords": true } }
```
```ts
await env.netlab.dns.set('cdn.app.test', { a: ['127.0.0.2'], ttl: 5, https: { alpn: ['h3'] } });
await env.netlab.dns.set('down.app.test', { rcode: 'SERVFAIL' });
const e = await page.goto('https://down.app.test/').catch(e => e);   // 'net::ERR_NAME_NOT_RESOLVED' in Chromium
env.netlab.dns.queries({ name: 'cdn.app.test' });   // [{ type: 'HTTPS', via: 'doh', from: 'session 7f3c', at }]
```
- CLI: `devicelab netlab dns show` prints the zone; `devicelab netlab dns query cdn.app.test HTTPS` queries it.
- The report shows the resolver in use per engine (`chromium built-in resolver, DoH secure mode → netlab`) and, per knob, the policy or preference that set it.
- Acceptance: every DNS scenario (TTL expiry, CNAME chains, SERVFAIL, NXDOMAIN, HTTPS records, ECH configs) gives the same result in lite mode on the family transport as in full mode; resolver timing entries are non-zero on cold lookups and zero on cache hits in both engines.

---

## Part 7. Proxies, PAC and proxy authentication
**Expected behaviour.** HTTP proxies (absolute-form requests for `http://`, `CONNECT` tunnels for `https://` and `wss://`), HTTPS proxies (TLS to the proxy), SOCKS5 (RFC 1928) with remote DNS, PAC files (`FindProxyForURL` with `dnsResolve`, `myIpAddress`, `isInNet`, `shExpMatch`, `dnsDomainIs`, `weekdayRange` and the rest of the PAC helper set), bypass lists, fallback through a PAC result's list (`PROXY a; PROXY b; DIRECT`), and proxy authentication (Basic, Digest, NTLM, Negotiate with Kerberos). HTTP/3 to a destination behind an HTTP proxy uses TCP, because QUIC isn't tunnelled through `CONNECT`; MASQUE `CONNECT-UDP` (RFC 9298) proxies tunnel QUIC.

| Browser or transport | Configuration |
|---|---|
| Chromium | `--proxy-server`, `--proxy-pac-url`, `--proxy-bypass-list` at launch; `AuthSchemes`, `AuthServerAllowlist` and `AuthNegotiateDelegateAllowlist` policies for Negotiate |
| Firefox | `network.proxy.type` (1 manual, 2 PAC), `network.proxy.http`, `network.proxy.ssl`, `network.proxy.socks`, `network.proxy.socks_remote_dns`, `network.proxy.autoconfig_url`, `network.proxy.no_proxies_on`; `network.negotiate-auth.trusted-uris` |
| Safari | the session host's network-service proxy settings (`networksetup -setwebproxy`, `-setsecurewebproxy`, `-setsocksfirewallproxy`, `-setautoproxyurl`) |
| lite `cronet` | a fixed proxy configuration or PAC URL set through `cronet_devicelab_ext` (`//net`'s own PAC evaluation) |
| lite `gecko-components` | the same Firefox preferences in the host |
| lite `apple` | `URLSessionConfiguration.connectionProxyDictionary` with HTTP, HTTPS, SOCKS and PAC keys |
| lite `node` | undici `ProxyAgent` per PAC result, with PAC files evaluated by devicelab's PAC evaluator in an isolated realm that provides the PAC helper functions |

**Lab proxies.** HTTP, HTTPS and SOCKS5 proxies, a PAC file server, a WPAD host, a MASQUE `CONNECT-UDP` proxy, proxy authentication with Basic, Digest and NTLM, and Negotiate against a Kerberos KDC that the lab runs for its test realm; faults: proxy refuses `CONNECT`, proxy returns 407 repeatedly, proxy closes mid-tunnel, PAC script throws, PAC returns an unreachable first proxy.

**Usage.**
```json
"network": { "proxy": { "pac": "proxies/corp.pac", "auth": { "scheme": "negotiate", "realm": "NETLAB.TEST", "principal": "alice" } } }
```
```ts
const corp = await env.netlab.proxy({ kind: 'http', auth: 'ntlm', pac: { file: 'proxies/corp.pac' } });
await page.goto('https://app.test/');
env.netlab.proxyLog(corp);   // [{ method: 'CONNECT', target: 'app.test:443', auth: 'ntlm', status: 200 }]
```
- Pack: `corporate-proxy` (PAC fallback lists, bypass rules, 407 flows for each scheme, HTTP/3 behind an HTTP proxy, MASQUE).
- Report: the proxy configuration, the mechanism that applied it, and the protocol each request used through it.

---

## Part 8. Fetch semantics, cookies, the HTTP cache and security policies
The fetch-semantics layer (`@devicelab/lite-net`) implements the standards above the transport from the specs, with every version-dependent rule as data extracted per browser version. In full mode the same rules are the browser's own; the parity harness compares the two.

| Area | Specs | Per-version data | What a test sees |
|---|---|---|---|
| Request construction | Fetch | `Accept` per destination, `Accept-Encoding` list, default `Priority` per destination, header order per family | `env.network.lastRequest(url).headers` in sent order |
| CORS and preflight | Fetch | preflight cache lifetime cap, wildcard rules, `Access-Control-Request-Private-Network` and local-network-access rules | `TypeError` and the console message text of the family |
| CORP, COEP, COOP, ORB | Fetch, HTML | ORB blocking rules per version | blocked responses, `crossOriginIsolated` |
| CSP | CSP 3 | supported directives and keywords per version | violation reports, `securitypolicyviolation` events |
| Mixed content | Mixed Content Level 2 | which destinations are auto-upgraded and which blocked, per version | upgraded URL in resource timing, blocked requests |
| HSTS | RFC 6797 | the preload list compiled into each version (`transport_security_state_static.json` for Chromium, `nsSTSPreloadList.inc` for Firefox) | 307 internal redirects in Chromium's network log, upgraded URLs |
| HTTPS upgrades and HTTPS-First | browser behaviour | per version and setting (Chromium HTTPS-Upgrades and HTTPS-First mode; Firefox HTTPS-First and HTTPS-Only) | upgraded navigations, fallback to `http://` on failure, interstitials |
| Referrer policy | Referrer Policy | default `strict-origin-when-cross-origin`, per-version trimming rules | `Referer` header, `document.referrer` |
| Client hints | User-Agent Client Hints, Client Hints Infrastructure | low-entropy defaults, `Accept-CH`, `Critical-CH` retry, delegation through Permissions-Policy, ALPS delivery in Chromium | `Sec-CH-UA*` headers per request |
| Fetch metadata | Fetch Metadata | `Sec-Fetch-*` values per destination and initiator | headers per request |
| Cookies | RFC 6265bis, CHIPS | `SameSite` default (Lax by default in Chromium), `Partitioned` support, third-party cookie setting (Chromium setting, Firefox Total Cookie Protection, Safari ITP), cookie prefixes, size and count limits | `document.cookie`, Cookie Store API, `Cookie` headers |
| HTTP cache | RFC 9111 | partition key per family, heuristic freshness, `stale-while-revalidate`, `no-vary-search` support per version | `transferSize`, `deliveryType: 'cache'`, revalidation requests |
| Service-worker interception | Service Workers | navigation preload, static routing API per version | `FetchEvent`s, `workerStart` in timing |
| Local network access | Chromium's local-network-access rules (preflight in earlier versions, a permission in later ones) | rules per version | preflights, permission prompts through the `Page` API |
| Content encoding | RFC 9110, RFC 7932 (brotli), RFC 8878 (zstd) | supported encodings per version | decoded bodies, `encodedBodySize` |
| Beacons and keepalive | Beacon, Fetch `keepalive` | in-flight keepalive byte limit (64 KiB) | requests surviving page unload |

**Usage.**
```ts
// mixed content as a given browser version handles it
await page.goto('https://app.test/mixed.html');   // the page loads http:// images and scripts
env.network.requests({ page }).map(r => [r.url, r.outcome]);
// [['https://cdn.test/a.png', 'auto-upgraded'], ['http://cdn.test/a.js', 'blocked:mixed-content']]

// cookies with the profile's third-party setting
await env.update({ browser: { settings: { thirdPartyCookies: 'block' } } });
await page.goto('https://site-a.test/embeds-b.html');
env.network.cookies({ partition: 'https://site-a.test' });   // partitioned cookies only
```
- Each area appears in the report's `network.semantics` section with status, mechanism (`implementation` with the rule data's version, or `real-component` where `cronet` or `gecko-components` own it) and evidence.
- CLI: `devicelab net rules <profile> --area mixed-content` prints the rule data a profile uses for one area.
- Acceptance: the web-platform-tests in `fetch/`, `cors/`, `content-security-policy/`, `mixed-content/`, `referrer-policy/`, `cookies/`, `client-hints/`, `fetch/metadata/`, `service-workers/` and `html/cross-origin-*` give the same results in lite and full mode on 99% of tests per directory.

---

## Part 9. Secure contexts and isolation
**`[SecureContext]` gating.** Interfaces marked `[SecureContext]` in Web IDL (WebGPU, `crypto.subtle`, service workers, the Clipboard API, Web Bluetooth, WebUSB, WebHID, WebAuthn, `navigator.storage`, `PaymentRequest` and many more) exist only in secure contexts: `https:`, `wss:`, `file:` per family rules, `http://localhost`, `http://*.localhost`, `http://127.0.0.0/8` and `http://[::1]`, plus any origin in `trust.treatAsSecure`. Lite mode applies this per browsing context and per worker, with the ancestor chain rule (a secure frame inside an insecure parent is not a secure context), so feature detection on an `http://` LAN address takes the same path as in the browser.

**Cross-origin isolation.** COOP (`same-origin`) and COEP (`require-corp` or `credentialless`) set `crossOriginIsolated`, which gates `SharedArrayBuffer`, `performance.measureUserAgentSpecificMemory()` and the resolution of `performance.now()` (in Chromium, 100 µs when not isolated and 5 µs when isolated). Document-Isolation-Policy and per-family timer values come from data.

**Permissions Policy, sandboxed iframes, Local Network Access and storage partitioning** follow the same per-version data: `allow` attributes and `Permissions-Policy` headers decide feature availability per frame; `sandbox` flags turn off scripts, forms, popups, top navigation and same-origin access; storage is partitioned by top-level site per family rules.

**Treat-as-secure configuration.**
| Browser or transport | Mechanism |
|---|---|
| Chromium | `OverrideSecurityRestrictionsOnInsecureOrigin` policy with the origin list |
| Firefox | `dom.securecontext.allowlist` with the host list |
| Safari | origins served through the lab's TLS front end with the session-trusted CA, which makes them `https:` |
| lite mode (every transport) | the secure-context layer reads `trust.treatAsSecure` |

**Usage.**
```json
"network": { "trust": { "treatAsSecure": ["http://192.168.1.20:3000"] } }
```
```ts
await page.goto('http://192.168.1.20:3000/');
await page.evaluate(() => [isSecureContext, 'gpu' in navigator, 'serviceWorker' in navigator]);   // [true, true, true]
await page.goto('http://192.168.1.21:3000/');
await page.evaluate(() => [isSecureContext, 'gpu' in navigator]);                                  // [false, false]
```
- `devicelab net secure-context <profile> <url>` prints whether a URL is a secure context in that profile, why, and which `[SecureContext]` interfaces it gains.
- Acceptance: secure-context gating in lite mode matches full mode on the platform-surface probe for `http:`, `https:`, loopback, `*.localhost`, treated-as-secure origins and nested frames, for every profile; `crossOriginIsolated` and `performance.now()` resolution match in 100% of isolation scenarios.

---

## Part 10. Network profiles
A profile can carry a `network` section. Every knob is a setting the target browser itself supports; the rules engine checks it against the browser version and rejects values the version doesn't have.

```json
"network": {
  "transport": "auto",
  "protocols": { "http2": true, "http3": "auto", "forceQuicOn": ["app.test:443"], "webTransport": true },
  "tls": {
    "minVersion": "1.2", "maxVersion": "1.3",
    "postQuantumKeyAgreement": "default", "encryptedClientHello": "default", "zeroRtt": "default",
    "cipherSuites": { "firefox": { "security.ssl3.ecdhe_rsa_aes_128_gcm_sha256": true } }
  },
  "dns": { "map": { "app.test": "127.0.0.1" }, "httpsRecords": true, "dnsOverHttps": "lab" },
  "proxy": { "pac": "proxies/corp.pac", "bypass": ["*.internal.test"], "auth": { "scheme": "negotiate", "principal": "alice" } },
  "trust": {
    "extraRoots": ["certs/netlab-ca.pem"],
    "distrust": [],
    "clientCertificates": [{ "origin": "https://mtls.app.test", "cert": "certs/client.pem", "key": "certs/client.key" }],
    "treatAsSecure": ["http://192.168.1.20:3000"],
    "certificateTransparency": "default"
  },
  "security": { "httpsUpgrades": "default", "httpsFirst": "off", "localNetworkAccess": "default" },
  "shaping": { "preset": "4g" },
  "diagnostics": { "keyLog": false, "netLog": "off", "capture": false }
}
```

How each knob is applied:

| Knob | Profile key | Chromium, full mode | Firefox, full mode | Safari, full mode | Lite `cronet` | Lite `gecko-components` | Lite `apple` | Lite `node` |
|---|---|---|---|---|---|---|---|---|
| Minimum and maximum TLS version | `tls.minVersion`, `tls.maxVersion` | `SSLVersionMin` policy (maximum TLS 1.3) | `security.tls.version.min`, `security.tls.version.max` (3 = TLS 1.2, 4 = TLS 1.3) | the macOS release's TLS client | `cronet_devicelab_ext` SSL config | Firefox preferences | `tlsMinimumSupportedProtocolVersion`, `tlsMaximumSupportedProtocolVersion` | `minVersion`, `maxVersion` |
| HTTP/2 | `protocols.http2` | `--disable-http2` when off | `network.http.http2.enabled` | on (CFNetwork) | `enable_http2` | Firefox preference | on | `allowH2` |
| HTTP/3 off | `protocols.http3: false` | `QuicAllowed` policy | `network.http.http3.enable` | Safari's HTTP/3 feature flag | `enable_quic` | Firefox preference | `assumesHTTP3Capable` off, Alt-Svc off | QUIC off |
| HTTP/3 forced on an origin | `protocols.forceQuicOn` | `--origin-to-force-quic-on` | `network.http.http3.alt-svc-mapping-for-testing` | an HTTPS record with `alpn=h3` from the lab | `quic_hints` | Firefox preference | `assumesHTTP3Capable` on the request | QUIC first for that origin |
| Post-quantum key exchange | `tls.postQuantumKeyAgreement` | `PostQuantumKeyAgreementEnabled` policy | the ML-KEM `security.tls.*` preference | the macOS release | `cronet_devicelab_ext` SSL config | Firefox preference | the macOS release | `ecdhCurve` |
| Encrypted Client Hello | `tls.encryptedClientHello` | `EncryptedClientHelloEnabled` policy | `network.dns.echconfig.enabled`, `network.dns.http3_echconfig.enabled` | the macOS release | `cronet_devicelab_ext` SSL config | Firefox preferences | the macOS release | — |
| 0-RTT | `tls.zeroRtt` | `//net` default per milestone | `security.tls.enable_0rtt_data` | the macOS release | `//net` default | Firefox preference | the macOS release | session reuse with early data |
| TLS 1.2 cipher suites | `tls.cipherSuites.firefox` | — | `security.ssl3.*` | — | — | Firefox preferences | — | `ciphers` |
| DNS mapping and HTTPS records | `dns.map`, `dns.httpsRecords` | records in the lab zone, DoH policies | records in the lab zone, TRR preferences | records in the lab zone, DNS configuration profile | lab zone through the ext's DoH setting | TRR preferences | lab zone through the privacy context | lab zone through devicelab's DoH client |
| DNS over HTTPS | `dns.dnsOverHttps` | `DnsOverHttpsMode`, `DnsOverHttpsTemplates` | `network.trr.mode`, `network.trr.uri` | DNS configuration profile | ext DoH setting | TRR preferences | privacy context | devicelab DoH client |
| Proxy and PAC | `proxy.*` | `--proxy-server`, `--proxy-pac-url`, `--proxy-bypass-list` | `network.proxy.*` | `networksetup` on the session host | ext proxy configuration | Firefox preferences | `connectionProxyDictionary` | undici `ProxyAgent` + devicelab PAC evaluator |
| Proxy authentication | `proxy.auth` | `AuthSchemes`, `AuthServerAllowlist` policies | `network.negotiate-auth.trusted-uris`, `network.automatic-ntlm-auth.trusted-uris` | keychain credentials of the session user | `//net` auth handlers with ext credentials | Firefox preferences | `URLCredential` in the challenge delegate | devicelab auth handlers |
| Extra trust anchors | `trust.extraRoots` | Chromium CA policies | the profile's certificate database | the session user's login keychain | ext trust anchors | the host profile's certificate database | `SecTrustSetAnchorCertificates` | `ca` |
| Distrust | `trust.distrust` | Chromium distrust policy | empty trust flags in the certificate database | `Deny` trust settings | ext distrust | certificate database | anchor set and policy | rejected in devicelab's verifier policy |
| Client certificates | `trust.clientCertificates` | identity in the session user's store + `AutoSelectCertificateForUrls` | certificate database + `security.default_personal_cert` | keychain identity + identity preference | ext client identities | certificate database + preference | `URLCredential(identity:)` | `key`, `cert`, `pfx` |
| Treat insecure origin as secure | `trust.treatAsSecure` | `OverrideSecurityRestrictionsOnInsecureOrigin` policy | `dom.securecontext.allowlist` | the lab's TLS front end for that origin | devicelab's secure-context layer | devicelab's secure-context layer | devicelab's secure-context layer | devicelab's secure-context layer |
| CT enforcement exemptions | `trust.certificateTransparency` | `CertificateTransparencyEnforcementDisabledForUrls` policy | `security.pki.certificate_transparency.mode` | the macOS release | ext CT policy | Firefox preference | the macOS release | devicelab's verifier policy |
| HTTPS upgrades | `security.httpsUpgrades` | `HttpsUpgradesEnabled` policy | `dom.security.https_first` | the Safari release | fetch layer (Chromium rules) | Necko (Firefox rules) | fetch layer (WebKit rules) | fetch layer (profile family rules) |
| HTTPS-First / HTTPS-Only | `security.httpsFirst` | `HttpsOnlyMode` policy | `dom.security.https_only_mode` | — | fetch layer | Necko | fetch layer | fetch layer |
| Shaping | `shaping.*` | packet-level shaping of the session (Part 12) | same | same | same | same | same | same |
| Key log, NetLog, capture | `diagnostics.*` | `--ssl-key-log-file`, `--log-net-log` | `SSLKEYLOGFILE`, `MOZ_LOG` | `log stream` on the session host | Cronet NetLog, ext key log | `MOZ_LOG`, `SSLKEYLOGFILE` | Apple unified logging | `--tls-keylog`, `NODE_DEBUG` |

Chromium policies apply per session on every OS, because each session runs under its own OS user account with its own user-level policy store: the registry policy keys of that user on Windows, the managed preferences of that user on macOS, and a policy directory mounted into the session's mount namespace on Linux. Firefox preferences live in the session's own profile directory. Safari knobs that are host-level (DNS configuration profiles, proxy settings) apply to a host dedicated to the session for its lifetime. The applied report records the mechanism used for every knob.

**Usage.**
```ts
// change knobs mid-test; both engines apply them as the browser would on a settings change
await env.update({ network: { tls: { minVersion: '1.3' }, protocols: { http3: false } } });
env.report().network.knobs['tls.minVersion'];
// { value: '1.3', mechanism: 'policy:SSLVersionMin (session user)', status: 'exact', verifiedBy: 'netlab', evidence: 'handshake #42' }
```
- CLI: `devicelab profile lint <profile>` runs the network rules (for example rejecting `tls.cipherSuites.firefox` on a Chromium profile, or `encryptedClientHello` on a browser version without ECH); `devicelab net knobs <profile>` prints every knob with the mechanism it will use on this host; `devicelab net verify <profile>` launches the session and confirms every knob on the wire.
- Matrix files can vary network knobs as an axis: `"axes": { "network.tls.postQuantumKeyAgreement": ["enabled", "disabled"] }`.

---

## Part 11. The network lab (`@devicelab/netlab`)
A set of local, controlled servers for testing how a profile's browser behaves against specific server configurations, in the way browsers test themselves (Chromium's test server, badssl.com), with every connection recorded on the wire.

### 11.1 Architecture
```text
 test / CLI ──► netlab controller (TypeScript, @devicelab/netlab)
                 ├ scenario runner: loads scenario files, starts servers, collects outcomes, compares with expectations
                 ├ CA service: per-run root (name-constrained to lab domains), intermediates, leaf issuance on demand
                 ├ CT logs: two RFC 6962 / static-CT-API logs issuing SCTs, with their log list exported per browser
                 ├ revocation: OCSP responder, CRL server, CRLSet and CRLite filter builders for lab revocations
                 ├ DNS: authoritative test zone, recursive forwarder, DoH (RFC 8484), DoT (RFC 7858), DoQ (RFC 9250)
                 ├ proxies: HTTP, HTTPS, SOCKS5, MASQUE CONNECT-UDP, PAC and WPAD, Kerberos KDC for Negotiate
                 └ record store: handshakes, frames, pcapng, key logs, outcomes (SQLite + files under out/netlab/)
                        │  control over a local socket
        ┌───────────────┴──────────────────────────────────────┐
        ▼                                                      ▼
 crates/netlab-tls (Rust)                             crates/netlab-quic (Rust)
  TLS front ends on BoringSSL (boring), OpenSSL         HTTP/3 servers on quiche, ngtcp2 + nghttp3, neqo-server
  (openssl crate, legacy provider) and rustls           QUIC v1 and v2, Retry, migration, datagrams
  HTTP/1.1 (hyper), HTTP/2 (nghttp2 bindings)           WebTransport over HTTP/3
  WebSocket, WebTransport over HTTP/2                    ClientHello capture from Initial CRYPTO frames
  ClientHello capture + JA4-style summary
        │                                                      │
        └───────────────► socket shaper (per-scenario link shapes on lab sockets) ◄──┘
```
- The lab binds to loopback (and to a per-session network namespace address on Linux), serves the declared test host names under the lab zone (`*.app.test` and any names a scenario declares), and starts in under 300 ms.
- Every server is created per scenario with its own certificate, protocol set and faults; a scenario's servers start in under 50 ms.

### 11.2 Test CA, certificates and CT logs
- **CA:** a root generated per run (ECDSA P-256 or RSA-2048 per scenario), intermediates per scenario, leaves issued on demand in under 5 ms, with any validity window, key type, signature algorithm, extensions, AIA URLs, CRL distribution points and OCSP URLs.
- **CT logs:** two lab logs issue SCTs embedded in certificates, in the TLS extension and in stapled OCSP. In the devicelab Chromium build and in lite `cronet`, the lab root is registered as a publicly trusted root in the Chrome Root Store data and the lab logs are in the CT log list, so Chromium's CT policy runs end to end; in Firefox and lite `gecko-components`, the lab root and logs are installed the same way into the build's root and log data. Recorded real-world certificates and SCTs from the harvest serve as the CT policy's reference cases.
- **Certificate scenarios:** valid, expired, not yet valid, wrong host, self-signed, untrusted root, missing intermediate (with and without AIA), revoked (OCSP, CRL, CRLSet, CRLite), weak key, SHA-1 signature, name-constraint violations, long chains, unusual and critical unknown extensions, too few SCTs, SCTs from one operator only, validity longer than the current maximum, a distrusted CA after its cut-off, IP-address SANs, wildcard edge cases, and IDN host names.

### 11.3 TLS server configurations
TLS 1.0 to 1.3 (and SSL 3.0 on OpenSSL with the legacy provider), chosen cipher suites and groups (including hybrid post-quantum groups), server or client preference order, HelloRetryRequest, ALPN lists and refusal, ALPS, required and optional client certificates with `certificate_authorities` lists, session resumption with tickets and session IDs, 0-RTT accept and reject, `KeyUpdate`, ECH with matching DNS records and retry configs, certificate compression, OCSP stapling variants, record-size limits, large and fragmented handshakes, and fault injection (downgrade sentinel, GREASE intolerance, split-ClientHello intolerance, wrong `Finished`, unexpected alerts).

### 11.4 HTTP behaviours
HTTP/1.1, HTTP/2 and HTTP/3 with Alt-Svc and HTTPS records, WebSockets over HTTP/1.1, HTTP/2 and HTTP/3, WebTransport, proxies, Early Hints, and faults: reset streams, `GOAWAY`, truncated bodies, slow headers, malformed responses, wrong `Content-Length`, invalid chunked encoding, huge headers, compression bombs, redirect loops, and `421` for refused coalescing.

### 11.5 DNS and shaping in the lab
- **DNS:** a test zone with A, AAAA, CNAME, HTTPS and SVCB records, served over UDP, TCP, DoH, DoT and DoQ (Part 6).
- **Shaping at the server's sockets:** per-scenario latency, bandwidth, jitter, loss and reordering for TCP and UDP on the lab's own sockets, so a scenario can give one host a slow link while the session's link stays as its profile sets; HTTP/3 is shaped as faithfully as HTTP/2 because shaping acts on packets.

### 11.6 Handshake capture and the JA4-style summary
Every lab TLS and QUIC server captures the raw ClientHello before processing it: BoringSSL's `select_certificate_cb`, OpenSSL's `SSL_CTX_set_client_hello_cb`, rustls's `Acceptor`, and for QUIC the CRYPTO frames of the client's Initial packets, which the lab decrypts with the Initial secrets derived from the client's Destination Connection ID (RFC 9001 §5.2). `crates/netlab-tls` parses each capture into:
- ordered fields: legacy version, supported versions, cipher suites, extensions, groups, key-share groups and sizes, signature algorithms, ALPN list, SNI, PSK modes, compression algorithms, ECH presence, QUIC transport parameters, GREASE positions;
- a JA4-style summary string: transport (`t` for TCP, `q` for QUIC), highest TLS version, SNI present or absent, cipher-suite count, extension count, first ALPN, and truncated SHA-256 hashes of the sorted suite list and of the sorted extension and signature-algorithm lists.

The summary is the lab's diagnostic and parity tool:
- **Knob verification:** a knob such as `postQuantumKeyAgreement` or `encryptedClientHello` becomes `exact` in the report once its effect appears in the captured ClientHello.
- **Transport parity:** lite `cronet` at milestone N and Chrome N give the same field lists and the same summary (GREASE values normalised; extension order compared as a set, since Chromium permutes it per connection); lite `gecko-components` and Firefox likewise. A difference is filed as an integration bug with both captures attached.
- **Identity in reports:** the `node` transport's captures show Node's own OpenSSL ClientHello, and the report labels them `node/openssl`.
- **Release diffs:** the harvest stores each browser version's captures, so `devicelab profile diff` shows ClientHello changes between releases.

### 11.7 Verification on the wire
The lab records what each connection negotiated: protocol version, cipher suite, key-exchange group, signature algorithm, ALPN, whether ECH was accepted, whether a client certificate was sent, whether the session was resumed, whether early data was accepted, QUIC version and transport parameters, HTTP/2 SETTINGS and priority signals, and request headers in order. A knob is reported as applied once the lab has seen it take effect.

### 11.8 Expected outcomes as data
Every scenario stores the result for each browser family and version, captured in full mode on unmodified browsers, and doubles as the network parity suite for lite transports.
```json
{
  "scenario": "certificates/missing-intermediate",
  "outcomes": {
    "chrome@140":  { "result": "ok", "via": "aia-fetch", "protocol": "h2" },
    "firefox@141": { "result": "error", "error": "SEC_ERROR_UNKNOWN_ISSUER" },
    "safari@18.6": { "result": "ok", "via": "aia-fetch", "protocol": "h2" }
  },
  "recorded": { "host": "pool-linux-07", "date": "2027-03-02", "captures": ["captures/7f3c.pcapng"] }
}
```

### 11.9 Scenario files and packs
```yaml
# reference/netlab/legacy-tls/tls10-only.yaml
id: legacy-tls/tls10-only
servers:
  - host: legacy.app.test
    tls: { library: openssl, versions: ["1.0"], cipherSuites: ["ECDHE-RSA-AES128-SHA"], securityLevel: 0 }
    http: { versions: ["1.1"] }
steps:
  - navigate: https://legacy.app.test/
expect: { from: outcomes }          # compare with the recorded per-browser outcomes
```
Ready-made packs for common compatibility questions: `legacy-tls`, `pq-handshake-size`, `missing-intermediates`, `hsts-and-upgrades`, `mixed-content`, `http3-rollout`, `mtls`, `corporate-proxy`, `certificates`, `cipher-suites`, `signatures`, `alpn`, `http1`, `http2`, `http3`, `discovery`, `happy-eyeballs`, `realtime`, `connections`, `dns`, `ech`, `ct`, `revocation`, `parity` (the transport parity pack).

**Usage.**
```ts
const env = await launch('win11-chrome-stable-1080p', { engine: 'full', netlab: true });
const report = await env.netlab.pack('http3-rollout').run(env);
report.summary;            // { scenarios: 38, matched: 38, differed: 0 }
report.table();            // scenario × outcome × expected
await env.netlab.scenario('reference/netlab/legacy-tls/tls10-only.yaml').run(env);
```
- CLI: `devicelab netlab serve <scenario|pack>` runs scenarios standalone for manual testing in any browser (it prints the lab CA path and the host names to use); `devicelab netlab pack run <pack> --profile <id> --engine lite,full` runs a pack in both engines; `devicelab netlab record <pack> --browser chrome@140` records expected outcomes from an unmodified browser; `devicelab netlab scan --all` self-scans every running lab server; `devicelab netlab capture export <session>` writes pcapng files with embedded key logs.

### 11.10 Lab acceptance
- Every scenario's servers match their declared configuration in the lab self-scan (versions, suites, groups, ALPN, certificates) on 100% of scenarios.
- Recorded outcomes are reproducible: re-recording a pack on the same browser version gives the same outcomes on 100% of scenarios.
- A pack of 500 scenarios runs in under 10 minutes per browser on one host.

---

## Part 12. Shaping
**Expected behaviour.** The session's network behaves like the profile's link: bandwidth, latency, jitter, loss, reordering and queueing apply to every packet the browser or transport sends and receives, TCP and QUIC alike, so congestion control, HTTP/3 loss recovery, Happy Eyeballs timing and resource timing all respond as on the real link. `navigator.connection` then reports what the browser measures.

**Technique: packet-level shaping of the session's own traffic.**
```text
 Linux                                         Windows                                   macOS
 ┌───────────────────────────────┐            ┌─────────────────────────────────┐       ┌──────────────────────────────┐
 │ per-session network namespace │            │ WinDivert driver                │       │ pf anchor per session         │
 │ (rootless: user namespace +   │            │  FLOW layer: learns the 5-tuples│       │  rules match the session's    │
 │  pasta for egress)            │            │  of the session's process tree  │       │  OS user (`user` keyword)     │
 │ veth pair ─ tc qdiscs:        │            │  NETWORK layer: diverts those   │       │  → dummynet pipes (`dnctl`)   │
 │  netem (delay, jitter, loss,  │            │  packets to devicelab's shaper   │       │    bandwidth, delay, loss,    │
 │  reorder) + tbf/HTB (rate)    │            │  (token bucket, delay line,     │       │    queue size per direction   │
 │  + fq_codel (queue)           │            │   loss, reorder) and reinjects  │       │                              │
 └───────────────────────────────┘            └─────────────────────────────────┘       └──────────────────────────────┘
 lite mode: the same shaper wraps the transport's sockets (cronet, gecko-components, node) or the helper host's traffic (apple)
```
- **Presets** (download / upload / round-trip time / loss):

| Preset | Down | Up | RTT | Loss | Notes |
|---|---|---|---|---|---|
| `fiber` | 500 Mbit/s | 250 Mbit/s | 5 ms | 0% | |
| `cable` | 50 Mbit/s | 10 Mbit/s | 20 ms | 0% | |
| `dsl` | 12 Mbit/s | 1 Mbit/s | 40 ms | 0% | |
| `4g` | 12 Mbit/s | 6 Mbit/s | 70 ms | 0.1% | jitter 10 ms |
| `slow-4g` | 1.6 Mbit/s | 0.75 Mbit/s | 150 ms | 0.5% | jitter 20 ms |
| `3g` | 1.6 Mbit/s | 0.75 Mbit/s | 300 ms | 1% | jitter 30 ms |
| `slow-3g` | 400 kbit/s | 400 kbit/s | 400 ms | 1% | |
| `satellite-geo` | 25 Mbit/s | 3 Mbit/s | 600 ms | 0.5% | |
| `satellite-leo` | 100 Mbit/s | 10 Mbit/s | 40 ms | 0.5% | jitter 15 ms, periodic handover gaps |
| `offline` | 0 | 0 | — | 100% | `navigator.onLine` false, `offline` event |
- **Custom links:** `shaping.custom` with `downKbps`, `upKbps`, `rttMs`, `jitterMs` (with `jitterDistribution`: normal or Pareto), `loss` (a rate, or `{ model: 'gilbert-elliott', p, r }` for bursts), `reorder`, `duplicate` and `queue` (packets or bytes, with fq_codel or tail drop), per direction; and `shaping.schedule` for time-varying links (`[{ at: '0s', preset: '4g' }, { at: '30s', preset: 'offline' }]`).
- **`navigator.connection`:** Chromium's network-quality estimator measures the shaped link and reports `effectiveType`, `rtt` and `downlink` with Chromium's own rounding (25 ms and 25 kbit/s steps) and noise; lite mode computes the same values from the same estimator rules over its own measurements.
- **Lab socket shaping** (Part 11.5) adds per-host links for scenarios on top of the session's link.

**Performance.** Shaping adds under 50 µs per packet at p50 on Linux and under 150 µs on Windows and macOS; the Linux namespace is created in under 100 ms.

**Usage.**
```json
"network": { "shaping": { "preset": "4g" } }
```
```ts
await env.update({ network: { shaping: { custom: { rttMs: 120, downKbps: 2000, upKbps: 1000, loss: { model: 'gilbert-elliott', p: 0.02, r: 0.3 } } } } });
await env.update({ network: { shaping: { schedule: [{ at: '0s', preset: 'cable' }, { at: '20s', preset: 'offline' }, { at: '25s', preset: 'cable' }] } } });
await page.evaluate(() => [navigator.connection.effectiveType, navigator.connection.rtt]);   // ['4g', 100]
env.report().network.shaping;   // { level: 'packet', mechanism: 'netns+netem', measured: { rtt: 70.4, down: 11.9 } }
```
- CLI: `devicelab net shape test --preset 4g` measures the shaped link on this host (RTT, throughput, loss) and prints the error against the preset; `devicelab doctor --net` checks the host's shaping support.
- **Acceptance:** measured RTT within ±1 ms or ±2% of the target (whichever is larger), throughput within ±3%, loss within ±0.5 percentage points over 10,000 packets, in both engines on Linux, Windows and macOS; HTTP/3 and HTTP/2 page loads under the same preset differ from the real-link reference captures by under 5% in total load time on the reference page suite.

---

## Part 13. Instrumentation, observability and automation unawareness on the network
**Event model.** `@devicelab/instrumentation` turns CDP `Network.*` and `Fetch.*` events (Chromium), WebDriver BiDi `network.*` events (Firefox and Chromium) and safaridriver's network data (Safari) into one event model; lite mode emits the same model from the fetch-semantics layer and the transport's `netLog()`:
```ts
type NetEvent =
  | { kind: 'request'; id; url; method; headers: [string, string][]; initiator; partition; priority; time }
  | { kind: 'connection'; id; host; protocol: 'http/1.1' | 'h2' | 'h3'; reused: boolean; tls?: TlsDetails; time }
  | { kind: 'response'; id; status; headers; protocol; fromCache: boolean; timing: ResourceTiming; time }
  | { kind: 'failure'; id; familyError: string; transportCode?: string; phase: 'dns' | 'connect' | 'tls' | 'http' | 'policy'; time }
  | { kind: 'websocket' | 'webtransport'; id; frames: number; time };
```
**Interception.** `env.network.route(pattern, handler)` intercepts requests in both engines: CDP `Fetch.requestPaused` with `Fetch.continueRequest`, `Fetch.fulfillRequest` and `Fetch.failRequest` in Chromium; BiDi `network.addIntercept` with `network.continueRequest`, `network.provideResponse` and `network.failRequest` in Firefox; the fetch-semantics layer in lite mode. Continued requests travel on the browser's own stack, so their protocol, TLS and connection reuse stay the browser's.

**HAR and traces.** `env.network.har()` exports HAR 1.2 with `_devicelab` fields for TLS details, transport identity, partition and ClientHello summary; traces carry the same events in both engines.

**Automation unawareness on the network.** No request, connection or timing on the wire carries anything that marks the session as automated; the launching-side report's `automation` section, never reachable from the session itself, lists every indicator that would otherwise have been present (`navigator.webdriver`, `--enable-automation`, the automation infobar, Safari's automation mode) alongside the network section, and states whether request signing — off by default — is on.

**Agent signing (ADR 21).** With `automation.agentSignature.enabled`, every request from the session carries HTTP Message Signatures (RFC 9421) as defined by the Web Bot Auth draft: a `Signature-Agent` header naming the key directory, a `Signature-Input` covering `@authority` and `signature-agent` with `created`, `expires`, `keyid` and `tag="web-bot-auth"`, and an Ed25519 `Signature`. Full mode adds the headers through request interception (`Fetch.continueRequest` with headers in Chromium, `network.continueRequest` in BiDi); lite mode adds them in the fetch-semantics layer after header construction. The lab verifies every signature against the key directory and records the result per request.
```json
"automation": { "agentSignature": { "enabled": true, "keyRef": "keys/agent-ed25519.jwk", "signatureAgent": "https://agent.example.test/.well-known/http-message-signatures-directory" } }
```
```ts
await page.goto('https://app.test/');
env.netlab.requests({ host: 'app.test' })[0].signature;   // { valid: true, keyid: 'poqkLGiym...', tag: 'web-bot-auth' }
```

**Usage.** `env.network.events()` (async iterator), `env.network.route()`, `env.network.har()`, `env.network.lastResponse()`, `env.network.lastFailure()`, `env.network.state()`; CLI `devicelab net watch <session-id>` streams events from a running session.

---

## Part 14. Dependencies, platform compatibility and performance budgets
**Build and runtime dependencies.**
| Dependency | Used by | Build | Runtime |
|---|---|---|---|
| Chromium checkout, depot_tools, gn, ninja, clang | `cronet` per milestone | CI builders (32 cores, 100 GB disk per checkout) | prebuilt `libcronet.<milestone>` |
| Firefox source, `mach`, Rust toolchain | `gecko-components` `xpcshell` host per Firefox release | CI builders | prebuilt host bundle per release |
| Swift toolchain, macOS SDK | `apple` helper | macOS CI | signed helper binary |
| Rust (stable), napi-rs | `crates/lite-net-*`, `crates/netlab-tls`, `crates/netlab-quic` | every platform target | prebuilt `.node` binaries |
| BoringSSL, OpenSSL 3.5, rustls with `aws-lc-rs`, quiche, ngtcp2, nghttp3, nghttp2, neqo | lab servers | vendored and pinned | linked into the lab crates |
| Node.js 24 LTS | `node` transport, fetch-semantics layer | — | host Node |
| WinDivert (signed driver) | Windows shaping | — | installed by `devicelab doctor --install-shaper` |
| `iproute2`, `pasta` | Linux shaping | — | host packages |
| SoftHSM2, MIT Kerberos KDC | lab PKCS#11 tokens and Negotiate auth | vendored builds | started by the lab |

**Platform matrix.**
| Capability | Windows | macOS | Linux | Android | iOS |
|---|---|---|---|---|---|
| Full-mode knobs (policies, preferences) | per session user | per session user and dedicated host | per mount namespace | per device | per device (configuration profiles) |
| Lite `cronet` | yes | yes | yes | — | — |
| Lite `gecko-components` | yes | yes | yes | — | — |
| Lite `apple` | via remote helper | local helper | via remote helper | — | — |
| Lite `node` | yes | yes | yes | — | — |
| Network lab | yes | yes | yes (namespaces, GSO/GRO) | reached over `adb reverse` | reached through the device farm's network |
| Packet shaping | WinDivert | pf + dummynet | network namespaces + tc | host-side shaping of the device's link | host-side shaping of the device's link |

**Performance budgets.**
| Item | Budget |
|---|---|
| Lab start | < 300 ms |
| Scenario servers ready | < 50 ms |
| Leaf certificate issuance | < 5 ms (ECDSA P-256) |
| Fetch-semantics overhead per request | < 0.5 ms p50, < 2 ms p99 |
| `cronet` binding overhead per request | < 0.2 ms p50 |
| `gecko-components` IPC per request | < 0.3 ms p50 |
| `apple` local IPC per request | < 0.5 ms p50 |
| Handshake capture and parse | < 0.1 ms per ClientHello |
| Shaping per packet | < 50 µs (Linux), < 150 µs (Windows, macOS) |
| Lab HTTP/3 throughput on loopback | ≥ 1 Gbit/s (Linux, GSO) |

---

## Part 15. Phases and exit criteria

### Phases
- **M2:** the `network` schema and its rules; Chromium full-mode mappings; network lab v1 (CA, certificate scenarios, TLS versions and suites on BoringSSL, OpenSSL and rustls, HTTP/1.1 and HTTP/2, DNS zone and DoH, handshake capture); the event model and interception in `@devicelab/instrumentation`.
- **M3:** network lab v2 (HTTP/3 on quiche, ngtcp2 and neqo, Alt-Svc, HTTPS records, ECH, CT logs, revocation services, faults, socket shaping, proxies and Kerberos, scenario packs); Firefox and Safari full-mode mappings; packet-level shaping on all three host OSes; expected outcomes recorded for every M1 profile; agent signing.
- **L1:** the `node` transport for page loading; secure-context and cross-origin-isolation gating; basic cookies.
- **L4:** the `cronet` transport for Chromium profiles, matched per milestone; complete fetch semantics; the network parity suite.
- **L6:** the `gecko-components` transport for Firefox profiles and the `apple` transport for Safari profiles.

### Exit criteria
- Every network lab scenario passes in full mode for every M1 profile, and the recorded outcomes match the real browser's on 100% of scenarios.
- With `cronet`, lite mode matches full mode on every scenario for M1 Chromium profiles: the same success or failure, the same error name, the same `nextHopProtocol`, the same negotiated parameters as recorded by the lab, and the same ClientHello field lists (extension order compared as a set) and summary. The same holds for Firefox profiles with `gecko-components` and Safari profiles with `apple` after L6.
- Every network knob in every profile is confirmed on the wire by the lab or rejected by the rules engine.
- Secure-context gating in lite mode matches full mode on the platform-surface probe for `http:`, `https:`, loopback and treated-as-secure origins.
- Fetch-semantics web-platform-tests agree between lite and full mode on 99% of tests in each listed directory.
- Shaping accuracy meets Part 12's numbers in both engines on every host OS.
- Every performance budget in Part 14 is met on the CI reference hosts.
