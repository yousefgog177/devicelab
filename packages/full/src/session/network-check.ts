/**
 * Network read-back for a session (plans/11 Part 10 "confirmed on the wire", ADR 0010): the session's page navigates
 * to servers whose configuration the caller knows (network lab servers on 127.0.0.1), and what the browser itself
 * reports is compared with what the profile's network settings predict:
 * - `Network.Response.securityDetails.protocol` (TLS version) and `Network.Response.protocol` (ALPN), or the net error
 *   when no version or protocol is common, for `network.tls.minVersion`, `network.tls.maxVersion` and
 *   `network.protocols.http2`;
 * - `Network.Response.remoteIPAddress` / `remotePort` for `network.dns.map` (the mapped address) and `network.proxy`
 *   (the proxy's address);
 * - `navigator.connection` (effectiveType, rtt, downlink), `navigator.onLine` and the navigation's resource timing for
 *   `network.shaping`;
 * - `isSecureContext` of an http page for `network.trust.treatAsSecure`.
 *
 * A check is evidence for a field only when it discriminates: the predicted outcome with the field's other setting
 * differs (a TLS 1.2-only server cannot tell a TLS 1.3 maximum from a TLS 1.2 one). Non-discriminating checks are
 * returned but not recorded. The prediction uses the switches and CDP commands the plan applied, so a setting that did
 * not reach the browser shows up as a mismatch.
 */
import type { EvidenceRecord } from '@devicelab/schema';
import type { CdpClient } from '../cdp/connection.js';
import { type ReportEntry, setStatus } from '../report.js';
import type { LaunchPlan } from '../types.js';

export type TlsBound = '1.2' | '1.3';
export type Alpn = 'h2' | 'http/1.1';

/** A server the session's page navigates to, with what it offers. Unknown parts leave dependent fields unchecked. */
export interface NetworkCheckTarget {
  /** `https://` or `http://` URL. */
  readonly url: string;
  /** Short name for evidence and results, e.g. the network lab scenario id. */
  readonly label?: string;
  readonly server?: {
    /** TLS versions the server accepts (default 1.2 to 1.3, as Node's and BoringSSL's defaults). */
    readonly tls?: { readonly minVersion?: TlsBound; readonly maxVersion?: TlsBound };
    /** ALPN protocols the server accepts in its preference order; empty: the server sends no ALPN (HTTP/1.1). */
    readonly alpn?: readonly Alpn[];
  };
}

export interface NetworkCheckOptions {
  /**
   * Ignore certificate errors on the browser target while the checks run (`Security.setIgnoreCertificateErrors`),
   * for lab servers whose CA the session does not trust; switched off again afterwards. TLS version and ALPN
   * negotiation are unaffected. Default false.
   */
  readonly ignoreCertificateErrors?: boolean;
  /** Per-navigation timeout. Default 15 s. */
  readonly timeoutMs?: number;
}

export interface NetworkObservation {
  readonly url: string;
  readonly ok: boolean;
  /** Net error without `net::`, or `TIMEOUT`. */
  readonly netError: string | null;
  readonly status: number | null;
  readonly protocol: string | null;
  readonly tlsVersion: string | null;
  readonly remoteIPAddress: string | null;
  readonly remotePort: number | null;
  /** Resource timing of the committed document (ms). */
  readonly timing: {
    readonly waitMs: number | null;
    readonly downloadMs: number | null;
    readonly bodyBytes: number;
  } | null;
  readonly connection: { readonly effectiveType: string; readonly rtt: number; readonly downlink: number } | null;
  readonly onLine: boolean | null;
  readonly isSecureContext: boolean | null;
}

export interface NetworkFieldCheck {
  readonly field: string;
  readonly target: string;
  readonly expected: unknown;
  readonly observed: unknown;
  readonly match: boolean;
  /** Whether the field's other setting would have given a different outcome (only these are evidence). */
  readonly discriminating: boolean;
}

export interface NetworkCheckResult {
  readonly observations: readonly { readonly target: string; readonly observed: NetworkObservation }[];
  readonly checks: readonly NetworkFieldCheck[];
}

/** What the plan applied to the browser's network stack. */
export interface BrowserNetworkConfig {
  readonly tlsMin: TlsBound;
  readonly tlsMax: TlsBound;
  readonly http2: boolean;
  /** host -> address from `--host-resolver-rules` MAP rules. */
  readonly dnsMap: Readonly<Record<string, string>>;
  readonly proxy?: { readonly host: string; readonly port: number; readonly bypass: readonly string[] };
  /** `Network.emulateNetworkConditions` parameters. */
  readonly shaping?: {
    readonly offline: boolean;
    readonly latency: number;
    readonly downloadThroughput: number;
    readonly uploadThroughput: number;
  };
  readonly treatAsSecure: readonly string[];
}

const switchValue = (plan: LaunchPlan, name: string) => plan.switches.find((s) => s.name === name);

export function networkConfigFromPlan(plan: LaunchPlan): BrowserNetworkConfig {
  const tls = (name: string, fallback: TlsBound): TlsBound => {
    const v = switchValue(plan, name)?.value;
    return v === 'tls1.3' ? '1.3' : v === 'tls1.2' ? '1.2' : fallback;
  };
  const dnsMap: Record<string, string> = {};
  for (const rule of (switchValue(plan, 'host-resolver-rules')?.value ?? '').split(',')) {
    const m = /^\s*MAP\s+(\S+)\s+(\S+)\s*$/.exec(rule);
    if (m) dnsMap[(m[1] as string).toLowerCase()] = m[2] as string;
  }
  const server = switchValue(plan, 'proxy-server')?.value;
  const proxyUrl = server ? safeUrl(/^[a-z0-9+.-]+:\/\//i.test(server) ? server : `http://${server}`) : undefined;
  const bypass = (switchValue(plan, 'proxy-bypass-list')?.value ?? '')
    .split(/[;,]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const shaping = plan.cdp.find((c) => c.method === 'Network.emulateNetworkConditions')?.params as
    | BrowserNetworkConfig['shaping']
    | undefined;
  const treat = switchValue(plan, 'unsafely-treat-insecure-origin-as-secure')?.value;
  return {
    tlsMin: tls('ssl-version-min', '1.2'),
    tlsMax: tls('ssl-version-max', '1.3'),
    http2: !switchValue(plan, 'disable-http2'),
    dnsMap,
    ...(proxyUrl
      ? {
          proxy: {
            host: proxyUrl.hostname,
            port: Number(proxyUrl.port || (proxyUrl.protocol === 'https:' ? 443 : 80)),
            bypass,
          },
        }
      : {}),
    ...(shaping ? { shaping } : {}),
    treatAsSecure: treat ? treat.split(',').map((s) => s.trim().replace(/\/$/, '')) : [],
  };
}

function safeUrl(s: string): URL | undefined {
  try {
    return new URL(s);
  } catch {
    return undefined;
  }
}

export type PredictedOutcome =
  | { readonly ok: true; readonly tlsVersion: string | null; readonly protocol: Alpn }
  | { readonly ok: false; readonly netError: string };

const order = (v: TlsBound) => (v === '1.3' ? 3 : 2);

/** The handshake outcome Chromium's //net gives against a server (the netlab browser expectations' error names). */
export function predictHandshake(
  config: Pick<BrowserNetworkConfig, 'tlsMin' | 'tlsMax' | 'http2'>,
  target: NetworkCheckTarget,
): PredictedOutcome | undefined {
  const url = safeUrl(target.url);
  if (!url) return undefined;
  if (url.protocol === 'http:') return { ok: true, tlsVersion: null, protocol: 'http/1.1' };
  const server = target.server;
  if (!server || server.alpn === undefined) return undefined;
  const lo = Math.max(order(config.tlsMin), order(server.tls?.minVersion ?? '1.2'));
  const hi = Math.min(order(config.tlsMax), order(server.tls?.maxVersion ?? '1.3'));
  // No common version: the server answers with protocol_version (70), which //net maps to this error.
  if (lo > hi) return { ok: false, netError: 'ERR_SSL_VERSION_OR_CIPHER_MISMATCH' };
  const offered: Alpn[] = config.http2 ? ['h2', 'http/1.1'] : ['http/1.1'];
  const { alpn } = server;
  let protocol: Alpn = 'http/1.1';
  if (alpn.length > 0) {
    // The server picks its first protocol the client offers (OpenSSL SSL_select_next_proto with the server's list).
    const pick = alpn.find((p) => offered.includes(p));
    // No common protocol: no_application_protocol (120), a generic protocol error in //net.
    if (!pick) return { ok: false, netError: 'ERR_SSL_PROTOCOL_ERROR' };
    protocol = pick;
  }
  return { ok: true, tlsVersion: `TLS 1.${hi}`, protocol };
}

const outcomeOf = (p: PredictedOutcome) => (p.ok ? { tlsVersion: p.tlsVersion, protocol: p.protocol } : p.netError);
const observedOutcome = (o: NetworkObservation) =>
  o.ok ? { tlsVersion: o.tlsVersion, protocol: o.protocol } : o.netError;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** True when the host matches a bypass rule (`host`, `*.suffix`, `.suffix`; `<local>` for dotless names). */
function bypassed(host: string, rules: readonly string[]): boolean {
  return rules.some((r) => {
    const rule = r.toLowerCase().replace(/:\d+$/, '');
    if (rule === '<local>') return !host.includes('.');
    if (rule.startsWith('*.')) return host.endsWith(rule.slice(1));
    if (rule.startsWith('.')) return host.endsWith(rule);
    return host === rule;
  });
}

const LOOPBACK = /^(localhost|127(\.\d+){3}|\[::1\])$/i;

/**
 * Chromium's effective connection type from the emulated round-trip time and downlink (net/nqe thresholds:
 * 2,010 / 1,420 / 272 ms; the NetInfo spec's 50 / 70 / 700 kbit/s).
 */
export function effectiveTypeFor(rttMs: number, downKbps: number | undefined): string {
  const down = downKbps ?? Number.POSITIVE_INFINITY;
  if (rttMs >= 2010 || down < 50) return 'slow-2g';
  if (rttMs >= 1420 || down < 70) return '2g';
  if (rttMs >= 272 || down < 700) return '3g';
  return '4g';
}

/** Compares one observation with the plan's network configuration; returns the field checks it supports. */
export function networkChecks(
  config: BrowserNetworkConfig,
  plannedFields: ReadonlySet<string>,
  target: NetworkCheckTarget,
  o: NetworkObservation,
): NetworkFieldCheck[] {
  const label = target.label ?? target.url;
  const out: NetworkFieldCheck[] = [];
  const url = safeUrl(target.url);
  if (!url) return out;
  const host = url.hostname.toLowerCase();
  const proxied = config.proxy !== undefined && !LOOPBACK.test(host) && !bypassed(host, config.proxy.bypass);

  // Offline: every navigation fails before it reaches a server.
  if (config.shaping?.offline) {
    if (plannedFields.has('network.shaping')) {
      const expected = { netError: 'ERR_INTERNET_DISCONNECTED', onLine: false };
      const observed = { netError: o.netError, onLine: o.onLine };
      out.push({
        field: 'network.shaping',
        target: label,
        expected,
        observed,
        match: same(expected, observed),
        discriminating: true,
      });
    }
    return out;
  }

  const predicted = predictHandshake(config, target);
  if (predicted) {
    const fields: [string, Partial<BrowserNetworkConfig>][] = [
      ['network.tls.minVersion', { tlsMin: config.tlsMin === '1.3' ? '1.2' : '1.3' }],
      ['network.tls.maxVersion', { tlsMax: config.tlsMax === '1.3' ? '1.2' : '1.3' }],
      ['network.protocols.http2', { http2: !config.http2 }],
    ];
    for (const [field, flip] of fields) {
      if (!plannedFields.has(field) || url.protocol !== 'https:') continue;
      const other = predictHandshake({ ...config, ...flip }, target);
      const expected = outcomeOf(predicted);
      const observed = observedOutcome(o);
      out.push({
        field,
        target: label,
        expected,
        observed,
        match: same(expected, observed),
        discriminating: other !== undefined && !same(outcomeOf(other), expected),
      });
    }
  }

  if (o.ok) {
    const mapped = config.dnsMap[host];
    if (plannedFields.has('network.dns.map') && mapped && !proxied) {
      out.push({
        field: 'network.dns.map',
        target: label,
        expected: { host, address: mapped },
        observed: { host, address: o.remoteIPAddress },
        match: o.remoteIPAddress === mapped.replace(/^\[|\]$/g, ''),
        discriminating: true,
      });
    }
    if (plannedFields.has('network.proxy') && config.proxy) {
      const p = config.proxy;
      const expected = proxied ? { via: `${p.host}:${p.port}` } : { via: 'direct' };
      const remote = `${o.remoteIPAddress}:${o.remotePort}`;
      const viaProxy = o.remotePort === p.port && (o.remoteIPAddress === p.host || LOOPBACK.test(p.host));
      const observed = { via: viaProxy ? `${p.host}:${p.port}` : 'direct', remote };
      out.push({
        field: 'network.proxy',
        target: label,
        expected,
        observed,
        match: expected.via === observed.via,
        discriminating: true,
      });
    }
    if (plannedFields.has('network.trust.treatAsSecure') && url.protocol === 'http:' && !LOOPBACK.test(host)) {
      const listed = config.treatAsSecure.includes(url.origin);
      out.push({
        field: 'network.trust.treatAsSecure',
        target: label,
        expected: { origin: url.origin, isSecureContext: listed },
        observed: { origin: url.origin, isSecureContext: o.isSecureContext },
        match: o.isSecureContext === listed,
        discriminating: true,
      });
    }
    const s = config.shaping;
    if (plannedFields.has('network.shaping') && s) {
      const downKbps = s.downloadThroughput > 0 ? (s.downloadThroughput * 8) / 1000 : undefined;
      const expectedType = effectiveTypeFor(s.latency, downKbps);
      // navigator.connection reports the emulated values with up to ±10% per-host noise, then rounds them (rtt in steps
      // of up to 50 ms, downlink in steps of up to 50 kbit/s), with downlink capped at 10 Mbit/s and rtt at 3 s. So a
      // 300 ms preset can read 250 (300 - 10% = 270, rounded down a step): allow the noise plus one rounding step.
      const rttWant = Math.min(s.latency, 3000);
      const downWant = downKbps === undefined ? undefined : Math.min(downKbps / 1000, 10);
      const c = o.connection;
      const rttOk = c !== null && Math.abs(c.rtt - rttWant) <= rttWant * 0.1 + 50;
      const downOk = downWant === undefined || (c !== null && Math.abs(c.downlink - downWant) <= downWant * 0.1 + 0.05);
      // Resource timing: the latency is added before the response head; the rate caps the body transfer.
      const wait = o.timing?.waitMs ?? null;
      const waitOk = s.latency <= 0 || (wait !== null && wait >= s.latency * 0.9);
      const body = o.timing?.bodyBytes ?? 0;
      const kbps = o.timing?.downloadMs ? (body * 8) / o.timing.downloadMs : null;
      const rateOk = downKbps === undefined || body < 65_536 || (kbps !== null && kbps <= downKbps * 1.2);
      out.push({
        field: 'network.shaping',
        target: label,
        expected: {
          effectiveType: expectedType,
          rtt: rttWant,
          ...(downWant === undefined ? {} : { downlink: downWant }),
          minWaitMs: s.latency,
          ...(downKbps === undefined || body < 65_536 ? {} : { maxDownloadKbps: downKbps }),
        },
        observed: {
          effectiveType: c?.effectiveType ?? null,
          rtt: c?.rtt ?? null,
          downlink: c?.downlink ?? null,
          waitMs: wait,
          ...(kbps === null || body < 65_536 ? {} : { downloadKbps: Math.round(kbps) }),
        },
        // effectiveType follows the noisy values the page sees, so a preset near a threshold (3g's 300 ms read as 250)
        // can report the neighbouring type: accept the preset's type or the one the reported rtt and downlink imply.
        match:
          c !== null &&
          (c.effectiveType === expectedType || c.effectiveType === effectiveTypeFor(c.rtt, c.downlink * 1000)) &&
          rttOk &&
          downOk &&
          waitOk &&
          rateOk,
        discriminating: true,
      });
    }
  }
  return out;
}

interface RawTiming {
  requestStart: number;
  responseStart: number;
  responseEnd: number;
  encodedBodySize: number;
}

const PAGE_READBACK = `/*devicelab:network*/(() => {
  const n = performance.getEntriesByType('navigation')[0];
  const c = navigator.connection;
  return {
    timing: n ? { requestStart: n.requestStart, responseStart: n.responseStart, responseEnd: n.responseEnd,
      encodedBodySize: n.encodedBodySize } : null,
    connection: c ? { effectiveType: c.effectiveType, rtt: c.rtt, downlink: c.downlink } : null,
    onLine: navigator.onLine,
    isSecureContext: self.isSecureContext,
  };
})()`;

/**
 * One top-level navigation of a page target the session opened (its init commands, the shaping included, already
 * applied), observed over CDP: the document response or failure, then what the page reports.
 */
export async function observeNavigation(
  cdp: CdpClient,
  sessionId: string,
  url: string,
  timeoutMs: number,
): Promise<NetworkObservation> {
  const base: NetworkObservation = {
    url,
    ok: false,
    netError: null,
    status: null,
    protocol: null,
    tlsVersion: null,
    remoteIPAddress: null,
    remotePort: null,
    timing: null,
    connection: null,
    onLine: null,
    isSecureContext: null,
  };
  const responses = new Map<string, Record<string, unknown>>();
  const failures = new Map<string, string>();
  let loaded: () => void = () => undefined;
  const loadEvent = new Promise<void>((resolve) => {
    loaded = resolve;
  });
  const offs = [
    cdp.on('Network.responseReceived', (p, s) => {
      if (s === sessionId && p.type === 'Document') {
        responses.set(p.requestId as string, p.response as Record<string, unknown>);
      }
    }),
    cdp.on('Network.loadingFailed', (p, s) => {
      if (s === sessionId && p.type === 'Document') {
        failures.set(p.requestId as string, p.errorText as string);
        loaded();
      }
    }),
    cdp.on('Page.loadEventFired', (_p, s) => {
      if (s === sessionId) loaded();
    }),
  ];
  const strip = (t: string | undefined) => (t ? t.replace(/^net::/, '') : null);
  const page = async () =>
    cdp
      .send<{ result: { value?: Record<string, unknown> } }>(
        'Runtime.evaluate',
        { expression: PAGE_READBACK, returnByValue: true },
        sessionId,
      )
      .then((r) => r.result.value)
      .catch(() => undefined);
  try {
    await cdp.send('Network.enable', {}, sessionId);
    await cdp.send('Page.enable', {}, sessionId);
    const navigation = cdp.send<{ loaderId?: string; errorText?: string }>('Page.navigate', { url }, sessionId);
    navigation.catch(() => undefined);
    const nav = await Promise.race([navigation, new Promise<null>((r) => setTimeout(() => r(null), timeoutMs))]);
    if (nav === null) return { ...base, netError: 'TIMEOUT' };
    if (nav.errorText) {
      const v = await page();
      return { ...base, netError: strip(nav.errorText), onLine: (v?.onLine as boolean | undefined) ?? null };
    }
    const timedOut = await Promise.race([
      loadEvent.then(() => false),
      new Promise<boolean>((r) => setTimeout(() => r(true), timeoutMs)),
    ]);
    const requestId = nav.loaderId ?? '';
    const failure = failures.get(requestId);
    const response = responses.get(requestId);
    if (failure) return { ...base, netError: strip(failure) };
    if (!response) return { ...base, netError: timedOut ? 'TIMEOUT' : 'NO_RESPONSE' };
    const v = await page();
    const t = v?.timing as RawTiming | null | undefined;
    const span = (a: number, b: number) => (a > 0 && b >= a ? b - a : null);
    const sd = response.securityDetails as { protocol?: string } | undefined;
    return {
      ...base,
      ok: true,
      status: (response.status as number | undefined) ?? null,
      protocol: (response.protocol as string | undefined) ?? null,
      tlsVersion: sd?.protocol ?? null,
      remoteIPAddress: (response.remoteIPAddress as string | undefined)?.replace(/^\[|\]$/g, '') ?? null,
      remotePort: (response.remotePort as number | undefined) ?? null,
      timing: t
        ? {
            waitMs: span(t.requestStart, t.responseStart),
            downloadMs: span(t.responseStart, t.responseEnd),
            bodyBytes: t.encodedBodySize,
          }
        : null,
      connection: (v?.connection as NetworkObservation['connection'] | undefined) ?? null,
      onLine: (v?.onLine as boolean | undefined) ?? null,
      isSecureContext: (v?.isSecureContext as boolean | undefined) ?? null,
    };
  } finally {
    for (const off of offs) off();
  }
}

/**
 * Records the discriminating checks as `netlab` evidence and updates the entries (ADR 0010): a mismatch makes the
 * entry `approximate` (`readback-mismatch`, with the deviation); an entry expected `exact` becomes `exact` only when
 * every check for it matched. Entries that are already `unsupported` (a policy that was not written) keep that
 * status; the evidence is still cited.
 */
export function applyNetworkChecks(
  entries: Record<string, ReportEntry>,
  checks: readonly NetworkFieldCheck[],
  record: (subject: string, realm: string, expected: unknown, observed: unknown, match: boolean) => EvidenceRecord,
): void {
  const byField = new Map<string, NetworkFieldCheck[]>();
  for (const c of checks) {
    if (c.discriminating) byField.set(c.field, [...(byField.get(c.field) ?? []), c]);
  }
  for (const [field, cs] of byField) {
    const e = entries[field];
    if (!e) continue;
    for (const c of cs) {
      const r = record(field, 'page', { target: c.target, ...asObject(c.expected) }, c.observed, c.match);
      e.evidence = [...(e.evidence ?? []), r.id];
      e.realms = [...new Set([...(e.realms ?? []), ...r.realms])];
    }
    e.verifiedBy = [...new Set([...(e.verifiedBy ?? []), 'netlab' as const])];
    e.observed = cs.length === 1 ? cs[0]?.observed : cs.map((c) => ({ target: c.target, observed: c.observed }));
    if (e.status === 'unsupported') continue;
    const bad = cs.filter((c) => !c.match);
    if (bad.length > 0) {
      e.deviation = bad
        .map((c) => `${c.target}: observed ${JSON.stringify(c.observed)}, expected ${JSON.stringify(c.expected)}`)
        .join('; ');
      setStatus(e, 'approximate', { code: 'readback-mismatch' });
    } else if (e.expected === 'exact') setStatus(e, 'exact');
  }
}

const asObject = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : { outcome: v };
