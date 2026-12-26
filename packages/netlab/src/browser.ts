/**
 * Browser runs of the network lab scenarios (plans/11, network lab v1): each scenario's lab server is started on
 * 127.0.0.1, a Chromium-family browser is launched with per-launch switches only (see chromium.ts) and every browser
 * expectation is one top-level navigation in a fresh browser context, observed over CDP:
 * - the navigation outcome (`Page.navigate().errorText`, `Network.loadingFailed`), the HTTP status,
 * - the negotiated protocol (`Network.Response.protocol` and the page's `nextHopProtocol`),
 * - TLS version, key exchange, group and cipher (`Network.Response.securityDetails`),
 * - the certificate status bits Chromium's verifier computed (NetLog `CERT_VERIFIER_JOB`), which show every
 *   problem it found even when only the most serious one becomes the net error.
 * - resource timing of the committed document (TLS handshake, wait, download), for shaping expectations;
 * - what the lab server did meanwhile: failed handshakes, requests received and faults applied.
 * Expectations that need different switches (trust list, `--disable-http2`, TLS version bounds) get separate
 * launches; a launch never outlives its group. CDP throttling (`throttle`) is per navigation.
 */
import { createHash, X509Certificate } from 'node:crypto';
import type { BrowserExpectation, BrowserObservation, NavigationTiming } from './browser-expectations.js';
import { chromiumExpectations, compareBrowserObservation } from './browser-expectations.js';
import type { CdpPipe } from './cdp-pipe.js';
import { type BrowserSpec, type ChromiumLaunchOptions, launchChromium } from './chromium.js';
import { createLabPki, type LabPki } from './pki.js';
import type { LinkShape, Scenario } from './scenario.js';
import { startLabServer } from './server.js';

export interface BrowserExpectationResult {
  readonly scenario: string;
  readonly expectation: string;
  readonly pass: boolean;
  /** What did not match; empty when the expectation passed. */
  readonly problems: readonly string[];
  readonly expected: BrowserExpectation;
  readonly observed: BrowserObservation;
}

export interface BrowserScenarioResult {
  readonly scenario: string;
  readonly browser: string;
  /** `Browser.getVersion().product` of the launches (one value per distinct product). */
  readonly products: readonly string[];
  readonly results: readonly BrowserExpectationResult[];
}

export interface RunInBrowserOptions {
  /** Lab PKI to issue the server certificate from. Default: a new one, disposed afterwards. */
  readonly pki?: LabPki;
  /** Expectations to check. Default: `chromiumExpectations[scenario.id]`. */
  readonly expectations?: readonly BrowserExpectation[];
  /** Per-navigation timeout. Default 15 s. */
  readonly navigationTimeoutMs?: number;
}

/** Base64 SHA-256 of a certificate's SubjectPublicKeyInfo (RFC 7469 pin format), as Chromium's SPKI list wants. */
export function spkiHash(certPem: string): string {
  const der = new X509Certificate(certPem).publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('base64');
}

function launchKey(e: BrowserExpectation): string {
  return JSON.stringify([
    e.trust,
    e.switches?.disableHttp2 ?? false,
    e.switches?.sslVersionMin,
    e.switches?.sslVersionMax,
  ]);
}

export async function runScenarioInBrowser(
  scenario: Scenario,
  browser: BrowserSpec,
  options: RunInBrowserOptions = {},
): Promise<BrowserScenarioResult> {
  const expectations = options.expectations ?? chromiumExpectations[scenario.id] ?? [];
  const ownPki = options.pki === undefined;
  const pki = options.pki ?? createLabPki();
  const products = new Set<string>();
  const results: BrowserExpectationResult[] = [];
  try {
    const server = await startLabServer(scenario, pki);
    try {
      const groups = new Map<string, BrowserExpectation[]>();
      for (const e of expectations) {
        const key = launchKey(e);
        groups.set(key, [...(groups.get(key) ?? []), e]);
      }
      for (const group of groups.values()) {
        const first = group[0] as BrowserExpectation;
        // The run CA's own hash is always listed: lab servers never send the CA certificate, so it changes nothing
        // for them, but it keeps the switch active in every launch, so "untrusted" results are not an artefact of
        // the switch being absent.
        const spkiAllowlist = [spkiHash(pki.caCertPem)];
        if (first.trust === 'leaf-spki') spkiAllowlist.push(spkiHash(server.certificatePem));
        const launchOptions: ChromiumLaunchOptions = {
          spkiAllowlist,
          ...(first.switches?.disableHttp2 ? { disableHttp2: true } : {}),
          ...(first.switches?.sslVersionMin ? { sslVersionMin: first.switches.sslVersionMin } : {}),
          ...(first.switches?.sslVersionMax ? { sslVersionMax: first.switches.sslVersionMax } : {}),
        };
        const launched = await launchChromium(browser, launchOptions);
        products.add(launched.product);
        const observations: { e: BrowserExpectation; observed: BrowserObservation }[] = [];
        let netLog: string | null = null;
        try {
          for (const e of group) {
            const url = `https://${e.host}:${server.port}${e.path}`;
            const before = server.connections.length;
            const faultsBefore = server.faults.length;
            const requestsBefore = server.requests.length;
            const observed = await navigate(
              launched.cdp,
              url,
              e.timeoutMs ?? options.navigationTimeoutMs ?? 15_000,
              e.throttle ? { throttle: e.throttle } : {},
            );
            // The server logs a failed handshake when its socket closes, which can trail the browser's error.
            if (!observed.ok) await new Promise((r) => setTimeout(r, 300));
            const serverErrors = [
              ...new Set(server.connections.slice(before).flatMap((c) => (c.ok || !c.error ? [] : [c.error]))),
            ];
            observations.push({
              e,
              observed: {
                ...observed,
                serverErrors,
                serverFaults: server.faults.length - faultsBefore,
                serverRequests: server.requests.length - requestsBefore,
              },
            });
          }
        } finally {
          ({ netLog } = await launched.close());
        }
        const statuses = netLog ? certStatusesFromNetLog(netLog) : new Map<string, string[]>();
        for (const { e, observed } of observations) {
          const withStatus: BrowserObservation = { ...observed, certStatus: statuses.get(e.host) ?? null };
          const problems = compareBrowserObservation(e, withStatus);
          results.push({
            scenario: scenario.id,
            expectation: e.name,
            pass: problems.length === 0,
            problems,
            expected: e,
            observed: withStatus,
          });
        }
      }
    } finally {
      await server.close();
    }
  } finally {
    if (ownPki) pki.dispose();
  }
  return { scenario: scenario.id, browser: browser.name ?? 'chromium', products: [...products], results };
}

interface SecurityDetails {
  protocol?: string;
  keyExchange?: string;
  keyExchangeGroup?: string;
  cipher?: string;
  mac?: string;
  subjectName?: string;
  sanList?: string[];
  issuer?: string;
}

interface ResponseInfo {
  status: number;
  protocol?: string;
  securityDetails?: SecurityDetails;
}

const stripNet = (text: string | undefined | null): string | null => (text ? text.replace(/^net::/, '') : null);

interface RawTiming {
  startTime: number;
  connectStart: number;
  connectEnd: number;
  secureConnectionStart: number;
  requestStart: number;
  responseStart: number;
  responseEnd: number;
  encodedBodySize: number;
}

/** Derives the expectation's timing figures from a navigation entry. */
export function navigationTiming(raw: RawTiming | null | undefined): NavigationTiming | null {
  if (!raw) return null;
  const span = (a: number, b: number) => (a > 0 && b >= a ? b - a : null);
  const downloadMs = span(raw.responseStart, raw.responseEnd);
  return {
    connectMs: span(raw.connectStart, raw.connectEnd),
    tlsMs: span(raw.secureConnectionStart, raw.connectEnd),
    waitMs: span(raw.requestStart, raw.responseStart),
    downloadMs,
    downloadKbps: downloadMs ? (raw.encodedBodySize * 8) / downloadMs : null,
    totalMs: raw.responseEnd > 0 ? raw.responseEnd - raw.startTime : null,
    bodyBytes: raw.encodedBodySize,
  };
}

export interface NavigateOptions {
  /** CDP `Network.emulateNetworkConditions` for this navigation (latency = rttMs, throughput from the rates). */
  readonly throttle?: LinkShape;
}

/** One top-level navigation in a fresh browser context (own cookie jar and socket pools). */
export async function navigate(
  cdp: CdpPipe,
  url: string,
  timeoutMs: number,
  options: NavigateOptions = {},
): Promise<BrowserObservation> {
  const started = Date.now();
  const { browserContextId } = await cdp.send<{ browserContextId: string }>('Target.createBrowserContext', {});
  const offs: (() => void)[] = [];
  try {
    const { targetId } = await cdp.send<{ targetId: string }>('Target.createTarget', {
      url: 'about:blank',
      browserContextId,
    });
    const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Network.enable', {}, sessionId);
    await cdp.send('Page.enable', {}, sessionId);
    if (options.throttle) {
      const rate = (kbps: number | undefined) => (kbps ? (kbps * 1000) / 8 : -1);
      await cdp.send(
        'Network.emulateNetworkConditions',
        {
          offline: false,
          latency: options.throttle.rttMs ?? 0,
          downloadThroughput: rate(options.throttle.downKbps),
          uploadThroughput: rate(options.throttle.upKbps),
        },
        sessionId,
      );
    }

    const responses = new Map<string, ResponseInfo>();
    const failures = new Map<string, string>();
    const finished = new Set<string>();
    let loaded: () => void = () => undefined;
    const loadEvent = new Promise<void>((resolve) => {
      loaded = resolve;
    });
    let ended: () => void = () => undefined;
    const documentEnded = new Promise<void>((resolve) => {
      ended = resolve;
    });
    offs.push(
      cdp.on('Network.responseReceived', (p, s) => {
        if (s !== sessionId || p.type !== 'Document') return;
        responses.set(p.requestId as string, p.response as ResponseInfo);
      }),
      cdp.on('Network.loadingFailed', (p, s) => {
        if (s !== sessionId || p.type !== 'Document') return;
        failures.set(p.requestId as string, p.errorText as string);
        // A document that fails after it committed (a reset or truncated body) may never fire its load event.
        loaded();
        ended();
      }),
      cdp.on('Network.loadingFinished', (p, s) => {
        if (s !== sessionId) return;
        finished.add(p.requestId as string);
        if (responses.has(p.requestId as string)) ended();
      }),
      cdp.on('Page.loadEventFired', (_p, s) => {
        if (s === sessionId) loaded();
      }),
    );

    const deadline = Date.now() + timeoutMs;
    const navigation = cdp.send<{ loaderId?: string; errorText?: string }>('Page.navigate', { url }, sessionId);
    // Page.navigate answers once the response head arrives or the navigation fails; a server that never answers
    // would hold it, so it races the timeout like the load event does.
    navigation.catch(() => undefined);
    const nav = await Promise.race([navigation, new Promise<null>((r) => setTimeout(() => r(null), timeoutMs))]);
    const base: BrowserObservation = {
      url,
      ok: false,
      netError: null,
      status: null,
      protocol: null,
      nextHopProtocol: null,
      tlsVersion: null,
      keyExchange: null,
      keyExchangeGroup: null,
      cipher: null,
      subjectName: null,
      sanList: null,
      body: null,
      certStatus: null,
      serverErrors: [],
      serverFaults: 0,
      serverRequests: 0,
      timing: null,
      durationMs: 0,
    };
    if (nav === null) return { ...base, netError: 'TIMEOUT', durationMs: Date.now() - started };
    if (nav.errorText) {
      return { ...base, netError: stripNet(nav.errorText), durationMs: Date.now() - started };
    }
    const timedOut = await Promise.race([
      loadEvent.then(() => false),
      new Promise<boolean>((r) => setTimeout(() => r(true), Math.max(0, deadline - Date.now()))),
    ]);
    const requestId = nav.loaderId ?? '';
    // The load event can come before the document request's own end (loadingFinished or loadingFailed); wait for it
    // briefly so that a late failure is not missed.
    if (!timedOut && !finished.has(requestId) && !failures.has(requestId)) {
      await Promise.race([
        documentEnded,
        new Promise((r) => setTimeout(r, Math.min(2000, Math.max(0, deadline - Date.now())))),
      ]);
    }
    const failure = failures.get(requestId);
    const response = responses.get(requestId);
    if (failure) return { ...base, netError: stripNet(failure), durationMs: Date.now() - started };
    if (timedOut && !response) return { ...base, netError: 'TIMEOUT', durationMs: Date.now() - started };
    const page = await cdp
      .send<{ result: { value?: { nextHopProtocol: string | null; body: string | null; timing: RawTiming | null } } }>(
        'Runtime.evaluate',
        {
          // The body is capped: shaping routes serve hundreds of KiB.
          expression: `(() => { const n = performance.getEntriesByType('navigation')[0];
            return { nextHopProtocol: n?.nextHopProtocol ?? null,
              body: document.body ? document.body.innerText.slice(0, 4096) : null,
              timing: n ? { startTime: n.startTime, connectStart: n.connectStart, connectEnd: n.connectEnd,
                secureConnectionStart: n.secureConnectionStart, requestStart: n.requestStart,
                responseStart: n.responseStart, responseEnd: n.responseEnd, encodedBodySize: n.encodedBodySize } : null }; })()`,
          returnByValue: true,
        },
        sessionId,
      )
      .then((r) => r.result.value)
      .catch(() => undefined);
    const sd = response?.securityDetails;
    return {
      ...base,
      ok: response !== undefined,
      status: response?.status ?? null,
      protocol: response?.protocol ?? null,
      nextHopProtocol: page?.nextHopProtocol ?? null,
      tlsVersion: sd?.protocol ?? null,
      keyExchange: sd?.keyExchange ?? null,
      keyExchangeGroup: sd?.keyExchangeGroup ?? null,
      cipher: sd?.cipher ?? null,
      subjectName: sd?.subjectName ?? null,
      sanList: sd?.sanList ?? null,
      body: page?.body ?? null,
      timing: navigationTiming(page?.timing),
      durationMs: Date.now() - started,
    };
  } finally {
    for (const off of offs) off();
    await cdp.send('Target.disposeBrowserContext', { browserContextId }).catch(() => undefined);
  }
}

interface NetLogEvent {
  type: number;
  phase?: number;
  source?: { id: number; type: number };
  params?: Record<string, unknown>;
}

/**
 * Reads the certificate status flags of the last certificate verification per host in a NetLog (the
 * `CERT_VERIFIER_JOB` events carry the host name but not the port).
 * The file may lack its closing brackets when the browser was killed; such a log is repaired before parsing.
 */
export function certStatusesFromNetLog(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let log: { constants?: Record<string, unknown>; events?: NetLogEvent[] };
  try {
    log = JSON.parse(text);
  } catch {
    try {
      log = JSON.parse(`${text.replace(/,\s*$/, '')}]}`);
    } catch {
      return out;
    }
  }
  const constants = log.constants ?? {};
  const eventTypes = (constants.logEventTypes ?? {}) as Record<string, number>;
  const flags = (constants.certStatusFlag ?? {}) as Record<string, number>;
  const jobType = eventTypes.CERT_VERIFIER_JOB;
  if (jobType === undefined) return out;
  const hostBySource = new Map<number, string>();
  for (const event of log.events ?? []) {
    if (event.type !== jobType || !event.source) continue;
    const params = event.params ?? {};
    if (typeof params.host === 'string') hostBySource.set(event.source.id, params.host);
    if (typeof params.cert_status === 'number') {
      const host = hostBySource.get(event.source.id);
      if (!host) continue;
      const bits = params.cert_status;
      const names = Object.entries(flags)
        .filter(([, bit]) => bit !== 0 && (bits & bit) === bit)
        .map(([name]) => name)
        .sort();
      out.set(host, names);
    }
  }
  return out;
}
