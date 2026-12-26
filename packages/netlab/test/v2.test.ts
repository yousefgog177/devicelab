/**
 * Network lab v2 building blocks: fault helpers, scenario validation of faults and shaping, the shaping proxy's link
 * model measured on loopback, scenario packs, and the browser-side timing and fault checks. The scenarios themselves
 * run against node clients in scenarios.test.ts and against Edge in e2e-browser.test.ts.
 */
import { createServer, connect as netConnect, type Server, type Socket } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  type BrowserExpectation,
  type BrowserObservation,
  builtinScenarios,
  chromiumExpectations,
  compareBrowserObservation,
  compareProbeResult,
  createLabPki,
  faultApplies,
  faultScenarios,
  type LabPki,
  modelTransferMs,
  navigationTiming,
  outOfRange,
  packScenarios,
  probe,
  routeBody,
  type Scenario,
  type ScenarioExpectation,
  type ShapingProxy,
  scenarioPacks,
  shapingScenarios,
  startLabServer,
  startShapingProxy,
  tlsAlertRecord,
  validateScenario,
} from '../src/index.js';

const base = (over: Partial<Scenario['server']>): Scenario => ({
  id: 'v2-test',
  description: 'test',
  reference: 'test',
  server: { certNames: ['v2.lab.test'], tls: { alpn: ['h2', 'http/1.1'] }, routes: [], ...over },
  expect: [],
});

describe('fault helpers', () => {
  it('builds a plaintext fatal alert record', () => {
    expect([...tlsAlertRecord(112)]).toEqual([21, 3, 3, 0, 2, 2, 112]);
    expect([...tlsAlertRecord(40)].at(-1)).toBe(40);
  });

  it('serves filler of the exact size, or the body', () => {
    expect(routeBody({ bodyBytes: 100_000 }).length).toBe(100_000);
    expect(routeBody({ bodyBytes: 0 }).length).toBe(0);
    expect(routeBody({ bodyBytes: 10 }).toString()).toBe('netlab fil');
    expect(routeBody({ body: 'é' }).length).toBe(2);
    expect(routeBody({}).length).toBe(0);
  });

  it('applies HTTP/1.1 faults to HTTP/1.1 requests and HTTP/2 faults to HTTP/2 requests only', () => {
    expect(faultApplies({ kind: 'stall' }, '1.1')).toBe(true);
    expect(faultApplies({ kind: 'stall' }, '2.0')).toBe(false);
    expect(faultApplies({ kind: 'h2-goaway', errorCode: 'NO_ERROR' }, '2.0')).toBe(true);
    expect(faultApplies({ kind: 'h2-goaway', errorCode: 'NO_ERROR' }, '1.1')).toBe(false);
  });
});

describe('scenario validation (faults and shaping)', () => {
  it('accepts every built-in fault and shaping scenario', () => {
    for (const s of [...faultScenarios, ...shapingScenarios]) expect(validateScenario(s), s.id).toEqual([]);
  });

  it('rejects faults the server cannot speak, oversized afterBytes and bad alerts', () => {
    const h2only = base({
      tls: { alpn: ['h2'] },
      routes: [{ path: '/a', status: 200, body: 'x', fault: { kind: 'stall' } }],
    });
    expect(validateScenario(h2only).join()).toMatch(/HTTP\/1\.1 fault/);
    const h1only = base({
      tls: { alpn: ['http/1.1'] },
      routes: [{ path: '/a', status: 200, fault: { kind: 'h2-rst-stream', errorCode: 'CANCEL' } }],
    });
    expect(validateScenario(h1only).join()).toMatch(/HTTP\/2 fault/);
    const noAlpn = base({ tls: { alpn: [] }, routes: [{ path: '/a', status: 200, fault: { kind: 'stall' } }] });
    expect(validateScenario(noAlpn)).toEqual([]);
    const tooFar = base({
      routes: [
        {
          path: '/a',
          status: 200,
          bodyBytes: 100,
          fault: { kind: 'truncated-body', framing: 'chunked', afterBytes: 100 },
        },
      ],
    });
    expect(validateScenario(tooFar).join()).toMatch(/afterBytes must be below the body length 100/);
    expect(validateScenario(base({ handshakeFault: { kind: 'alert', alert: 300 } })).join()).toMatch(/not a byte/);
    expect(validateScenario(base({ routes: [{ path: '/a', status: 200, bodyBytes: -1 }] })).join()).toMatch(
      /bodyBytes/,
    );
  });

  it('rejects impossible links', () => {
    expect(validateScenario(base({ shaping: { downKbps: 0 } })).join()).toMatch(/above 0/);
    expect(validateScenario(base({ shaping: { rttMs: -5 } })).join()).toMatch(/rttMs/);
    expect(validateScenario(base({ shaping: { stall: { everyBytes: 0, ms: 10 } } })).join()).toMatch(/stall/);
    expect(validateScenario(base({ shaping: { rttMs: 10, downKbps: 1, upKbps: 1 } }))).toEqual([]);
  });
});

/** A TCP server that answers each 1-byte ping with one byte, or with `bulk` bytes for a 'B'. */
function startBulkServer(bulk: number): Promise<{ server: Server; port: number; sockets: Set<Socket> }> {
  const sockets = new Set<Socket>();
  const server = createServer((s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
    s.on('error', () => undefined);
    s.on('data', (d) => {
      for (const c of d.toString()) {
        if (c === 'B') s.write(Buffer.alloc(bulk, 0x61));
        else if (c === 'E') s.end();
        else if (c === 'R') s.resetAndDestroy();
        else s.write(c);
      }
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({ server, port: typeof address === 'object' && address ? address.port : 0, sockets });
    }),
  );
}

function client(port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = netConnect({ host: '127.0.0.1', port, noDelay: true }, () => resolve(s));
    s.once('error', reject);
  });
}

/** Sends one byte and resolves with the time until `bytes` bytes came back. */
function exchange(s: Socket, send: string, bytes: number): Promise<number> {
  return new Promise((resolve) => {
    const started = performance.now();
    let got = 0;
    const onData = (d: Buffer) => {
      got += d.length;
      if (got >= bytes) {
        s.off('data', onData);
        resolve(performance.now() - started);
      }
    };
    s.on('data', onData);
    s.write(send);
  });
}

describe('shaping proxy', () => {
  let bulk: Awaited<ReturnType<typeof startBulkServer>>;
  let proxies: ShapingProxy[] = [];
  const BULK = 200_000;
  beforeAll(async () => {
    bulk = await startBulkServer(BULK);
  });
  afterEach(async () => {
    for (const p of proxies) await p.close();
    proxies = [];
  });
  afterAll(async () => {
    for (const s of bulk.sockets) s.destroy();
    await new Promise((r) => bulk.server.close(r));
  });
  const start = async (shape: Parameters<typeof startShapingProxy>[1]) => {
    const p = await startShapingProxy({ host: '127.0.0.1', port: bulk.port }, shape);
    proxies.push(p);
    return p;
  };

  it('adds the round-trip time to a ping, within a timer tolerance', async () => {
    const p = await start({ rttMs: 120 });
    const s = await client(p.port);
    try {
      const times: number[] = [];
      for (let i = 0; i < 3; i++) times.push(await exchange(s, 'x', 1));
      for (const t of times) {
        expect(t).toBeGreaterThanOrEqual(118);
        expect(t).toBeLessThan(170);
      }
      expect(p.stats.connections).toBe(1);
      expect(p.stats.bytesUp).toBe(3);
      expect(p.stats.bytesDown).toBe(3);
    } finally {
      s.destroy();
    }
  });

  it('limits the downstream rate to within 10% of the model', async () => {
    const shape = { downKbps: 4000 };
    const p = await start(shape);
    const s = await client(p.port);
    try {
      const t = await exchange(s, 'B', BULK);
      const model = modelTransferMs(shape, BULK);
      expect(model).toBe(400);
      expect(t).toBeGreaterThanOrEqual(model * 0.97);
      expect(t).toBeLessThan(model * 1.1);
    } finally {
      s.destroy();
    }
  });

  it('applies one stall per everyBytes downstream and counts them', async () => {
    const shape = { stall: { everyBytes: 50_000, ms: 100 } };
    const p = await start(shape);
    const s = await client(p.port);
    try {
      const t = await exchange(s, 'B', BULK);
      expect(p.stats.stalls).toBe(4);
      expect(modelTransferMs(shape, BULK)).toBe(400);
      // The fourth stall falls on the last byte, so the client waits for all four.
      expect(t).toBeGreaterThanOrEqual(395);
      expect(t).toBeLessThan(520);
    } finally {
      s.destroy();
    }
  });

  it('carries a clean end through the link and turns a reset into a reset', async () => {
    const p = await start({ rttMs: 40 });
    const ended = await client(p.port);
    const endTime = await new Promise<number>((resolve) => {
      const started = performance.now();
      ended.on('end', () => resolve(performance.now() - started));
      ended.resume();
      ended.write('E');
    });
    expect(endTime).toBeGreaterThanOrEqual(38);
    ended.destroy();
    const reset = await client(p.port);
    const error = await new Promise<NodeJS.ErrnoException>((resolve) => {
      reset.on('error', resolve);
      reset.write('R');
    });
    expect(error.code).toBe('ECONNRESET');
  });
});

describe('lab server with faults and shaping', () => {
  let pki: LabPki;
  beforeAll(() => {
    pki = createLabPki();
  });
  afterAll(() => pki?.dispose());

  it('logs handshake faults and never reaches TLS', async () => {
    const server = await startLabServer(base({ handshakeFault: { kind: 'alert', alert: 40 } }), pki);
    try {
      const r = await probe(server, { client: 'https', servername: 'v2.lab.test', path: '/', ca: pki.caCertPem });
      expect(r).toMatchObject({ ok: false, tlsAlert: 40 });
      expect(server.faults).toEqual([expect.objectContaining({ kind: 'handshake-alert', path: null })]);
      expect(server.connections).toEqual([]);
      expect(server.link).toBeNull();
      expect(server.port).toBe(server.originPort);
    } finally {
      await server.close();
    }
  });

  it('puts the shaping proxy in front when the scenario has a link', async () => {
    const scenario = base({
      routes: [{ path: '/', status: 200, body: 'ok\n' }],
      shaping: { rttMs: 100 },
    });
    const server = await startLabServer(scenario, pki);
    try {
      expect(server.port).not.toBe(server.originPort);
      const r = await probe(server, { client: 'https', servername: 'v2.lab.test', path: '/', ca: pki.caCertPem });
      expect(r).toMatchObject({ ok: true, status: 200 });
      // TLS 1.3: one RTT of handshake and one of request and response.
      expect(r.durationMs).toBeGreaterThanOrEqual(195);
      expect(server.link?.stats.connections).toBe(1);
      const direct = await probe(
        { host: '127.0.0.1', port: server.originPort },
        { client: 'https', servername: 'v2.lab.test', path: '/', ca: pki.caCertPem },
      );
      expect(direct.durationMs).toBeLessThan(150);
    } finally {
      await server.close();
    }
  });
});

describe('node comparison', () => {
  const e: ScenarioExpectation = {
    name: 'e',
    client: 'https',
    servername: 'a.lab.test',
    path: '/',
    durationMs: { min: 100, max: 200 },
    outcome: { ok: false, errorCode: 'ECONNRESET' },
  };
  const failed = { ok: false, errorCode: 'ECONNRESET', tlsAlert: null, message: 'x', durationMs: 150 } as const;

  it('checks the error and the duration range', () => {
    expect(compareProbeResult(e, failed)).toEqual([]);
    expect(compareProbeResult(e, { ...failed, durationMs: 50 })).toEqual(['duration ms 50, expected >= 100']);
    expect(compareProbeResult(e, { ...failed, errorCode: 'EPROTO' })).toEqual(['error EPROTO, expected ECONNRESET']);
    expect(outOfRange('x', null, { min: 1 })).toEqual(['x not measured']);
    expect(outOfRange('x', 5, undefined)).toEqual([]);
  });
});

describe('scenario packs', () => {
  it('name only built-in scenarios, without duplicates, and cover every scenario', () => {
    const ids = new Set(builtinScenarios.map((s) => s.id));
    const covered = new Set<string>();
    for (const pack of scenarioPacks) {
      expect(pack.id).toMatch(/^[a-z0-9][a-z0-9-]*$/);
      expect(new Set(pack.scenarios).size, pack.id).toBe(pack.scenarios.length);
      for (const s of pack.scenarios) {
        expect(ids.has(s), `${pack.id}: ${s}`).toBe(true);
        if (pack.id !== 'all') covered.add(s);
      }
      expect(packScenarios(pack.id)?.map((s) => s.id)).toEqual(pack.scenarios);
    }
    expect([...ids].filter((id) => !covered.has(id))).toEqual([]);
    expect(packScenarios('all')).toHaveLength(builtinScenarios.length);
    expect(packScenarios('nope')).toBeUndefined();
  });

  it('group faults and shaping by prefix', () => {
    expect(packScenarios('faults')?.map((s) => s.id)).toEqual(faultScenarios.map((s) => s.id));
    expect(packScenarios('shaping')?.map((s) => s.id)).toEqual(shapingScenarios.map((s) => s.id));
  });
});

const observation = (over: Partial<BrowserObservation>): BrowserObservation => ({
  url: 'https://a.lab.test:1/',
  ok: true,
  netError: null,
  status: 200,
  protocol: 'h2',
  nextHopProtocol: 'h2',
  tlsVersion: 'TLS 1.3',
  keyExchange: '',
  keyExchangeGroup: 'X25519',
  cipher: 'AES_128_GCM',
  subjectName: null,
  sanList: null,
  body: null,
  certStatus: null,
  serverErrors: [],
  serverFaults: 0,
  serverRequests: 1,
  timing: null,
  durationMs: 1,
  ...over,
});

describe('browser timing and fault checks', () => {
  it('derive timing figures from a navigation entry', () => {
    const t = navigationTiming({
      startTime: 0,
      connectStart: 10,
      connectEnd: 230,
      secureConnectionStart: 20,
      requestStart: 231,
      responseStart: 440,
      responseEnd: 940,
      encodedBodySize: 250_000,
    });
    expect(t).toEqual({
      connectMs: 220,
      tlsMs: 210,
      waitMs: 209,
      downloadMs: 500,
      downloadKbps: 4000,
      totalMs: 940,
      bodyBytes: 250_000,
    });
    // A reused or preconnected socket reports zero connect times; zero spans are not measurements.
    expect(
      navigationTiming({
        startTime: 0,
        connectStart: 0,
        connectEnd: 0,
        secureConnectionStart: 0,
        requestStart: 5,
        responseStart: 6,
        responseEnd: 6,
        encodedBodySize: 0,
      })?.tlsMs,
    ).toBeNull();
    expect(navigationTiming(null)).toBeNull();
  });

  it('check timing ranges and the number of faults the server applied', () => {
    const e: BrowserExpectation = {
      name: 'shaped',
      host: 'a.lab.test',
      path: '/',
      trust: 'leaf-spki',
      serverFaults: { max: 0 },
      outcome: {
        ok: true,
        status: 200,
        protocol: 'h2',
        tlsVersion: 'TLS 1.3',
        timing: { tlsMs: { min: 190, max: 300 }, downloadKbps: { min: 3400, max: 4600 } },
      },
      reference: 'test',
    };
    const timing = {
      connectMs: 225,
      tlsMs: 225,
      waitMs: 264,
      downloadMs: 487,
      downloadKbps: 4305,
      totalMs: 979,
      bodyBytes: 262_144,
    };
    expect(compareBrowserObservation(e, observation({ timing }))).toEqual([]);
    expect(compareBrowserObservation(e, observation({ timing: { ...timing, tlsMs: 1 } }))).toEqual([
      'tls ms 1, expected >= 190',
    ]);
    expect(compareBrowserObservation(e, observation({ timing: null }))).toEqual([
      'tls ms not measured',
      'download kbit/s not measured',
    ]);
    expect(compareBrowserObservation(e, observation({ timing, serverFaults: 2 }))).toEqual([
      'server faults 2, expected <= 0',
    ]);
  });

  it('give every fault and shaping scenario a cited Chromium expectation', () => {
    for (const s of [...faultScenarios, ...shapingScenarios]) {
      const list = chromiumExpectations[s.id] ?? [];
      expect(list.length, s.id).toBeGreaterThan(0);
      for (const e of list) {
        expect(e.trust, e.name).toBe('leaf-spki');
        expect(e.reference.length, e.name).toBeGreaterThan(20);
        if (!e.outcome.ok && e.outcome.netError !== 'TIMEOUT') expect(e.reference, e.name).toMatch(/net-errors\.json/);
      }
    }
    const throttled = Object.values(chromiumExpectations)
      .flat()
      .filter((e) => e.throttle);
    expect(throttled.map((e) => e.host)).toEqual(['throttle.lab.test']);
  });
});
