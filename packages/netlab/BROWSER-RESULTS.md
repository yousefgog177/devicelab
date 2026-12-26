# netlab scenarios in a real browser: results

Run on 2026-12-26 with Microsoft Edge 159.0.4402.78 (`Edg/159.0.4402.78`, headless new mode, Windows 11), driven over
CDP (`--remote-debugging-pipe`) by `runScenarioInBrowser` (`src/browser.ts`). The expectations are in
`src/browser-expectations.ts`; each one cites its source (net error codes from `research/network/net-errors.json`,
switches from `research/network/net-knobs.json`, plus RFCs and Chromium source files).

Re-run with:

```sh
DEVICELAB_E2E=1 pnpm --filter @devicelab/netlab exec vitest run test/e2e-browser.test.ts
devicelab netlab run [scenario...] --browser <path to msedge.exe or chrome.exe> [--json]
```

## Setup per launch

- A fresh temporary user-data-dir for each launch, deleted on close. The e2e test checks that none is left behind.
- `--host-resolver-rules=MAP *.lab.test 127.0.0.1` and `--no-proxy-server`, so lab names reach the loopback servers.
  The hosts file is not touched.
- Trust comes from `--ignore-certificate-errors-spki-list`, which takes effect only with `--user-data-dir`. It is
  never the certificate store, the registry or a policy. The run CA's hash is always listed. `leaf-spki` also lists
  the scenario leaf's hash. `none` lists only the CA hash. Lab servers never send the CA certificate, so with `none`
  the browser has no trust for the lab at all, but the switch is still active.
- One navigation per expectation, each in a fresh browser context (`Target.createBrowserContext`).
- What is observed:
  - the outcome, from `Page.navigate().errorText` and `Network.loadingFailed`;
  - the status and protocol, from `Network.responseReceived` (`protocol`) and the page's `nextHopProtocol`;
  - TLS version, key exchange, group and cipher, from `securityDetails`;
  - certificate status flags, from the NetLog `CERT_VERIFIER_JOB` written into the temporary profile;
  - the handshake errors the lab server logged during the navigation.

## Results (20 expectations, 20 pass)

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
- **SmartScreen.** Edge posts each top-level navigation to its SmartScreen service, even in a fresh profile with
  Safe Browsing off. In this run that means `https://*.lab.test:<port>/` URLs only. Only the `SmartScreenEnabled`
  policy turns this off, and that needs the registry.
