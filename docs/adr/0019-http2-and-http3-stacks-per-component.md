# ADR 0019: HTTP/2 and HTTP/3 stacks per component

- Status: proposed (drafted 2026-12-26, needs owner review); the current code follows it in full mode (each browser's own stacks, with HTTP/2 and HTTP/3 switched through switches and preferences) and in the network lab's v1 HTTP/1.1 and HTTP/2 servers (`node:https`, and `node:http2` on nghttp2). No HTTP/3 or QUIC server or client exists in devicelab, and lite mode speaks HTTP/1.1 only
- Records: the HTTP/2, QUIC and HTTP/3 implementation each transport and lab server uses, and how its version is tracked (plans/02-architecture.md "ADRs", row 19).
- Scope: browser-environment emulation for testing. Nothing in this ADR concerns hiding automation or detection.

## Context

- **Plans.**
  - plans/02-architecture.md "Core interfaces → `NetTransport`": `stack { …, quic? }` and `TransportResponse.protocol: 'http/1.1' | 'h2' | 'h3'`. "Rust crates": `crates/netlab-quic` ("QUIC and HTTP/3 servers on quiche, ngtcp2 with nghttp3, and neqo"). "Packages": `@devicelab/netlab`, `@devicelab/lite-net`.
  - plans/11-networking-tls-and-security.md:
    - §2.3: the HTTP/2 and HTTP/3 columns per transport: `//net` `SpdySession` and QUICHE for `cronet`; undici (`allowH2`) over `node:http2`, and `node:quic` plus an HTTP/3 and QPACK layer for `node`; Necko `Http2Session` and neqo-http3 for `gecko-components`; CFNetwork for `apple`.
    - §2.4–§2.7: component tables. QUICHE is built from the same Chromium tag. For `node`, `node:quic` (ngtcp2, "enabled with `--experimental-quic`") and `crates/lite-net-h3` (nghttp3). For Firefox, neqo is "the neqo revision vendored by the release".
    - §3.4–§3.5: the per-browser comparison.
    - Part 5 introduction: "Each transport runs its family's own implementation of each protocol (ADR 19), and the lab serves every protocol from independent server implementations".
    - §5.2: the HTTP/2 behaviour table, and lab `h2` servers "on nghttp2 (through `crates/netlab-tls` TLS front ends)".
    - §5.3: the QUIC behaviour table, and lab HTTP/3 servers on quiche (BoringSSL), ngtcp2 + nghttp3 (OpenSSL 3.5's QUIC TLS API or BoringSSL) and neqo-server (NSS).
    - §5.4: discovery and racing. §5.5: WebSocket and WebTransport per version.
    - §5.7: the protocol compatibility matrix. `node`'s HTTP/3 is `node:quic` + nghttp3; its Alt-Svc and HTTPS-record discovery are "devicelab cache" and "devicelab resolver".
    - §5.8: acceptance (frame-level parity, 1 Gbit/s lab HTTP/3 with GSO on Linux).
    - §11.1 and §11.4: the lab. Part 14: quiche, ngtcp2, nghttp3, nghttp2 and neqo "vendored and pinned". Part 15: M2 (HTTP/1.1 and HTTP/2 lab), M3 (HTTP/3 on quiche, ngtcp2 and neqo), L1 (`node`), L4 (`cronet`), L6 (`gecko-components`, `apple`).
  - plans/08-validation.md "TLS and HTTP validation": h2spec, h3spec and the QUIC interop runner for lab self-conformance; "Protocol outcome checks" (`nextHopProtocol`, Alt-Svc upgrade, HTTP/3 → HTTP/2 fallback when UDP is blocked).
  - plans/01-research.md R8 "Questions: HTTP and QUIC stack internals"; "Feeds ADRs 9, 18 and 19".
- **Research.**
  - research/network.md §3 and research/network/stack-internals.json:
    - `//net`: HTTP/2 SETTINGS (ENABLE_PUSH 0, INITIAL_WINDOW_SIZE 6 MiB, session window 15 MiB, 100 → 256 concurrent streams), QUIC RFCv1 by default (QUICHE supports v2), broken-Alt-Svc backoff from 300 s, the main/alternative job race.
    - Necko: HTTP/3 enabled with Cubic. neqo offers Version2, Version1 and Draft29, with a 30 s idle timeout.
    - CFNetwork: HTTP/3 through Alt-Svc and HTTPS records, or `assumesHTTP3Capable`.
  - research/components/quiche.json (`chrome-159` → QUICHE `ac027f30…`, from `DEPS` line 447) and neqo.json (`firefox-162` → 0.36.0), both `needs-build`. Edge's mapping is assumed from the Chrome pin and marked unverified there.
  - research/decisions.md D-008: Cronet's native API is gone at 159. ADR 9 proposes `chromium-net`, which carries `//net`'s HTTP/2 and QUIC with it.
- **Code.**
  - `packages/netlab/src/server.ts`: a scenario that offers `h2` gets `node:http2` `createSecureServer` (`allowHTTP1` only when `http/1.1` is offered too). Otherwise it gets `node:https`. `src/scenario.ts`: `AlpnId = 'h2' | 'http/1.1'`. `src/probe.ts` checks with Node's `https` and `http2` clients. Node 24.16.0 on this PC reports nghttp2 1.68.0 (`process.versions.nghttp2`).
  - HTTP/2 faults (`src/faults.ts`, `src/fault-scenarios.ts`): `h2-goaway` (NO_ERROR, PROTOCOL_ERROR, HTTP_1_1_REQUIRED) and `h2-rst-stream`. `packages/netlab/README.md` "Faults" records a limit: `node:http2` replaces a GOAWAY last-stream-id of 0 with the last processed stream, and frames cannot be written around nghttp2. There is no frame capture (no `h2Frames`).
  - `packages/netlab/README.md` "Blocked: HTTP/3 and QUIC": `node:quic` is missing from the Node 24.16.0 release, with or without `--experimental-quic` (`ERR_UNKNOWN_BUILTIN_MODULE`; `process.config.variables.node_use_quic` false; `process.versions.ngtcp2` and `nghttp3` empty). OpenSSL 3.5.6's command line has QUIC as a client only. The browser side is ready: `--origin-to-force-quic-on`, and the expected `ERR_QUIC_PROTOCOL_ERROR` (-356).
  - `packages/lite/src/page.ts` and `src/fetch.ts`: documents and `window.fetch` go through Node's global `fetch()` (undici 7.25.0 in Node 24.16.0). Subresources go through jsdom's resource loader with an undici dispatcher interceptor. A check on 2026-12-26 against a lab server offering `h2` and `http/1.1` negotiated `http/1.1`: Node's default dispatcher does not enable HTTP/2. Lite mode is therefore HTTP/1.1 only. The jsdom subresource path was not checked.
  - `packages/full/src/plan/chromium.ts`: `protocols.http2: false` → `--disable-http2`. `http3: 'off'` → `--disable-quic`, a session switch instead of the `QuicAllowed` policy. `http3: 'force'` → `--enable-quic`, and `forceQuicOn` → `--origin-to-force-quic-on` (`packages/full/test/network.test.ts`). `src/plan/firefox.ts` writes `network.http.http2.enabled` and `network.http.http3.enable` (names from `src/data/pinned.generated.ts`). Firefox `force` is `approximate` / `mechanism-limited`.
  - There is no `crates/` directory, no QUICHE, neqo, quiche or ngtcp2 build, and no `@devicelab/lite-net`.
- **Related ADRs.** ADR 9 (transports, `chromium-net`; defaults reproduced, not configured). ADR 10 (statuses and reasons). ADR 18 (the TLS library under each stack; QUIC drives TLS through it).

## Decision (proposed)

### 1. The rule: each transport runs its family's own protocol stacks
- HTTP/2, QUIC and HTTP/3 in a session come from the implementation the profile's browser ships, at the revision its version pins, exactly as ADR 18 §1 says for TLS.
- SETTINGS, flow-control windows, priority signals, QUIC versions, transport parameters, congestion control and the TCP/QUIC race are **reproduced, not configured** (ADR 9 §3).
- A non-family transport uses its own stacks openly. Its protocol entries are `approximate` with `version-mismatch`.

### 2. Stacks per component

| Component | HTTP/2 | QUIC / HTTP/3 | Revision comes from | State on `main` |
|---|---|---|---|---|
| Full mode, Chromium family | `//net` `SpdySession` | QUICHE in `//net` | Browser tag (`DEPS` for QUICHE) | In use (the browser); switches as above |
| Full mode, Firefox | Necko `Http2Session` | neqo (`neqo-http3`) | Firefox release (`Cargo.lock`) | In use (the browser); preferences as above |
| Full mode, Safari | CFNetwork | CFNetwork / Network.framework | OS version | Not used on this PC |
| Lite `chromium-net` | `//net` `SpdySession` | QUICHE | Same Chromium tag as the build | Not built |
| Lite `gecko-components` | Necko `Http2Session` | neqo | Firefox release | Not built |
| Lite `apple` | CFNetwork | CFNetwork | The helper's macOS version | Not built |
| Lite `node` | undici `allowH2` over `node:http2` (nghttp2) | **none** until a Node release ships `node:quic` | `process.versions` (`nghttp2`, `undici`) | HTTP/1.1 only through `fetch()` |
| Lab v1 (`packages/netlab`) | `node:http2` (nghttp2) behind Node's OpenSSL | none | `process.versions.nghttp2` | In use |
| Lab `crates/netlab-tls` | nghttp2 behind BoringSSL and rustls front ends, for scenarios that need those libraries or raw frame control | — | `Cargo.lock`, per devicelab release | Not built |
| Lab `crates/netlab-quic` | — | quiche (BoringSSL) first, then ngtcp2 + nghttp3, then neqo-server (NSS) | `Cargo.lock` / `third_party/pins.json`, per devicelab release | Not built |

- **Lab HTTP/2 stays on `node:http2` for OpenSSL scenarios.** It is the same nghttp2 that plans/11 §5.2 names, without a native build. This differs from plans/11 §5.2, which puts all lab HTTP/2 behind `crates/netlab-tls`. The Rust front end is added only for what `node:http2` cannot express: BoringSSL or rustls peers, unprocessed-request GOAWAY, raw CONTINUATION, PING floods and frame capture.
- **`node` has no HTTP/3.** `crates/lite-net-h3` (nghttp3 over `node:quic` streams, plans/11 §2.5) waits until a Node release ships `node:quic`. Until then, `network.protocols.http3` on `node` is `unsupported` / `no-mechanism` when the profile asks for `force`. With `auto`, the entry says HTTP/3 is never used. Alt-Svc on `node` has nothing to race, so the plans/11 §5.7 "devicelab cache" cell is deferred.
- **Lite HTTP/2 on `node`.** When ADR 9's `node` transport replaces the `fetch()` path (undici's dispatcher API, plans/11 §2.5), `allowH2` is on for every profile whose browser offers `h2`. Until then lite reports `network.protocols.http2` as `approximate`: HTTP/1.1 only.
- **First lab HTTP/3 server: quiche.** One Rust crate gives QUIC, HTTP/3, QPACK and its own BoringSSL, so the M3 lab gets HTTP/3 with one build. ngtcp2 + nghttp3 and neqo-server follow, so each browser meets more than one peer (plans/11 Part 5).

### 3. How versions are tracked
- **Family stacks:** from the browser version through `tools/collectors/deps-map` into `research/components/*.json` (QUICHE from `DEPS`, neqo from the release's vendored crates). Nothing is pinned separately.
- **Node stacks:** read at run time from `process.versions` (`nghttp2`, `undici`, `llhttp`, and `ngtcp2` / `nghttp3` when present). They go into the report's `components` map and the transport identity.
- **Lab crates:** pinned per devicelab release, like the lab TLS libraries (ADR 18 §3). A lab connection record names the HTTP/2 or QUIC implementation and its version.
- **Interface:** `NetTransport.stack` gains `http2` and `http3` strings beside plans/02's `quic?`. For example, `{ http2: 'nghttp2 1.68.0', http3: null }` for `node` today.

### 4. Profile knobs per stack
- **`protocols.http2`:** Chromium `--disable-http2`; Firefox `network.http.http2.enabled`; `chromium-net` the same `//net` session parameter the switch sets; `gecko-components` the same preference; `node` `allowH2`.
- **`protocols.http3` and `forceQuicOn`:** Chromium `--disable-quic`, `--enable-quic` and `--origin-to-force-quic-on`; Firefox `network.http.http3.enable` (per-origin force stays `approximate`); the family lite transports use the same knobs on their own stack; `node` as in §2.
- **Discovery and fallback** (Alt-Svc, HTTPS records, broken-alternative marking, Happy Eyeballs) belong to the stack that owns them: `//net`, Necko or CFNetwork. The fetch layer never re-implements them for those transports.

### 5. Lab self-conformance
- h2spec runs against every lab HTTP/2 configuration, starting with the `node:http2` servers.
- h3spec and the QUIC interop runner run against each `crates/netlab-quic` server as it lands (plans/08 "Lab self-conformance").
- Neither runs today.

## Alternatives considered
- **One HTTP/2 and QUIC stack for all lite transports** (for example nghttp2 + ngtcp2). One build, but the SETTINGS, priorities, QUIC parameters and racing would not be the family's. This goes against plans/11 Part 5 and makes the §5.8 frame-level parity criterion unreachable. Rejected.
- **Build a Node with QUIC compiled in** for `node` HTTP/3 and the lab. That means a custom Node binary for every user and CI host, while the `node` transport exists precisely to need nothing beyond Node. Rejected for `node`; possible later for the lab only.
- **Move all lab HTTP/2 to `crates/netlab-tls` now (plans/11 §5.2).** It would give frame control, but costs a native toolchain before any scenario needs it. Deferred (§2).
- **neqo-server or ngtcp2 as the first lab HTTP/3 server.** neqo-server needs an NSS build; ngtcp2 needs nghttp3 and a TLS backend chosen separately. quiche is one crate. Kept as second and third.

## Consequences
- Until `chromium-net` and `gecko-components` exist, no lite session can match a browser's `nextHopProtocol` for `h2` or `h3` pages. Lite reports that per entry instead of claiming it.
- plans/08's HTTP/3 outcome checks (Alt-Svc upgrade, UDP-blocked fallback) can run in full mode once `crates/netlab-quic` exists. Lite parity for them waits for the family transports.
- `crates/netlab-quic` needs Rust, CMake (quiche builds BoringSSL) and UDP on loopback. Building quiche on Windows is unverified on this PC, and the plans/11 §5.8 throughput budget applies to Linux with GSO only.
- Code changes follow from acceptance, none made here: `packages/lite/src/report.ts` adds `nghttp2` and `undici` to `components` and marks `network.protocols.http2` / `http3`; `packages/netlab/src/server.ts` connection records name the HTTP stack.
- plans/11 §2.3, §2.5, §5.2 and §5.7 need wording changes after acceptance (`node` HTTP/3 deferred, lab HTTP/2 on `node:http2`). This ADR does not edit plans.

## Open questions
1. **`node` HTTP/3.** Report it `unsupported` until a Node release ships `node:quic` (recommended), or build `crates/lite-net-h3` on a custom Node with QUIC compiled in?
2. **First lab HTTP/3 server.** quiche (recommended), ngtcp2 + nghttp3 (closest to a future `node:quic`), or neqo-server (Firefox's own peer)?
3. **Lab HTTP/2 implementation.** Keep `node:http2` for OpenSSL scenarios and add the Rust front end only for what it cannot express (recommended), or move everything behind `crates/netlab-tls` as plans/11 §5.2 says?
4. **HTTP/2 in lite before `@devicelab/lite-net`.** Move lite page loading onto an undici dispatcher with `allowH2` now (recommended, as the first step of ADR 9's `node` transport), or keep `fetch()` and report HTTP/1.1 only until L4?
5. **`stack` fields.** Add `http2` and `http3` to `NetTransport.stack` (recommended), or fold them into `name` and `version`?
6. **Firefox per-origin HTTP/3 force.** Keep `approximate` (recommended), or look for a Firefox testing preference that maps an origin to HTTP/3? Whether such a preference exists at 162 is unverified.
7. **Lab HTTP/3 on Windows.** Support it without the throughput budget (recommended), or make lab HTTP/3 Linux-only like the plans/11 §5.8 budget?
