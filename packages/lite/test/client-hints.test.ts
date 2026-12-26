import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ClientHintStore, clientHintValues, createLiteSession, type LiteSession, parseAcceptCh } from '../src/index.js';
import { targetProfile } from './fixtures.js';

let server: Server;
let base: string;
const seen: { path: string; headers: IncomingHttpHeaders }[] = [];
let session: LiteSession;

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push({ path: req.url ?? '', headers: req.headers });
    if (req.url?.startsWith('/app.js')) {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      res.end('window.loaded = true;');
      return;
    }
    if (req.url?.startsWith('/opt-in')) {
      res.writeHead(200, {
        'content-type': 'text/html',
        'accept-ch': 'Sec-CH-UA-Platform-Version, Sec-CH-UA-Arch, Sec-CH-UA-Full-Version-List, Viewport-Width',
      });
      res.end('<script src="/app.js?opt-in"></script>');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<script src="/app.js"></script>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  session = await createLiteSession(await targetProfile());
});
afterAll(async () => {
  await session.close();
  await new Promise<void>((r) => server.close(() => r()));
});

const settle = async (page: LiteSession['page']) => {
  for (let i = 0; i < 50 && !(page.window as unknown as { loaded?: boolean }).loaded; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('Sec-CH-UA request headers', () => {
  it('sends the low-entropy hints on navigations and subresources to trustworthy origins', async () => {
    seen.length = 0;
    await session.page.goto(`${base}/`);
    await settle(session.page);
    const d = session.platform.navigator.userAgentData;
    expect(d).toBeDefined();
    if (!d) return;
    const values = clientHintValues(d);
    const nav = seen.find((r) => r.path === '/');
    const sub = seen.find((r) => r.path === '/app.js');
    for (const r of [nav, sub]) {
      expect(r?.headers['sec-ch-ua']).toBe(values['sec-ch-ua']);
      expect(r?.headers['sec-ch-ua-mobile']).toBe('?0');
      expect(r?.headers['sec-ch-ua-platform']).toBe('"Windows"');
      expect(r?.headers['sec-ch-ua-arch']).toBeUndefined();
    }
    expect(nav?.headers['sec-ch-ua']).toContain('"Microsoft Edge";v="159"');
    // The brands header lists the same brands the page reads.
    const brands = await session.page.evaluate(() =>
      (
        navigator as unknown as { userAgentData: { brands: { brand: string; version: string }[] } }
      ).userAgentData.brands.map((b) => `"${b.brand}";v="${b.version}"`),
    );
    expect(nav?.headers['sec-ch-ua']).toBe(brands.join(', '));
    expect(session.report().entries['browser.userAgent']?.deviation).toContain('Sec-CH-UA* headers are sent');
  });

  it('adds the high-entropy hints an origin asked for with Accept-CH', async () => {
    seen.length = 0;
    await session.page.goto(`${base}/opt-in`);
    await settle(session.page);
    const sub = seen.find((r) => r.path === '/app.js?opt-in');
    expect(sub?.headers['sec-ch-ua-arch']).toBe('"x86"');
    expect(sub?.headers['sec-ch-ua-platform-version']).toBeDefined();
    seen.length = 0;
    await session.page.goto(`${base}/`);
    const nav = seen.find((r) => r.path === '/');
    expect(nav?.headers['sec-ch-ua-arch']).toBe('"x86"');
    // Edge 159 has no researched full-version list (as in full mode, the hint is omitted rather than invented).
    const d = session.platform.navigator.userAgentData;
    expect(nav?.headers['sec-ch-ua-full-version-list']).toBe(
      d ? clientHintValues(d)['sec-ch-ua-full-version-list'] : undefined,
    );
    expect(nav?.headers['sec-ch-ua-platform-version']).toBeDefined();
    expect(nav?.headers['sec-ch-ua-bitness']).toBeUndefined();
  });

  it('sends nothing to insecure origins and only first-party high-entropy hints', () => {
    const d = session.platform.navigator.userAgentData;
    if (!d) throw new Error('no userAgentData');
    const store = new ClientHintStore(d, []);
    expect(store.headersFor('http://example.test/')).toEqual({});
    store.accept('https://a.test/', 'Sec-CH-UA-Arch');
    store.accept('http://insecure.test/', 'Sec-CH-UA-Arch');
    expect(store.accepted('https://a.test')).toEqual(['sec-ch-ua-arch']);
    expect(store.accepted('http://insecure.test')).toEqual([]);
    expect(store.headersFor('https://a.test/x.js', 'https://a.test/')).toHaveProperty('sec-ch-ua-arch');
    expect(store.headersFor('https://a.test/x.js', 'https://b.test/')).not.toHaveProperty('sec-ch-ua-arch');
    expect(parseAcceptCh('Sec-CH-UA-Model, DPR,  sec-ch-ua-wow64')).toEqual(['sec-ch-ua-model', 'sec-ch-ua-wow64']);
  });
});
