# netlab scenarios in a real browser: results

Run on 2026-12-26 with Microsoft Edge 159.0.4402.78 (`Edg/159.0.4402.78`, headless new mode, Windows 11), driven over
CDP (`--remote-debugging-pipe`) by `runScenarioInBrowser` (`src/browser.ts`). The expectations are in
`src/browser-expectations.ts`; each one cites its source (net error codes from `research/network/net-errors.json`,
switches from `research/network/net-knobs.json`, plus RFCs and Chromium source files). Where an expectation records
what Edge did and the //net code path was not traced, its reference says so.

Two parts:

- network lab v1: TLS versions, ALPN, certificates and mutual TLS (20 expectations);
- network lab v2: fault injection and socket shaping (24 expectations).

All 44 pass. The e2e suite ran once (67 tests: 44 expectations, 22 "ran in Edge" checks and the cleanup check), and
the runner ran twice more: once over all 44 expectations and once over the 24 v2 expectations. Every run passed.

Re-run with:

```sh
DEVICELAB_E2E=1 pnpm --filter @devicelab/netlab exec vitest run test/e2e-browser.test.ts
devicelab netlab run [scenario...] [--pack <name>] --browser <path to msedge.exe or chrome.exe> [--json]
```

## Setup per launch

- A fresh temporary user-data-dir for each launch, deleted on close. The e2e test checks that none is left behind.
- `--host-resolver-rules=MAP *.lab.test 127.0.0.1` and `--no-proxy-server`, so lab names reach the loopback servers.
  The hosts file is not touched.
- Trust comes from `--ignore-certificate-errors-spki-list`, which takes effect only with `--user-data-dir`. It is
  never the certificate store, the registry or a policy. The run CA's hash is always listed. `leaf-spki` also lists
  the scenario leaf's hash. `none` lists only the CA hash. Lab servers never send the CA certificate, so with `none`
  the browser has no trust for the lab at all, but the switch is still active.
- Network prediction is off in the temporary profile (`net.network_prediction_options`: 2). Otherwise the loading
  predictor preconnects to the navigation's origin and the navigation takes that socket. Resource timing then shows no
  connect or TLS time, and a request that fails on that socket is resent, because the socket counts as reused. This
  was seen before the setting was added: `/reset-before-response` and `/empty` were each applied twice. The v1
  expectations give the same results with the setting.
- One navigation per expectation, each in a fresh browser context (`Target.createBrowserContext`).
- What is observed:
  - the outcome, from `Page.navigate().errorText` and `Network.loadingFailed`;
  - the status and protocol, from `Network.responseReceived` (`protocol`) and the page's `nextHopProtocol`;
  - TLS version, key exchange, group and cipher, from `securityDetails`;
  - certificate status flags, from the NetLog `CERT_VERIFIER_JOB` written into the temporary profile;
  - the handshake errors the lab server logged during the navigation;
  - (v2) how often the lab server applied its fault and how many requests it received during the navigation;
  - (v2) the navigation's resource timing: `connectEnd - secureConnectionStart` (TLS),
    `responseStart - requestStart` (wait), `responseEnd - responseStart` (download), and the body rate from
    `encodedBodySize`;
  - (v2) failures after the document committed (a reset or truncated body), from the document's
    `Network.loadingFailed`. The runner waits for the document's `loadingFinished` or `loadingFailed`, not only for
    the load event.

## v1 results (20 expectations, 20 pass)

| scenario           | expectation                                            | trust / switches                      | expected                                                                                     | Edge 159 observed                                                                                                                                   |      |
| ------------------ | ------------------------------------------------------ | ------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| tls12-only         | negotiates TLS 1.2, h2, ECDHE_ECDSA with an AEAD suite | leaf-spki                             | 200, h2, TLS 1.2, ECDHE_ECDSA, AEAD                                                          | 200, h2 (nextHop h2), TLS 1.2, ECDHE_ECDSA / X25519 / AES_128_GCM                                                                                   | pass |
| tls12-only         | TLS 1.3-only browser vs TLS 1.2-only server            | leaf-spki, `--ssl-version-min=tls1.3` | ERR_SSL_VERSION_OR_CIPHER_MISMATCH                                                           | ERR_SSL_VERSION_OR_CIPHER_MISMATCH; server: ERR_SSL_UNSUPPORTED_PROTOCOL                                                                            | pass |
| alpn-negotiation   | offers h2 + http/1.1, gets h2                          | leaf-spki                             | 200, h2, TLS 1.3                                                                             | 200, h2 (nextHop h2), TLS 1.3, X25519MLKEM768 / AES_256_GCM                                                                                         | pass |
| alpn-negotiation   | 404 passes through over h2                             | leaf-spki                             | 404, h2, TLS 1.3                                                                             | 404, h2, TLS 1.3, body `not here`                                                                                                                   | pass |
| alpn-negotiation   | offers only http/1.1, gets http/1.1                    | leaf-spki, `--disable-http2`          | 200, http/1.1, TLS 1.3                                                                       | 200, http/1.1 (nextHop http/1.1), TLS 1.3, X25519MLKEM768 / AES_256_GCM                                                                             | pass |
| alpn-negotiation   | TLS 1.2-max browser vs TLS 1.3-only server             | leaf-spki, `--ssl-version-max=tls1.2` | ERR_SSL_VERSION_OR_CIPHER_MISMATCH                                                           | ERR_SSL_VERSION_OR_CIPHER_MISMATCH; server: ERR_SSL_UNSUPPORTED_PROTOCOL                                                                            | pass |
| cert-name-mismatch | matching name, leaf trusted                            | leaf-spki                             | 200, h2, TLS 1.3                                                                             | 200, h2, TLS 1.3, X25519MLKEM768 / AES_256_GCM                                                                                                      | pass |
| cert-name-mismatch | SPKI allowlist skips the name check                    | leaf-spki                             | 200 (mismatched name loads)                                                                  | 200, h2, TLS 1.3                                                                                                                                    | pass |
| cert-name-mismatch | mismatched name, no test CA                            | none                                  | ERR_CERT_AUTHORITY_INVALID, flags AUTHORITY_INVALID + COMMON_NAME_INVALID                    | same; server: TLS alert certificate_unknown                                                                                                         | pass |
| cert-name-mismatch | matching name, no test CA                              | none                                  | ERR_CERT_AUTHORITY_INVALID, flag AUTHORITY_INVALID                                           | same; server: certificate_unknown                                                                                                                   | pass |
| expired-leaf       | no test CA                                             | none                                  | ERR_CERT_AUTHORITY_INVALID, flag AUTHORITY_INVALID only                                      | same; server: certificate_unknown                                                                                                                   | pass |
| expired-leaf       | SPKI allowlist skips the date check                    | leaf-spki                             | 200 (expired leaf loads)                                                                     | 200, h2, TLS 1.3                                                                                                                                    | pass |
| not-yet-valid-leaf | no test CA                                             | none                                  | ERR_CERT_AUTHORITY_INVALID, flag AUTHORITY_INVALID only                                      | same; server: certificate_unknown                                                                                                                   | pass |
| not-yet-valid-leaf | SPKI allowlist skips the date check                    | leaf-spki                             | 200 (future leaf loads)                                                                      | 200, h2, TLS 1.3                                                                                                                                    | pass |
| untrusted-leaf     | unknown issuer, leaf only                              | none                                  | ERR_CERT_AUTHORITY_INVALID                                                                   | same, flag AUTHORITY_INVALID; server: certificate_unknown                                                                                           | pass |
| untrusted-chain    | leaf + self-signed unknown root                        | none                                  | ERR_CERT_AUTHORITY_INVALID                                                                   | same, flag AUTHORITY_INVALID; server: certificate_unknown                                                                                           | pass |
| mutual-tls         | no client certificate available                        | leaf-spki                             | ERR_BAD_SSL_CLIENT_AUTH_CERT (or ERR_SOCKET_NOT_CONNECTED / ERR_CONNECTION_RESET, see below) | ERR_BAD_SSL_CLIENT_AUTH_CERT in 5 of 10 runs, ERR_SOCKET_NOT_CONNECTED in the other 5; server: ERR_SSL_PEER_DID_NOT_RETURN_A_CERTIFICATE every time | pass |
| h2-only            | gets h2                                                | leaf-spki                             | 200, h2, TLS 1.3                                                                             | 200, h2 (nextHop h2), TLS 1.3, X25519MLKEM768 / AES_256_GCM                                                                                         | pass |
| h2-only            | offers only http/1.1: no fallback                      | leaf-spki, `--disable-http2`          | ERR_SSL_PROTOCOL_ERROR                                                                       | ERR_SSL_PROTOCOL_ERROR; server: ERR_SSL_NO_APPLICATION_PROTOCOL (alert 120)                                                                         | pass |
| no-alpn            | server sends no ALPN                                   | leaf-spki                             | 200, http/1.1, TLS 1.3                                                                       | 200, http/1.1 (nextHop http/1.1), TLS 1.3, X25519MLKEM768 / AES_256_GCM                                                                             | pass |

The TLS 1.3 cipher is AES_256_GCM because node's OpenSSL server picks it from the three suites Chromium offers. The
expectations accept any of AES_128_GCM, AES_256_GCM and CHACHA20_POLY1305.

## v2 results: faults (20 expectations, 20 pass)

"faults" is how many times the lab server applied the fault during the navigation; a retrying browser applies it
again. Every fault and shaping expectation trusts the leaf (`leaf-spki`).

| scenario                 | expectation                                          | expected                                        | Edge 159 observed (all runs)                                                                  |      |
| ------------------------ | ---------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------- | ---- |
| fault-tcp-reset          | plain route (control)                                | 200, http/1.1                                   | 200, http/1.1                                                                                 | pass |
| fault-tcp-reset          | TCP RST before the response                          | ERR_CONNECTION_RESET, applied once              | ERR_CONNECTION_RESET, applied once                                                            | pass |
| fault-tcp-reset          | TCP RST after 2 KiB of an 8 KiB body                 | ERR_CONNECTION_RESET after commit, applied once | ERR_CONNECTION_RESET from the committed document's `loadingFailed`                            | pass |
| fault-truncated-body     | Content-Length 8192, 4096 sent, clean close          | ERR_CONTENT_LENGTH_MISMATCH                     | ERR_CONTENT_LENGTH_MISMATCH                                                                   | pass |
| fault-truncated-body     | chunked, no terminating chunk, clean close           | ERR_INCOMPLETE_CHUNKED_ENCODING                 | ERR_INCOMPLETE_CHUNKED_ENCODING                                                               | pass |
| fault-malformed-response | close without a response byte                        | ERR_EMPTY_RESPONSE, not resent                  | ERR_EMPTY_RESPONSE, applied once                                                              | pass |
| fault-malformed-response | header block cut off by the close                    | ERR_RESPONSE_HEADERS_TRUNCATED                  | ERR_RESPONSE_HEADERS_TRUNCATED                                                                | pass |
| fault-malformed-response | non-HTTP answer on a non-default port                | ERR_INVALID_HTTP_RESPONSE                       | ERR_INVALID_HTTP_RESPONSE                                                                     | pass |
| fault-stall              | request read, never answered                         | still pending after 3 s (runner `TIMEOUT`)      | pending at 3 s; the server saw the request once                                               | pass |
| fault-stall              | response head dribbled over 1.2 s                    | 200, total >= 1100 ms                           | 200, http/1.1, responseEnd 1205-1213 ms; responseStart is the first header byte (wait 0-1 ms) | pass |
| fault-h2-goaway          | GOAWAY NO_ERROR naming the request, then close       | ERR_CONNECTION_CLOSED                           | ERR_CONNECTION_CLOSED                                                                         | pass |
| fault-h2-goaway          | GOAWAY PROTOCOL_ERROR naming the request, then close | ERR_CONNECTION_CLOSED                           | ERR_CONNECTION_CLOSED                                                                         | pass |
| fault-h2-goaway          | GOAWAY HTTP_1_1_REQUIRED                             | resent over HTTP/1.1: 200, http/1.1             | 200, http/1.1; the server saw the h2 request (fault) and then the HTTP/1.1 one                | pass |
| fault-h2-rst-stream      | RST_STREAM REFUSED_STREAM                            | ERR_HTTP2_SERVER_REFUSED_STREAM after resends   | ERR_HTTP2_SERVER_REFUSED_STREAM, applied 3 times (2 resends)                                  | pass |
| fault-h2-rst-stream      | RST_STREAM INTERNAL_ERROR before the head            | ERR_HTTP2_PROTOCOL_ERROR                        | ERR_HTTP2_PROTOCOL_ERROR                                                                      | pass |
| fault-h2-rst-stream      | RST_STREAM INTERNAL_ERROR after the head and 2 KiB   | recorded behaviour: document ends, no net error | 200, h2, 2,048 body bytes, `loadingFinished`, responseEnd at the reset (152-166 ms)           | pass |
| fault-h2-rst-stream      | RST_STREAM CANCEL after the head and 2 KiB           | the same                                        | the same (157-161 ms)                                                                         | pass |
| fault-tls-alert          | unrecognized_name (112) in answer to the ClientHello | ERR_SSL_UNRECOGNIZED_NAME_ALERT, applied once   | ERR_SSL_UNRECOGNIZED_NAME_ALERT, once                                                         | pass |
| fault-handshake-reset    | TCP RST in answer to the ClientHello                 | ERR_CONNECTION_RESET, 1-2 connections           | ERR_CONNECTION_RESET, 2 connections every run                                                 | pass |
| fault-handshake-close    | FIN in answer to the ClientHello                     | ERR_CONNECTION_CLOSED, 1-2 connections          | ERR_CONNECTION_CLOSED, 2 connections every run                                                | pass |

What the faults show:

- **HTTP/1.1 framing errors map one to one** to the net_error_list.h descriptions: reset, Content-Length shortfall,
  missing last chunk, empty response, truncated head, and a non-HTTP answer (HTTP/0.9 is refused on non-default
  ports).
- **//net has no response timeout.** A stalled server keeps the navigation pending; the 3 s limit is the runner's own.
  A head that trickles in slowly still loads.
- **HTTP/2 resends.** REFUSED_STREAM is resent twice before the error appears (3 requests at the server).
  HTTP_1_1_REQUIRED makes Edge resend the request over HTTP/1.1 on a new connection, and it succeeds.
- **A stream reset after the response head is not an error for the navigation.** With INTERNAL_ERROR and with
  CANCEL, Edge kept the 2 KiB it had and finished the document, although Content-Length promised 8 KiB. The same
  INTERNAL_ERROR before the head is ERR_HTTP2_PROTOCOL_ERROR. This is recorded as observed. The //net path from
  `SpdyHttpStream` to the document loader was not traced.
- **Handshake resets and closes get a second connection.** Edge connects twice before it reports
  ERR_CONNECTION_RESET or ERR_CONNECTION_CLOSED. An unrecognized_name alert gets no second try.
- **GOAWAY limit.** node:http2 cannot send a GOAWAY that leaves the request unprocessed (see the README). Both
  GOAWAY rows name the request's stream as processed, so the stream ends with the connection (ERR_CONNECTION_CLOSED)
  whatever the error code.

## v2 results: shaping (4 expectations, 4 pass)

Each run fetches the same 262,144-byte document over h2. The link is the shaping proxy (`src/shaping.ts`), or CDP
`Network.emulateNetworkConditions` on an unshaped server. Times are in ms; the observed values are from three runs.

| scenario             | link                                      | expected                                    | TLS handshake | wait (request to first byte) | download | body rate (kbit/s) |      |
| -------------------- | ----------------------------------------- | ------------------------------------------- | ------------- | ---------------------------- | -------- | ------------------ | ---- |
| shaping-link         | proxy: 200 ms RTT, 4,000 / 2,000 kbit/s   | TLS 190-300, wait 190-320, rate 3,400-4,600 | 225-234       | 259-264                      | 479-487  | 4,305-4,381        | pass |
| shaping-stalls       | proxy: 40 ms RTT, 250 ms stall per 64 KiB | TLS 38-120, download 700-1,300              | 53-62         | 62                           | 992-999  | (2,100)            | pass |
| shaping-cdp-throttle | none (control)                            | TLS <= 100, download <= 300                 | 1-2           | 2                            | 2-13     | (160,000+)         | pass |
| shaping-cdp-throttle | CDP: latency 200 ms, 4,000 / 2,000 kbit/s | TLS <= 100, wait >= 190, rate 3,400-4,600   | 1             | 200                          | 526-544  | 3,856-3,991        | pass |

Socket shaping and CDP throttling compared, at the same nominal settings:

- **Connection setup.** The proxy delays the TLS 1.3 handshake by one RTT (225-234 ms, about 200 ms plus timer and
  queueing overhead). CDP throttling leaves it at loopback speed (1 ms). It acts on requests in the network service
  after the connection exists, so connection reuse, TLS version and handshake round trips make no difference under
  CDP.
- **Latency.** CDP adds its `latency` once, between request and response head: wait is exactly 200 ms. The proxy
  adds one RTT to every exchange: 200 ms for the handshake plus 259-264 ms of wait. The wait includes the server's
  first 4 KiB at the link rate and the session tickets queued ahead of the response.
- **Rate.** Both hold the body to the target within 10%: CDP at 3,856-3,991 kbit/s, the proxy at 4,305-4,381. The
  proxy reads high because responseStart already includes the first piece of the body.
- **Total.** The same 256 KiB took 748 ms under CDP and 967 ms behind the proxy, because the proxy also charges the
  handshake. Socket shaping is the closer model of a slow link. CDP throttling is per request and only
  approximates it.
- **Loss.** CDP's `packetLoss` parameter applies only to WebRTC connections, so the stall scenario has no CDP
  counterpart. Behind the proxy, four 250 ms stalls made the download 992-999 ms instead of about 1 ms.
- **node clients over the same link** (`test/scenarios.test.ts`). An h2 download behind the 200 ms link takes about
  1.6 s, against about 1.1 s for HTTP/1.1. node's HTTP/2 client keeps the 65,535-byte initial stream window
  (RFC 9113 6.9.2), about one window per round trip. Edge announces a larger window and reaches the link rate.

## Not verifiable here, and why

- **ERR_CERT_DATE_INVALID and ERR_CERT_COMMON_NAME_INVALID.** A browser that trusts the lab CA as a root would show
  these errors for the expired / not-yet-valid leaf and for the name mismatch (`ifCaInstalled` in the expectations).
  Chromium has no per-launch way to add a trust anchor. `--ignore-certificate-errors-spki-list` is not one: when a
  listed hash is in the chain, Chromium skips verification altogether, including names and dates. The
  "allowlist skips ..." rows verify exactly that. Installing the CA needs the Windows certificate store or a policy,
  and both are out of bounds.
- **Error flags without the CA.** Edge reports ERR_CERT_AUTHORITY_INVALID, because `MapCertStatusToNetError` ranks
  AUTHORITY_INVALID first. The NetLog flags show what else the verifier found:
  - the name mismatch is flagged (COMMON_NAME_INVALID);
  - the bad dates are not, because path building stops at "No matching issuer found" before validity is checked.
- **Mutual TLS with a client certificate.** On Windows, Chromium takes client certificates only from the Windows
  certificate store. Choosing one without a prompt needs the `AutoSelectCertificateForUrls` policy (registry), and CDP
  has no client-certificate command. So the "lab client certificate is accepted" path was not run. Only the
  no-certificate path was checked: no installed certificate matches the lab CA, so Edge continues without one and
  shows no selector.
- **Mutual TLS net error race.** In TLS 1.3 the server's certificate_required alert (116) arrives after the client's
  Finished. When the server closes first, the request write fails before the alert is read, and Edge reports
  ERR_SOCKET_NOT_CONNECTED instead of ERR_BAD_SSL_CLIENT_AUTH_CERT. Both are accepted. The server log confirms the
  cause on every run.
- **HTTP/3, QUIC and ECH.** There is no lab server for them on this machine: `node:quic` is not built into
  Node.js 24.16.0, and neither node:tls nor OpenSSL 3.5.6 has ECH. The README lists what each needs.
- **Packet-level shaping.** The proxy shapes the TCP byte stream. Packet loss, reordering and congestion-control
  effects need the plans/12 packet shaper, which takes a driver or privileges.
- **SmartScreen.** Edge posts each top-level navigation to its SmartScreen service, even in a fresh profile with
  Safe Browsing off. In this run that means `https://*.lab.test:<port>/` URLs only. Only the `SmartScreenEnabled`
  policy turns this off, and that needs the registry.
