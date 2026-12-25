# ADR 0009: The `NetTransport` interface and the fetch-semantics layer

- Status: proposed (drafted 2026-12-25, needs owner review). No transport and no fetch layer exist yet. `@devicelab/lite-net` is not created. `packages/netlab` was being written by another agent while this ADR was drafted; it was read as it stood, not edited
- Records: which behaviours live in the transport and which in devicelab's fetch layer, per family, and which Chromium transport replaces the Cronet native API (plans/02-architecture.md "ADRs", row 9; research/decisions.md D-008).
- Scope: browser-environment emulation for testing. Nothing in this ADR concerns hiding automation or detection.

## Context

- **Plans.**
  - plans/02-architecture.md "Core interfaces → `NetTransport`": `id`, `stack { name, version, tls, quic? }`, `configure(network) → AppliedKnob[]`, `resolve`, `request(req, signal) → Promise<TransportResponse>`, `openWebSocket`, `openWebTransport`, `connections()`, `close()`. `TransportResponse` keeps header order and case as received, plus `protocol`, `timing`, `tls` and `remote`. `NetError { family, name, code?, detail? }`.
  - plans/02 "Packages": `@devicelab/lite-net` holds fetch semantics, cookies, the HTTP cache, storage and the transports `cronet`, `gecko-components`, `apple` and `node`. `crates/lite-net` holds the dispatcher and the IPC protocols. `crates/lite-net-cronet` holds the Cronet bindings plus `cronet_devicelab_ext`.
  - plans/11-networking-tls-and-security.md §2.1 defines two layers. The fetch layer runs 14 ordered steps: request construction, CSP, mixed content, HSTS, HTTPS upgrades, PNA/LNA, service workers, HTTP cache, cookies, dispatch, redirects, CORS/CORP/COEP, decoding, timing.
  - plans/11 §2.2 has a different interface from plans/02. It uses a streaming `request(req, events) → TransportHandle` with `TransportEvents` (`dnsResolved` … `earlyHints`, `trailers`, `error`), plus `preconnect`, `closeConnections`, `clearTransportState` and `netLog()`. It also has a **responsibility table**, which assigns each concern to exactly one layer per transport.
  - plans/11 §2.4: `cronet` is the Cronet native C API (`components/cronet/native`, `cronet_c.h`) plus `cronet_devicelab_ext`. The extension adds `NetworkAnonymizationKey` per request, CT policy, CRLSet, trust anchors, client identities, ALPS, HSTS and Alt-Svc state, all built per milestone. Behaviours outside `//net` (CT config, CRLSet delivery, PNA/LNA, HTTPS-Upgrades, mixed content, enterprise policy) are supplied by the fetch layer or the extension.
  - plans/11 §2.5: `node` uses undici's dispatcher API, never undici's `fetch()`, which "has no origin, no CORS … no cookie jar".
  - plans/11 §2.6–§2.7: `gecko-components` runs Necko, neqo and NSS in an `xpcshell` host per Firefox release. `apple` runs URLSession and Network.framework in a Swift helper.
  - plans/11 Part 8: per-version rule data for each fetch area. The report's `network.semantics` uses mechanism `implementation` with the rule data's version, or `real-component` where a stack owns the area. plans/05-lite-engine.md "Fetch semantics and the transport boundary" asks for WPT `fetch/`, `cors/` and the other directories to agree with full mode on ≥ 99 % of tests, and for every lab scenario to give the same outcome and error name as full mode.
- **Research.**
  - research/decisions.md **D-008** and research/network.md finding 2: `components/cronet/native/` exists at 145.0.7632.159 but **not at 159.0.8154.112**. There, `cronet_package` depends only on `//components/cronet/android` (`components/cronet/BUILD.gn` 94–97), and the README calls Cronet "the networking stack of Chromium put into a library for use on Android". Exit check R8.4 cannot pass as written. The milestone at which `native/` was removed is not recorded.
  - research/network.md §2.2: what lives in `//net` and what Cronet does not get. CT enforcement, CRLSet delivery, HTTPS-Upgrades and Local/Private Network Access must be supplied. Certificate verification is in `//net`, but it needs the Chrome Root Store and trust settings passed in. How the 145 C API passed trust anchors and client certificates is unverified.
  - research/components/cronet.json: Maven artefacts are Android-only (`org.chromium.net` 500.1.0), and desktop needs a GN build.
  - research/decisions.md **D-007** and research/network.md finding 1: at Chrome 159, `SSLVersionMin` (66–97), `SSLVersionMax` (58–74) and `PostQuantumKeyAgreementEnabled` (116–146) are out of support, and `//net` refuses versions below TLS 1.2 (`net/socket/ssl_client_socket_impl.cc` 747–757). The profile fields `network.tls.minVersion`, `maxVersion` and `postQuantumKeyAgreement` have no Chromium mechanism at 159. Firefox 162 has `security.tls.version.min/max` and `security.tls.enable_kyber` (research/network/net-knobs.json).
  - research/network/stack-internals.json and tls-libraries.json: per-stack defaults the transports must reproduce, not configure. Examples: Chrome 159 sends X25519MLKEM768 + X25519 key shares, and registers only brotli for certificate compression, while Firefox registers zlib, brotli and zstd. Socket limits are 6/256/128 in `//net` and 6/32/900 in Necko. Error tables: net-errors.json, nss-errors.json, apple-errors.json (the last has an open off-by-one conflict, D-016).
- **Code.** `packages/netlab` (in progress, read 2026-12-25): a per-run test CA limited to `lab.test` names (`pki.ts`); HTTPS HTTP/1.1 and HTTP/2 lab servers on loopback (`server.ts`); data-driven scenarios (`scenario.ts`) whose `expect` entries name a Node client (`https` | `http2`) and expect either `{ ok, status, alpn, tlsVersion }` or a **Node** `errorCode`. Three built-in scenarios: `tls12Only`, `alpnNegotiation` and `certNameMismatch`. There are no family error names, no HTTP/3 and no handshake capture yet.
- **Related ADRs.** ADR 10 defines the statuses, the mechanism `real-component` and the reason `no-mechanism` ("for example D-007"). ADR 15 provides a Chromium 159 checkout at `C:\src\chromium\src` with GN, Ninja and Chromium's clang (ADR 4 "This PC"). ADR 7 places the fetch layer in the engine-neutral JavaScript.

## Decision (proposed)

### 1. Two layers, one owner per concern
- **The fetch-semantics layer** is devicelab's TypeScript in `@devicelab/lite-net`. It runs plans/11 §2.1's 14 steps in that order, with every version-dependent rule read from data for the profile's browser version. It is engine-neutral (ADR 7) and runs in the realm. Only `TransportRequest`s leave it.
- **The transport** does DNS, connections, TLS, certificate verification, HTTP/1.1, HTTP/2, QUIC and HTTP/3, ALPN, Alt-Svc, proxies and pooling on the family's own code.
- **Ownership rule.** plans/11 §2.2's responsibility table is adopted as the source of truth. Each concern has exactly one owner per transport. When the family's stack owns a browser behaviour (`//net` HSTS and HTTP cache, Necko cookies and cache2), the fetch layer defers to it and the report says `real-component`. The fetch layer never re-checks what the stack decided, and never second-guesses it. Two owners would produce behaviour that neither browser has.
- **Version rules are data, never code branches.** A rule such as "auto-upgrade mixed images from version N" is a record in the rule data with its source. The fetch layer reads it by `(family, version)`.

### 2. The interface
plans/11's streaming shape is adopted over plans/02's `Promise<TransportResponse>`. Early hints, trailers, upload progress, per-phase timing and mid-body errors cannot be expressed by a single promise. plans/02's identity fields are kept.

```ts
export type TransportId = 'chromium-net' | 'node' | 'gecko-components' | 'apple' | (string & {});  // see §4 on 'cronet'

export interface TransportIdentity {
  stack: string; version: string;                       // 'chromium //net', '159.0.8154.112'
  tls: { library: 'boringssl' | 'nss' | 'openssl' | 'apple'; version: string };
  quic?: string;                                         // 'quiche ac027f3065b8', 'neqo 0.36.0', 'node:quic'
  tracks?: { family: 'chromium' | 'gecko' | 'webkit'; browserVersion: string };   // absent for 'node'
}

export interface NetTransport {
  readonly id: TransportId;
  readonly identity: TransportIdentity;
  readonly owns: ReadonlySet<TransportConcern>;          // the responsibility-table row, read by the fetch layer
  configure(profile: NetworkProfile): Promise<AppliedKnob[]>;
  resolve(host: string, opts: ResolveOptions): Promise<DnsAnswer>;
  request(req: TransportRequest, events: TransportEvents): TransportHandle;
  openWebSocket(req: TransportRequest, events: WsEvents): WsHandle;      // H1 Upgrade, RFC 8441, RFC 9220
  openWebTransport(req: TransportRequest, events: WtEvents): WtHandle;
  preconnect(origin: string, partition: PartitionKey, sockets: number): void;
  closeConnections(filter?: { partition?: PartitionKey; origin?: string }): Promise<void>;
  clearTransportState(kind: 'alt-svc' | 'tls-sessions' | 'dns' | 'hsts' | 'http-cache' | 'cookies' | 'all'): Promise<void>;
  connections(): ConnectionInfo[];
  netLog(): AsyncIterable<NetEvent>;
  close(): Promise<void>;
}

export type TransportConcern = 'hsts' | 'http-cache' | 'cookies' | 'cert-verification' | 'dns' | 'pooling' | 'alt-svc';

export interface TransportRequest {
  url: string; method: string;
  headers: [name: string, value: string][];             // final, ordered as the fetch layer produced them
  body?: ReadableStream<Uint8Array>;
  partition: PartitionKey;                               // family-shaped: NAK (Chromium), OriginAttributes (Gecko)
  context: {                                             // for transports that own cookies, cache or HSTS
    destination: RequestDestination; mode: RequestMode; credentials: RequestCredentials;
    initiator?: string; topFrameSite: string; isNavigation: boolean; isThirdParty: boolean;
  };
  priority: { urgency: number; incremental: boolean };
  privacyMode: boolean;                                  // no credentials on the socket (Chromium privacy mode)
  redirect: 'manual';                                    // redirects are always the fetch layer's (step 11)
}

export interface TransportEvents {
  dnsResolved(a: DnsAnswer): void; connectStart(c: ConnectionInfo): void; tlsHandshakeDone(t: TlsDetails): void;
  requestSent(): void; earlyHints(h: [string, string][]): void;
  responseHeaders(r: { status: number; statusText: string; headers: [string, string][]; protocol: 'http/1.1' | 'h2' | 'h3'; fromCache?: boolean }): void;
  data(chunk: Uint8Array): void; trailers(h: [string, string][]): void;
  complete(timing: ConnectionTiming): void;              // feeds PerformanceResourceTiming
  error(e: NetError): void;
}

export interface NetError { family: 'chromium' | 'gecko' | 'webkit' | 'node'; name: string; code?: number; detail?: string }
export interface AppliedKnob { knob: string; status: 'applied' | 'unsupported'; mechanism?: string; reason?: 'no-mechanism' | 'not-applied' }
```

- **Errors.** The transport reports the family's own error (`net::ERR_*` with its code, `SEC_ERROR_*`/`SSL_ERROR_*`/`NS_ERROR_*`, an `NSURLErrorDomain` code, or Node's `error.code`). The fetch layer turns it into the web-visible failure from per-family data: the `TypeError` message text, the navigation error page name, and the console message. The transport never builds web-visible messages.
- **Contract.** One contract suite (`devicelab validate --transport-contract`, plans/11) runs against every transport, including embedder-supplied ones.

### 3. What is behind each implementation

| Transport | Stack | Owns (beyond connections, TLS, DNS) | Configured through | Profiles | Report |
|---|---|---|---|---|---|
| `chromium-net` (§4) | `//net` from the profile's Chromium tag: BoringSSL, QUICHE, Chrome Certificate Verifier with the Chrome Root Store, `TransportSecurityState`, `HttpCache`, `HttpServerProperties` | HSTS (dynamic + preload), HTTP cache, Alt-Svc | devicelab's C API (§4) over `//net` config objects | Chrome, Edge, Brave | `real-component` for the owned rows, at the milestone in `identity.tracks` |
| `gecko-components` | Necko, neqo, NSS and PSM in the `xpcshell` host of the Firefox release | HSTS, cache2, cookie service, TRR | Firefox prefs written to `prefs.js` and `Services.prefs` | Firefox | `real-component` |
| `apple` | URLSession and Network.framework in `devicelab-net-apple` | none (URLCache and cookie storage disabled; HSTS checked against the layer) | `URLSessionConfiguration`, `sec_protocol_options_*` | Safari | `real-component` for TLS and HTTP; the layer owns the rest |
| `node` | undici dispatcher, `node:tls` (OpenSSL), `node:http2`, `node:quic` | none | `node:tls` and undici options | every profile; quick-start default | handshake and protocol entries `approximate` (`version-mismatch`) for browser profiles; the identity says "Node/OpenSSL" |

**Defaults are reproduced, not configured.** Key shares, certificate-compression algorithms, SETTINGS and socket limits (research/network/stack-internals.json) come from the real stack at its version. A transport that is not the family's own (`node` for a Chrome profile) does not pretend to have them. Its handshake entries stay `approximate`.

### 4. The Chromium transport: replacing the Cronet native API (D-008)
**Options.**

| | Option | For | Against |
|---|---|---|---|
| A | **Pin Cronet** to the last milestone that still has `components/cronet/native` (145 or later; the exact milestone is not recorded) | Known C API and build recipe (research/network.md §2.1) | Behind Chrome 159 by up to 14 milestones (145 is the last one confirmed to have the native API), and the gap grows with every release: older key shares, root store, HSTS preload list and Alt-Svc logic. The `//net` entries can never be `exact`. A dead end |
| B | **Carry `components/cronet/native` forward** as an devicelab patch on each Chromium tag | Same milestone; the plans/11 API shape is unchanged | A patch against code upstream deleted, which still depends on Cronet's shared core that keeps changing for Android. Rebase cost unknown and growing. Still needs `cronet_devicelab_ext` on top for NAK, CT, CRLSet, trust anchors and state |
| C | **devicelab's own `//net` embedding.** A small GN component, `devicelab_net`, built as a shared library from the profile's Chromium tag (in the ADR 15 checkout for 159). It sits on `net::URLRequestContextBuilder`, `URLRequest`, the `NetLog` observer API, `TransportSecurityState` and `HttpServerProperties`, behind a C API shaped like `NetTransport` | Same milestone as Chrome. The API is designed around what devicelab needs. Everything plans/11 already gave `cronet_devicelab_ext` (NAK per request, CT, CRLSet, trust anchors, client identities, ALPS, HSTS and Alt-Svc state) becomes part of the one library, instead of an extension to a second API. No dependency on deleted code | devicelab owns the network thread, the API and the per-milestone rebase. `//net` internals are not a stable API (the same is true of the extension under A or B). Chrome configures `//net` through `services/network` (`NetworkContext`, `services/cert_verifier/cert_verifier_creation.cc`), so devicelab must reproduce that configuration. A builder that is not configured the same way gives different behaviour. Unverified how much configuration that is |
| D | **Chromium's network service** (`services/network`) run standalone over Mojo | Brings Chrome's own network-service behaviour (LNA, CORS in the network service, cookie manager) | Mojo from outside Chromium is not a supported embedding. It overlaps the fetch layer (the network service does CORS and ORB itself), which breaks the one-owner rule. Large |
| E | **Route lite requests through a full-mode Chrome** (a CDP-driven browser acting as the transport) | Real Chrome at the exact version, no extra build | The browser applies its own fetch semantics on top of lite's, so there are two owners. Heavy per session. CDP interception changes request handling |
| F | **No Chromium transport:** `node` for Chromium profiles | Works today | Not Chrome's handshake, verifier, HSTS or pools. Reported `approximate` |

**Recommendation: C, with F as the interim until C passes its spike.** Reasons:
1. **Only B and C give Chrome's own milestone.** A is behind on day one and falls further behind.
2. **C is the smaller long-term surface.** The extension plans/11 already planned reaches into the same `//net` internals C uses. B would carry that extension **and** a resurrected layer that upstream removed. C carries one library whose API devicelab controls.
3. **The build path exists.** The ADR 15 Chromium 159 checkout on this PC has GN, Ninja and Chromium's toolchain, so `devicelab_net` is one more target in a tree devicelab already builds. The plans/11 build cost (about 100 GB checkout, 1–2 h per target per milestone) is the same for B and C.
4. **F costs nothing and is honest.** `node` is already the quick-start default, and ADR 10's `approximate` status records exactly what it lacks.

**Naming.** The transport is no longer Cronet, so its id becomes `chromium-net`. `cronet` stays accepted as a deprecated alias in `launch()` and in profiles, because the plans and examples use it (open question 1). `crates/lite-net-cronet` becomes `crates/lite-net-chromium`.

**Spike for C** (before acceptance), on this PC:
- (N1) `devicelab_net` builds as a shared library from the 159 checkout.
- (N2) Requests run against `packages/netlab` lab servers, using the lab CA as a session trust anchor.
- (N3) Copying Chrome's `NetworkContext` defaults is enough for the three built-in netlab scenarios to give the same outcome and `net::` error name as Chrome 159 in full mode.
- (N4) The library size and build time are recorded.
- (N5) Separately, bisect the last milestone that has `components/cronet/native`, to close the record for option A.

### 5. Profile knobs with no mechanism (D-007)
- On `chromium-net` for Chromium 159 profiles, `network.tls.minVersion`, `maxVersion` and `postQuantumKeyAgreement` return `AppliedKnob { status: 'unsupported', reason: 'no-mechanism' }`, and the report marks them `unsupported` (ADR 10).
- `devicelab_net` could set them through `//net`'s SSL config, but **it does not**. No Chrome 159 can be put into that state, so lite would diverge from full mode and from every real Chrome 159.
- If ADR 18 or 19 adds a switch for them to the devicelab Chromium build (ADR 15), `chromium-net` applies the same knob from the same release, with the same mechanism name.
- The profile-schema decision (drop, restrict to older versions, or move to the devicelab build) stays with ADRs 18 and 19, as D-007 says.
- `gecko-components` applies them through `security.tls.version.min/max` and `security.tls.enable_kyber`. `node` applies them through OpenSSL options, under its `approximate` status.

### 6. The network lab as the transport contract
`packages/netlab` scenarios are the transport contract suite's input. To serve that role, the scenario `outcome` needs per-family expectations: for example `{ chromium: 'net::ERR_SSL_VERSION_OR_CIPHER_MISMATCH', gecko: 'SSL_ERROR_…', node: 'ERR_SSL_…' }` beside today's Node `errorCode`. Full-mode runs fill and check those expectations (plans/11 §11.8 "Expected outcomes as data"). That change belongs to the netlab package's owner and is only proposed here.

## Alternatives considered
- **plans/02's promise-based `request()`.** Simpler, but it cannot carry early hints, trailers or timing per phase without side channels. Rejected in favour of plans/11's events.
- **The fetch layer owning everything, with transports as dumb sockets** (for example cookies and cache always in devicelab). One implementation of each rule, but Firefox's cookie service and `//net`'s cache would be replaced by re-implementations, which goes against the plans' "use the components real browsers use". Rejected: one owner per concern, preferring the real component.
- **undici's `fetch()` for `node`.** Rejected in plans/11 §2.5, and that rejection is kept.
- **Options A, B, D and E for Chromium.** See §4.

## Consequences
- The plans need wording changes after acceptance: plans/02 "Packages" and "Crates", plans/05 "Fetch semantics", plans/11 §2.3–§2.4 and PLAN.md's open decision (`cronet` → `chromium-net`, the C API, and the build recipe). Exit check R8.4 is restated as "`devicelab_net` builds from the newest stable tag on Windows, macOS and Linux". This ADR does not edit plans or research.
- devicelab maintains a C/C++ component inside the Chromium tree, rebased every milestone. CI needs a Chromium checkout per build host, as plans/11 already assumed for Cronet.
- Until N1–N3 pass, Chromium profiles in lite mode run on `node`, and their handshake, verifier and HSTS entries are `approximate`.
- The fetch layer must carry per-family rule data and error-message data for every supported version. That needs collectors for Chromium and Firefox fetch rules, which research does not have yet.
- `TransportRequest.context` exists only because `gecko-components` owns cookies and cache. If Firefox cookies move into the fetch layer later, the field can shrink.

## Open questions
1. **Name.** Rename `cronet` to `chromium-net` and keep `cronet` as an alias (recommended), or keep `cronet` as the id even though Cronet is no longer used?
2. **Chromium transport.** Accept option C with F as the interim (recommended), or B, to keep the planned C API?
3. **Who owns cookies for `chromium-net`?** The fetch layer, as plans/11 says for Cronet, or `//net`'s `CookieMonster`, now that devicelab controls the embedding? Chrome's cookie rules partly live in `services/network`, so the fetch layer stays the owner unless the spike shows otherwise (recommended).
4. **D-007 knobs.** Confirm that `chromium-net` reports them `unsupported` and never sets them, even though it could.
5. **Interim reporting.** Under `node` for a Chromium profile, should `network.transport` itself be `approximate` (recommended), or `unsupported`?
6. **Spike order.** Run the N1–N4 spike after the ADR 4 spike, or first? Both compete for the 159 checkout and the limited disk space (ADR 4 open question 8).
7. **netlab family expectations (§6).** Ask the netlab owner to add per-family error names to scenario outcomes?
