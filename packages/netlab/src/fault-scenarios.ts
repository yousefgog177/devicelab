/**
 * Fault scenarios (network lab v2, plans/11 sections 11.3 and 11.4): servers that misbehave at the socket, HTTP or TLS
 * level. Each route's `fault` says what the server does (faults.ts); the expectations here are what node's clients
 * report, and the Chromium-family expectations are in browser-expectations.ts.
 */
import type { Scenario, ScenarioRoute } from './scenario.js';

const text = { 'content-type': 'text/plain; charset=utf-8' } as const;
const okRoute = (id: string): ScenarioRoute => ({
  path: '/',
  status: 200,
  headers: { ...text, 'x-netlab-scenario': id },
  body: 'ok\n',
});
const faultRoute = (path: string, fault: ScenarioRoute['fault'], bodyBytes = 8192): ScenarioRoute => ({
  path,
  status: 200,
  headers: text,
  bodyBytes,
  ...(fault ? { fault } : {}),
});

/** TCP resets from the server: before any response byte, and in the middle of a body. */
export const faultTcpReset: Scenario = {
  id: 'fault-tcp-reset',
  description: 'HTTP/1.1 server that resets the TCP connection (RST) before answering or halfway through the body',
  reference: 'plans/11 section 11.4 (faults: reset connections)',
  server: {
    certNames: ['reset.lab.test'],
    tls: { alpn: ['http/1.1'] },
    routes: [
      okRoute('fault-tcp-reset'),
      faultRoute('/reset-before-response', { kind: 'reset-before-response' }),
      faultRoute('/reset-mid-body', { kind: 'reset-mid-body', afterBytes: 2048 }),
    ],
  },
  expect: [
    {
      name: 'the plain route still answers',
      client: 'https',
      servername: 'reset.lab.test',
      path: '/',
      outcome: { ok: true, status: 200, alpn: 'http/1.1', tlsVersion: 'TLSv1.3', body: 'ok\n' },
    },
    {
      name: 'reset before the response: ECONNRESET',
      client: 'https',
      servername: 'reset.lab.test',
      path: '/reset-before-response',
      outcome: { ok: false, errorCode: 'ECONNRESET' },
    },
    {
      name: 'reset after 2 KiB of an 8 KiB body: ECONNRESET',
      client: 'https',
      servername: 'reset.lab.test',
      path: '/reset-mid-body',
      outcome: { ok: false, errorCode: 'ECONNRESET' },
    },
  ],
};

/** Bodies cut short with a clean close: fewer bytes than Content-Length, and chunked without the last chunk. */
export const faultTruncatedBody: Scenario = {
  id: 'fault-truncated-body',
  description: 'HTTP/1.1 server that closes cleanly before the body is complete (Content-Length and chunked framing)',
  reference: 'plans/11 section 11.4 (faults: truncated bodies, wrong Content-Length, invalid chunked encoding)',
  server: {
    certNames: ['truncated.lab.test'],
    tls: { alpn: ['http/1.1'] },
    routes: [
      faultRoute('/content-length', { kind: 'truncated-body', framing: 'content-length', afterBytes: 4096 }),
      faultRoute('/chunked', { kind: 'truncated-body', framing: 'chunked', afterBytes: 4096 }),
    ],
  },
  expect: [
    {
      name: 'Content-Length 8192, 4096 bytes, then close: the response is aborted',
      client: 'https',
      servername: 'truncated.lab.test',
      path: '/content-length',
      outcome: { ok: false, errorCode: 'ECONNRESET' },
    },
    {
      name: 'chunked without the terminating chunk, then close: the response is aborted',
      client: 'https',
      servername: 'truncated.lab.test',
      path: '/chunked',
      outcome: { ok: false, errorCode: 'ECONNRESET' },
    },
  ],
};

/** Responses that are not complete HTTP/1.1 responses at all. */
export const faultMalformedResponse: Scenario = {
  id: 'fault-malformed-response',
  description:
    'HTTP/1.1 server that closes without a byte, cuts the header block short, or answers in another protocol',
  reference: 'plans/11 section 11.4 (faults: malformed responses)',
  server: {
    certNames: ['malformed.lab.test'],
    tls: { alpn: ['http/1.1'] },
    routes: [
      faultRoute('/empty', { kind: 'close-before-response' }),
      faultRoute('/headers-truncated', {
        kind: 'raw-response',
        data: 'HTTP/1.1 200 OK\r\nContent-Type: text/pl',
      }),
      faultRoute('/not-http', { kind: 'raw-response', data: 'SSH-2.0-netlab\r\n' }),
    ],
  },
  expect: [
    {
      name: 'closed without a response byte: socket hang up',
      client: 'https',
      servername: 'malformed.lab.test',
      path: '/empty',
      outcome: { ok: false, errorCode: 'ECONNRESET' },
    },
    {
      name: 'header block cut off by the close: socket hang up',
      client: 'https',
      servername: 'malformed.lab.test',
      path: '/headers-truncated',
      outcome: { ok: false, errorCode: 'ECONNRESET' },
    },
    {
      name: 'a non-HTTP answer is a parse error',
      client: 'https',
      servername: 'malformed.lab.test',
      path: '/not-http',
      outcome: { ok: false, errorCode: 'HPE_INVALID_CONSTANT' },
    },
  ],
};

/** A server that never answers, and one that sends its response head very slowly. */
export const faultStall: Scenario = {
  id: 'fault-stall',
  description: 'HTTP/1.1 server that reads the request and never answers, or dribbles the response head over 1.2 s',
  reference: 'plans/11 section 11.4 (faults: slow headers) and section 5.6 (connection management: timeouts)',
  server: {
    certNames: ['stall.lab.test'],
    tls: { alpn: ['http/1.1'] },
    routes: [
      faultRoute('/stall', { kind: 'stall' }),
      {
        path: '/slow-headers',
        status: 200,
        headers: text,
        body: 'slow\n',
        fault: { kind: 'slow-headers', totalMs: 1200 },
      },
    ],
  },
  expect: [
    {
      name: 'no answer: the client times out after 1.5 s',
      client: 'https',
      servername: 'stall.lab.test',
      path: '/stall',
      timeoutMs: 1500,
      durationMs: { min: 1400 },
      outcome: { ok: false, errorCode: 'ETIMEDOUT' },
    },
    {
      name: 'a head dribbled over 1.2 s still completes',
      client: 'https',
      servername: 'stall.lab.test',
      path: '/slow-headers',
      durationMs: { min: 1100 },
      outcome: { ok: true, status: 200, alpn: 'http/1.1', tlsVersion: 'TLSv1.3', body: 'slow\n' },
    },
  ],
};

/** HTTP/2 GOAWAY instead of a response, with three error codes. */
export const faultH2Goaway: Scenario = {
  id: 'fault-h2-goaway',
  description:
    'HTTP/2 server answering a request with GOAWAY, then closing: NO_ERROR, PROTOCOL_ERROR, HTTP_1_1_REQUIRED',
  reference: 'plans/11 sections 5.2 (HTTP/2: GOAWAY handling) and 11.4 (faults: GOAWAY); RFC 9113 sections 6.8 and 7',
  server: {
    certNames: ['goaway.lab.test'],
    tls: { minVersion: 'TLSv1.3', alpn: ['h2', 'http/1.1'] },
    routes: [
      faultRoute('/goaway-no-error', { kind: 'h2-goaway', errorCode: 'NO_ERROR' }),
      faultRoute('/goaway-protocol-error', { kind: 'h2-goaway', errorCode: 'PROTOCOL_ERROR' }),
      {
        path: '/goaway-http11-required',
        status: 200,
        headers: { ...text, 'x-netlab-scenario': 'fault-h2-goaway' },
        body: 'ok\n',
        fault: { kind: 'h2-goaway', errorCode: 'HTTP_1_1_REQUIRED' },
      },
    ],
  },
  expect: [
    {
      name: 'GOAWAY NO_ERROR, then close: the stream ends without a response (probe code NETLAB_STREAM_CLOSED)',
      client: 'http2',
      servername: 'goaway.lab.test',
      path: '/goaway-no-error',
      outcome: { ok: false, errorCode: 'NETLAB_STREAM_CLOSED' },
    },
    {
      name: 'GOAWAY PROTOCOL_ERROR: session error',
      client: 'http2',
      servername: 'goaway.lab.test',
      path: '/goaway-protocol-error',
      outcome: { ok: false, errorCode: 'ERR_HTTP2_SESSION_ERROR' },
    },
    {
      name: 'GOAWAY HTTP_1_1_REQUIRED: session error over h2',
      client: 'http2',
      servername: 'goaway.lab.test',
      path: '/goaway-http11-required',
      outcome: { ok: false, errorCode: 'ERR_HTTP2_SESSION_ERROR' },
    },
    {
      name: 'the same route over HTTP/1.1 answers (the fault is HTTP/2 only)',
      client: 'https',
      servername: 'goaway.lab.test',
      path: '/goaway-http11-required',
      outcome: { ok: true, status: 200, alpn: 'http/1.1', tlsVersion: 'TLSv1.3', body: 'ok\n' },
    },
  ],
};

/** HTTP/2 RST_STREAM instead of (or in the middle of) a response. */
export const faultH2RstStream: Scenario = {
  id: 'fault-h2-rst-stream',
  description:
    'HTTP/2 server resetting the stream: REFUSED_STREAM, INTERNAL_ERROR, and INTERNAL_ERROR or CANCEL mid-body',
  reference: 'plans/11 sections 5.2 (HTTP/2: RST_STREAM) and 11.4 (faults: reset streams); RFC 9113 sections 6.4 and 7',
  server: {
    certNames: ['rst.lab.test'],
    tls: { minVersion: 'TLSv1.3', alpn: ['h2'] },
    routes: [
      faultRoute('/rst-refused', { kind: 'h2-rst-stream', errorCode: 'REFUSED_STREAM' }),
      faultRoute('/rst-internal', { kind: 'h2-rst-stream', errorCode: 'INTERNAL_ERROR' }),
      faultRoute('/rst-mid-body', { kind: 'h2-rst-stream', errorCode: 'INTERNAL_ERROR', afterBytes: 2048 }),
      faultRoute('/rst-cancel-mid-body', { kind: 'h2-rst-stream', errorCode: 'CANCEL', afterBytes: 2048 }),
    ],
  },
  expect: [
    {
      name: 'RST_STREAM REFUSED_STREAM',
      client: 'http2',
      servername: 'rst.lab.test',
      path: '/rst-refused',
      outcome: { ok: false, errorCode: 'ERR_HTTP2_STREAM_ERROR' },
    },
    {
      name: 'RST_STREAM INTERNAL_ERROR',
      client: 'http2',
      servername: 'rst.lab.test',
      path: '/rst-internal',
      outcome: { ok: false, errorCode: 'ERR_HTTP2_STREAM_ERROR' },
    },
    {
      name: 'RST_STREAM INTERNAL_ERROR after 2 KiB of the body',
      client: 'http2',
      servername: 'rst.lab.test',
      path: '/rst-mid-body',
      outcome: { ok: false, errorCode: 'ERR_HTTP2_STREAM_ERROR' },
    },
    {
      name: 'RST_STREAM CANCEL after 2 KiB of the body',
      client: 'http2',
      servername: 'rst.lab.test',
      path: '/rst-cancel-mid-body',
      outcome: { ok: false, errorCode: 'ERR_HTTP2_STREAM_ERROR' },
    },
  ],
};

/** A plaintext fatal alert in answer to the ClientHello. */
export const faultTlsAlert: Scenario = {
  id: 'fault-tls-alert',
  description: 'Server answering the ClientHello with a fatal unrecognized_name alert (112) and closing',
  reference: 'plans/11 sections 11.3 (fault injection: unexpected alerts) and 4.15 (error names); RFC 8446 section 6.2',
  server: {
    certNames: ['alert.lab.test'],
    tls: { alpn: ['h2', 'http/1.1'] },
    routes: [okRoute('fault-tls-alert')],
    handshakeFault: { kind: 'alert', alert: 112 },
  },
  expect: [
    {
      name: 'https client reports the unrecognized_name alert',
      client: 'https',
      servername: 'alert.lab.test',
      path: '/',
      outcome: { ok: false, errorCode: 'EPROTO', tlsAlert: 112 },
    },
    {
      name: 'http2 client reports the unrecognized_name alert',
      client: 'http2',
      servername: 'alert.lab.test',
      path: '/',
      outcome: { ok: false, errorCode: 'ERR_SSL_TLSV1_UNRECOGNIZED_NAME', tlsAlert: 112 },
    },
  ],
};

/** A TCP reset in answer to the ClientHello. */
export const faultHandshakeReset: Scenario = {
  id: 'fault-handshake-reset',
  description: 'Server resetting the TCP connection (RST) as soon as the ClientHello arrives',
  reference: 'plans/11 sections 11.3 (fault injection) and 4.3 (middleboxes that reset on a ClientHello)',
  server: {
    certNames: ['hsreset.lab.test'],
    tls: { alpn: ['h2', 'http/1.1'] },
    routes: [okRoute('fault-handshake-reset')],
    handshakeFault: { kind: 'reset' },
  },
  expect: [
    {
      name: 'https client sees the reset',
      client: 'https',
      servername: 'hsreset.lab.test',
      path: '/',
      outcome: { ok: false, errorCode: 'ECONNRESET' },
    },
  ],
};

/** A bare FIN in answer to the ClientHello. */
export const faultHandshakeClose: Scenario = {
  id: 'fault-handshake-close',
  description: 'Server closing the TCP connection (FIN) without a reply once the ClientHello arrives',
  reference: 'plans/11 sections 11.3 (fault injection) and 4.3 (servers that drop a large ClientHello)',
  server: {
    certNames: ['hsclose.lab.test'],
    tls: { alpn: ['h2', 'http/1.1'] },
    routes: [okRoute('fault-handshake-close')],
    handshakeFault: { kind: 'close' },
  },
  expect: [
    {
      name: 'https client sees the connection end before the handshake',
      client: 'https',
      servername: 'hsclose.lab.test',
      path: '/',
      outcome: { ok: false, errorCode: 'ECONNRESET' },
    },
  ],
};

export const faultScenarios: readonly Scenario[] = [
  faultTcpReset,
  faultTruncatedBody,
  faultMalformedResponse,
  faultStall,
  faultH2Goaway,
  faultH2RstStream,
  faultTlsAlert,
  faultHandshakeReset,
  faultHandshakeClose,
];
