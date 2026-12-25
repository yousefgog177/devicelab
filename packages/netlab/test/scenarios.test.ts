import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  builtinScenarios,
  createLabPki,
  type LabPki,
  type LabServer,
  probe,
  probeExpectation,
  type Scenario,
  startLabServer,
  validateScenario,
} from '../src/index.js';

let pki: LabPki;
beforeAll(() => {
  pki = createLabPki();
});
afterAll(() => pki?.dispose());

describe('scenario table', () => {
  it('has unique ids and valid scenarios', () => {
    const ids = builtinScenarios.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of builtinScenarios) expect(validateScenario(s), s.id).toEqual([]);
  });

  it('rejects malformed scenarios', () => {
    const bad: Scenario = {
      id: 'Bad Id',
      description: '',
      reference: '',
      server: {
        certNames: [],
        tls: { minVersion: 'TLSv1.3', maxVersion: 'TLSv1.2', alpn: [] },
        routes: [
          { path: 'x', status: 99 },
          { path: 'x', status: 200 },
        ],
      },
      expect: [],
    };
    expect(validateScenario(bad).length).toBeGreaterThanOrEqual(6);
  });
});

for (const scenario of builtinScenarios) {
  describe(`scenario ${scenario.id}`, () => {
    let server: LabServer;
    beforeAll(async () => {
      server = await startLabServer(scenario, pki);
    });
    afterAll(() => server?.close());

    for (const expectation of scenario.expect) {
      it(expectation.name, async () => {
        const before = server.connections.length;
        const result = await probeExpectation(server, expectation, pki);
        const { outcome } = expectation;
        if (outcome.ok) {
          expect(result).toMatchObject({ ok: true, status: outcome.status });
          if (!result.ok) return;
          expect(result.alpn).toBe(outcome.alpn);
          expect(result.tlsVersion).toBe(outcome.tlsVersion);
          if (outcome.body !== undefined) expect(result.body).toBe(outcome.body);
          if (outcome.headers) expect(result.headers).toMatchObject(outcome.headers);
          // The server logged the request with the same negotiated parameters.
          const logged = server.requests.at(-1);
          expect(logged).toMatchObject({
            scenario: scenario.id,
            path: expectation.path,
            status: outcome.status,
            sni: expectation.servername,
            alpn: outcome.alpn,
            tlsVersion: outcome.tlsVersion,
            httpVersion: outcome.alpn === 'h2' ? '2.0' : '1.1',
          });
          expect(logged?.cipher).toBe(result.cipher);
          expect(logged?.clientCert).toBe(expectation.clientCert === 'lab' ? 'client.lab.test' : null);
        } else {
          expect(result).toMatchObject({ ok: false, errorCode: outcome.errorCode });
          if (outcome.tlsAlert !== undefined) expect(result).toMatchObject({ tlsAlert: outcome.tlsAlert });
          if (outcome.serverSeesTlsError) {
            await waitFor(() => server.connections.length > before);
            // SNI is not known yet when the version check fails; the handshake error code is.
            expect(server.connections.at(-1)).toMatchObject({ ok: false });
            expect(server.connections.at(-1)?.error).toMatch(/^ERR_SSL_/);
          }
        }
      });
    }
  });
}

describe('lab server details', () => {
  it('serves an HTTP/1.1-only scenario with node:https and no h2', async () => {
    const h1only: Scenario = {
      id: 'h1-only',
      description: 'HTTP/1.1-only server',
      reference: 'plans/11 section 4.8',
      server: {
        certNames: ['h1.lab.test'],
        tls: { alpn: ['http/1.1'] },
        routes: [{ path: '/', status: 204 }],
      },
      expect: [],
    };
    const server = await startLabServer(h1only, pki);
    try {
      const r = await probe(server, {
        client: 'https',
        servername: 'h1.lab.test',
        path: '/',
        alpn: ['h2', 'http/1.1'],
        ca: pki.caCertPem,
      });
      expect(r).toMatchObject({ ok: true, status: 204, alpn: 'http/1.1' });
      const h2 = await probe(server, { client: 'http2', servername: 'h1.lab.test', path: '/', ca: pki.caCertPem });
      expect(h2.ok).toBe(false);
      expect(server.connections.some((c) => !c.ok)).toBe(true);
    } finally {
      await server.close();
    }
  });

  it('answers 404 for unknown paths and logs SNI and cipher', async () => {
    const server = await startLabServer(builtinScenarios[0] as Scenario, pki);
    try {
      const r = await probe(server, { client: 'https', servername: 't12.lab.test', path: '/nope', ca: pki.caCertPem });
      expect(r).toMatchObject({ ok: true, status: 404 });
      expect(server.connections[0]).toMatchObject({ ok: true, sni: 't12.lab.test', tlsVersion: 'TLSv1.2' });
      expect(server.connections[0]?.cipher).toMatch(/GCM|CHACHA20/);
    } finally {
      await server.close();
    }
  });
});

async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}
