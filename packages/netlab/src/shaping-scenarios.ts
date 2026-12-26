/**
 * Shaping scenarios (network lab v2, plans/11 section 11.5 and Part 12): a lab server behind the loopback shaping
 * proxy (shaping.ts), and one without it for comparison with Chromium's CDP network throttling. The node expectations
 * bound the probe's wall-clock time; the browser expectations (browser-expectations.ts) measure resource timing.
 *
 * Sizes: `/256k` is 262,144 body bytes. At 4,000 kbit/s that is 524 ms of serialization; with a stall every 64 KiB it
 * is 4 stalls (the TLS stream carries a little more than the body, so the fourth falls before the last byte).
 */
import type { LinkShape, Scenario, ScenarioRoute } from './scenario.js';

const text = { 'content-type': 'text/plain; charset=utf-8' } as const;
const routes = (id: string): ScenarioRoute[] => [
  { path: '/', status: 200, headers: { ...text, 'x-netlab-scenario': id }, body: 'ok\n' },
  { path: '/256k', status: 200, headers: text, bodyBytes: 262_144 },
];

/** The link of `shaping-link`, also used as the CDP throttling settings in `shaping-cdp-throttle`. */
export const LINK_200MS_4MBIT: LinkShape = { rttMs: 200, downKbps: 4000, upKbps: 2000 };
export const LINK_STALLS: LinkShape = { rttMs: 40, stall: { everyBytes: 65_536, ms: 250 } };

/** RTT and rate on the server's sockets. */
export const shapingLink: Scenario = {
  id: 'shaping-link',
  description: 'Server behind the shaping proxy: 200 ms RTT, 4,000 kbit/s down, 2,000 kbit/s up',
  reference: 'plans/11 section 11.5 (shaping at the server sockets: latency, bandwidth) and Part 12 (custom links)',
  server: {
    certNames: ['shaped.lab.test'],
    tls: { minVersion: 'TLSv1.3', alpn: ['h2', 'http/1.1'] },
    routes: routes('shaping-link'),
    shaping: LINK_200MS_4MBIT,
  },
  expect: [
    {
      // TCP connect to the proxy is local; then 1 RTT for the TLS 1.3 handshake and 1 RTT for the request.
      name: 'small response: two round trips (TLS 1.3 handshake, request)',
      client: 'https',
      servername: 'shaped.lab.test',
      path: '/',
      durationMs: { min: 390, max: 900 },
      outcome: { ok: true, status: 200, alpn: 'http/1.1', tlsVersion: 'TLSv1.3', body: 'ok\n' },
    },
    {
      name: '256 KiB: two round trips plus 524 ms at 4,000 kbit/s',
      client: 'https',
      servername: 'shaped.lab.test',
      path: '/256k',
      durationMs: { min: 900, max: 1600 },
      outcome: { ok: true, status: 200, alpn: 'http/1.1', tlsVersion: 'TLSv1.3' },
    },
    {
      // RFC 9113 6.9.2: the initial stream window is 65,535 bytes; node's client keeps it, so with a 200 ms RTT the
      // window (not the 4,000 kbit/s rate) limits the transfer to about 64 KiB per round trip (2,600 kbit/s). Chromium
      // announces a much larger window and reaches the link rate (browser expectations).
      name: '256 KiB over h2 is slower: the default 64 KiB stream window allows about one window per round trip',
      client: 'http2',
      servername: 'shaped.lab.test',
      path: '/256k',
      durationMs: { min: 1200, max: 2400 },
      outcome: { ok: true, status: 200, alpn: 'h2', tlsVersion: 'TLSv1.3' },
    },
  ],
};

/** Loss-like stalls: the stream blocks for 250 ms after every 64 KiB. */
export const shapingStalls: Scenario = {
  id: 'shaping-stalls',
  description: 'Server behind the shaping proxy: 40 ms RTT and a 250 ms stall after every 64 KiB downstream',
  reference: 'plans/11 section 11.5 (shaping at the server sockets: loss) and Part 12 (loss as head-of-line stalls)',
  server: {
    certNames: ['stalls.lab.test'],
    tls: { minVersion: 'TLSv1.3', alpn: ['h2', 'http/1.1'] },
    routes: routes('shaping-stalls'),
    shaping: LINK_STALLS,
  },
  expect: [
    {
      name: 'small response: no stall, two short round trips',
      client: 'https',
      servername: 'stalls.lab.test',
      path: '/',
      durationMs: { min: 75, max: 500 },
      outcome: { ok: true, status: 200, alpn: 'http/1.1', tlsVersion: 'TLSv1.3', body: 'ok\n' },
    },
    {
      name: '256 KiB: four stalls of 250 ms',
      client: 'https',
      servername: 'stalls.lab.test',
      path: '/256k',
      durationMs: { min: 1080, max: 1800 },
      outcome: { ok: true, status: 200, alpn: 'http/1.1', tlsVersion: 'TLSv1.3' },
    },
  ],
};

/** No server-side shaping: the browser expectations throttle with CDP instead, for comparison with `shaping-link`. */
export const shapingCdpThrottle: Scenario = {
  id: 'shaping-cdp-throttle',
  description: 'Unshaped server; browsers throttle with CDP Network.emulateNetworkConditions (200 ms, 4,000 kbit/s)',
  reference: 'plans/11 Part 12 (shaping) compared with the CDP throttling full mode maps network.shaping to',
  server: {
    certNames: ['throttle.lab.test'],
    tls: { minVersion: 'TLSv1.3', alpn: ['h2', 'http/1.1'] },
    routes: routes('shaping-cdp-throttle'),
  },
  expect: [
    {
      name: 'unshaped: 256 KiB arrives quickly',
      client: 'https',
      servername: 'throttle.lab.test',
      path: '/256k',
      durationMs: { max: 600 },
      outcome: { ok: true, status: 200, alpn: 'http/1.1', tlsVersion: 'TLSv1.3' },
    },
  ],
};

export const shapingScenarios: readonly Scenario[] = [shapingLink, shapingStalls, shapingCdpThrottle];
