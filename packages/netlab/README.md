# @devicelab/netlab

Local network lab: per-run test CA, HTTPS HTTP/1.1 and HTTP/2 lab servers on loopback, data-driven TLS/HTTP, fault-injection and socket-shaping scenarios in packs, checked with node clients and Chromium-family browsers over CDP (plans/11).

Part of the [devicelab](https://github.com/yousefgog177/devicelab) monorepo. The package is not published to npm yet; build it from a checkout with `pnpm install` and `pnpm turbo run build`. It needs Node.js 24 or newer.

Everything runs on 127.0.0.1: no system proxy, hosts file, registry, certificate store or firewall change. Browsers get a fresh temporary user-data-dir per launch, removed on close.

## Scenarios

A scenario is plain data (`src/scenario.ts`): the server's certificate, TLS versions, ALPN list and routes, plus what node clients should see. The Chromium-family expectations, each with its source, are in `src/browser-expectations.ts`; real-browser results are in [BROWSER-RESULTS.md](BROWSER-RESULTS.md).

| group                     | scenarios                                                                                                                                                                                           | file                       |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| TLS and certificates (v1) | `tls12-only`, `alpn-negotiation`, `cert-name-mismatch`, `expired-leaf`, `not-yet-valid-leaf`, `untrusted-leaf`, `untrusted-chain`, `mutual-tls`, `h2-only`, `no-alpn`                               | `src/scenarios.ts`         |
| faults (v2)               | `fault-tcp-reset`, `fault-truncated-body`, `fault-malformed-response`, `fault-stall`, `fault-h2-goaway`, `fault-h2-rst-stream`, `fault-tls-alert`, `fault-handshake-reset`, `fault-handshake-close` | `src/fault-scenarios.ts`   |
| shaping (v2)              | `shaping-link`, `shaping-stalls`, `shaping-cdp-throttle`                                                                                                                                            | `src/shaping-scenarios.ts` |

### Faults

A route can carry a `fault` and a scenario a `handshakeFault` (`src/faults.ts`). Each lab server accepts TCP connections itself and hands them to node's TLS server, so the raw socket stays reachable under TLS:

- `reset-before-response`, `reset-mid-body`: TCP RST (`resetAndDestroy`), before the response or after part of the body;
- `truncated-body`: a clean close (close_notify, FIN) before the body is complete, with Content-Length or chunked framing;
- `close-before-response`, `raw-response`: no response at all, a cut-off header block, or a non-HTTP answer;
- `stall`, `slow-headers`: never answer, or send the response head one byte at a time over a set time;
- `h2-goaway`, `h2-rst-stream`: HTTP/2 GOAWAY (NO_ERROR, PROTOCOL_ERROR, HTTP_1_1_REQUIRED) or RST_STREAM (REFUSED_STREAM, INTERNAL_ERROR, CANCEL, optionally after part of the body). HTTP/2 faults act only on HTTP/2 requests, so a client that falls back to HTTP/1.1 gets an answer;
- handshake faults: a plaintext fatal alert (any description number), a TCP reset or a FIN in answer to the ClientHello.

Limit: node:http2 substitutes the last processed stream for a GOAWAY last-stream-id of 0, and writing frames around nghttp2 is not possible, so a GOAWAY that leaves the request unprocessed cannot be sent. RST_STREAM REFUSED_STREAM covers the "not processed" case.

### Shaping

A scenario with `shaping` gets a loopback TCP proxy in front of its server (`src/shaping.ts`). It adds a round-trip time (half each way), a rate per direction and deterministic loss-like stalls (a pause after every N downstream bytes) to the byte stream, TLS handshake included. It is not packet shaping: loss is a stall in an in-order stream, so congestion control never reacts. The plans/12 packet shaper needs WinDivert, netem or dummynet, which take drivers or privileges. `LabServer.port` is then the proxy's port, `originPort` the server's own, and `link.stats` counts bytes and stalls.

`shaping-cdp-throttle` runs the same transfer unshaped, with the browser throttled by CDP `Network.emulateNetworkConditions` instead. Full mode maps the profile's `network.shaping` to CDP. The comparison is in BROWSER-RESULTS.md: CDP throttling delays the response and limits the body rate but leaves the TLS handshake alone, while socket shaping delays the handshake by one RTT.

## Packs

Named groups of scenarios (`src/packs.ts`): `tls-basics`, `certificates`, `mtls`, `faults`, `http2`, `shaping`, `all`.

```sh
devicelab netlab list [--packs] [--json]
devicelab netlab run [scenario...] [--pack <name>]... [--browser <msedge.exe or chrome.exe>] [--json]
```

Without `--browser`, every expectation is checked with node's `https` and `http2` clients. With `--browser`, the scenario's Chromium-family expectations are checked in that browser, launched headless with per-launch switches only.

## Tests

```sh
pnpm --filter @devicelab/netlab test                     # node clients, fault helpers, shaping proxy, packs
DEVICELAB_E2E=1 pnpm --filter @devicelab/netlab exec vitest run test/e2e-browser.test.ts   # Microsoft Edge
```

## Blocked: HTTP/3 and QUIC

Checked on this machine with Node.js 24.16.0 (Windows 11):

- `node:quic` is not there. `require('node:quic')` and `import('node:quic')` fail with `ERR_UNKNOWN_BUILTIN_MODULE`, with or without `--experimental-quic`. `process.config.variables.node_use_quic` is `false`, and `process.versions.ngtcp2` and `process.versions.nghttp3` are empty strings: the release build does not compile QUIC in.
- OpenSSL 3.5.6 (the library node links, and the `openssl` command line) has QUIC, but the command line offers it only as a client (`s_client -quic`; `s_server` has no QUIC option). There is no HTTP/3 or QPACK layer on top of it.

So the lab has no HTTP/3 server without new dependencies. What is needed, any one of:

1. a Node.js build with QUIC compiled in (built from source with QUIC enabled, or a later release that ships `node:quic`), plus an HTTP/3 and QPACK layer on top of it (plans/11 section 2.5);
2. an HTTP/3 server binary or library, such as quiche, ngtcp2 with nghttp3, or neqo-server. That is the planned `crates/netlab-quic` (plans/11 section 11.1), a new native dependency and toolchain.

The browser side is ready. QUIC runs over UDP on 127.0.0.1, needs no firewall change, and Chromium can be pointed at a lab origin per launch with `--origin-to-force-quic-on=<host>:<port>`, without Alt-Svc or DNS. Expected errors such as `ERR_QUIC_PROTOCOL_ERROR` (-356) are in `research/network/net-errors.json`.

## Blocked: Encrypted Client Hello (ECH)

- **Server.** `node:tls` has no ECH API (plans/11 section 2.5), and OpenSSL 3.5.6 has no ECH support: its `s_client` and `s_server` list no ECH options. ECH is on OpenSSL's feature branch and not in a 3.x release. A lab ECH server needs BoringSSL (ECH server keys through `SSL_ECH_KEYS`) or another ECH-capable TLS stack. That is a new native dependency (plans/11 sections 4.13 and 11.1).
- **Browser.** Chromium offers ECH only when DNS returns an HTTPS record with an `ech` parameter (plans/11 section 4.13). `--host-resolver-rules` maps names to addresses but cannot supply HTTPS records. The lab therefore also needs its own DNS-over-HTTPS server publishing HTTPS records (plans/11 Part 6), and each launch must be pointed at it. Without that, Edge sends only a GREASE ECH extension.
- Error names for the scenarios, once possible: `ERR_ECH_NOT_NEGOTIATED` (-183) and `ERR_ECH_FALLBACK_CERTIFICATE_INVALID` (-184) in `research/network/net-errors.json`.

Possible now without new dependencies: the TCP front (`src/server.ts`) sees the raw ClientHello, so a check that Chromium sends a GREASE ECH extension (type 0xfe0d) could be added there.

## Licence

Apache-2.0. See the LICENSE file.
