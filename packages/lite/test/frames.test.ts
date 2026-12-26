import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLiteSession, type LiteSession } from '../src/index.js';
import { targetProfile } from './fixtures.js';

let session: LiteSession;
let server: Server;
let other: Server;
let base: string;
let otherBase: string;
const requests: { url: string; headers: IncomingHttpHeaders }[] = [];

const FRAME_PROBE = `<!doctype html><script>
  window.seen = {
    platform: navigator.platform,
    hc: navigator.hardwareConcurrency,
    screen: screen.width,
    dpr: devicePixelRatio,
    inner: [innerWidth, innerHeight],
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    lang: navigator.language,
    moveBefore: typeof document.moveBefore,
    fetch: typeof fetch,
    secure: isSecureContext,
  };
</script>`;

function listen(s: Server): Promise<string> {
  return new Promise((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));
}

beforeAll(async () => {
  session = await createLiteSession(await targetProfile());
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    requests.push({ url: req.url ?? '', headers: req.headers });
    if (req.url?.startsWith('/data')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(FRAME_PROBE);
  };
  server = createServer(handler);
  other = createServer(handler);
  base = await listen(server);
  // A different origin (localhost vs 127.0.0.1), also loopback and so a secure context.
  otherBase = (await listen(other)).replace('127.0.0.1', 'localhost');
});
afterAll(async () => {
  await session.close();
  await new Promise((r) => server.close(r));
  await new Promise((r) => other.close(r));
});

type Seen = Record<string, unknown>;

async function waitFor<T>(read: () => T | undefined, ms = 5000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = read();
    if (v !== undefined) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('iframe windows get the install', () => {
  it('installs about:blank iframes before their scripts run, with the frame viewport', async () => {
    const page = await session.newPage();
    await page.goto('<iframe id="f" width="640" height="360"></iframe>', { url: 'https://example.test/' });
    const seen = await page.evaluate(() => {
      const f = document.getElementById('f') as HTMLIFrameElement;
      const w = f.contentWindow as Window & typeof globalThis;
      // A script element in the frame: runs in the frame realm.
      const s = w.document.createElement('script');
      s.textContent =
        'window.r = [navigator.platform, navigator.hardwareConcurrency, screen.width, devicePixelRatio, innerWidth, innerHeight, matchMedia("(min-width: 600px)").matches, matchMedia("(min-width: 700px)").matches, typeof document.moveBefore, typeof fetch, isSecureContext, typeof navigator.userAgentData]';
      w.document.body.appendChild(s);
      return (w as unknown as { r: unknown }).r;
    });
    expect(seen).toEqual(['Win32', 16, 2048, 1.25, 640, 360, true, false, 'function', 'function', true, 'object']);
    await page.close();
  });

  it('installs frames loaded from a URL, same-origin and cross-origin, and sends client hints for them', async () => {
    const page = await session.newPage();
    await page.goto(`${base}/top`);
    requests.length = 0;
    await page.evaluate(
      (urls: string[]) => {
        for (const u of urls) {
          const f = document.createElement('iframe');
          f.src = u;
          document.body.appendChild(f);
        }
      },
      [`${base}/same`, `${otherBase}/cross`],
    );
    const frames = await waitFor(() => {
      const ws = [...page.document.querySelectorAll('iframe')].map(
        (f) => (f.contentWindow as unknown as { seen?: Seen } | null)?.seen,
      );
      return ws.every(Boolean) ? (ws as Seen[]) : undefined;
    });
    for (const seen of frames) {
      expect(seen).toMatchObject({
        platform: 'Win32',
        hc: 16,
        screen: 2048,
        dpr: 1.25,
        inner: [300, 150],
        zone: 'America/New_York',
        lang: 'en-US',
        moveBefore: 'function',
        fetch: 'function',
        secure: true,
      });
    }
    const frameRequests = requests.filter((r) => r.url === '/same' || r.url === '/cross');
    expect(frameRequests).toHaveLength(2);
    for (const r of frameRequests) {
      expect(r.headers['user-agent']).toMatch(/Edg\/159/);
      expect(r.headers['sec-ch-ua']).toMatch(/Microsoft Edge/);
      expect(r.headers['sec-ch-ua-platform']).toBe('"Windows"');
      expect(r.headers['accept-language']).toBe('en-US,en;q=0.9');
    }
    await page.close();
  });

  it("scopes a frame's fetch to its own origin", async () => {
    const page = await session.newPage();
    await page.goto(`${base}/top`);
    await page.evaluate((u: string) => {
      const f = document.createElement('iframe');
      f.src = u;
      document.body.appendChild(f);
    }, `${otherBase}/cross`);
    const fw = await waitFor(() => {
      const w = page.document.querySelector('iframe')?.contentWindow as (Window & { seen?: Seen }) | null | undefined;
      return w?.seen ? w : undefined;
    });
    const own = await (fw.fetch(`${otherBase}/data`) as Promise<Response>).then((r) => r.json());
    expect(own).toEqual({ ok: true });
    expect(fw.location.origin).toBe(new URL(otherBase).origin);
    await page.close();
  });

  it('installs nested frames and new frame windows after a src change, and frames of insecure pages are insecure', async () => {
    const page = await session.newPage();
    await page.goto('<iframe id="outer"></iframe>', { url: 'http://insecure.test/' });
    const r = await page.evaluate(() => {
      const outer = document.getElementById('outer') as HTMLIFrameElement;
      const ow = outer.contentWindow as Window & typeof globalThis;
      const inner = ow.document.createElement('iframe');
      ow.document.body.appendChild(inner);
      const iw = inner.contentWindow as Window & typeof globalThis;
      const first = iw;
      inner.src = 'about:blank#next';
      const second = inner.contentWindow as Window & typeof globalThis;
      return {
        nested: [iw.navigator.platform, iw.screen.width, iw.isSecureContext, 'deviceMemory' in iw.navigator],
        replaced: first !== second,
        second: [second.navigator.platform, second.navigator.hardwareConcurrency],
        top: [isSecureContext, 'deviceMemory' in navigator],
      };
    });
    expect(r).toEqual({
      nested: ['Win32', 2048, false, false],
      replaced: true,
      second: ['Win32', 16],
      top: [false, false],
    });
    await page.close();
  });

  it('shares the session clock with frames, so timers of all windows run in one order', async () => {
    const page = await session.newPage();
    session.clock.install({ now: Date.UTC(2026, 0, 15, 12) });
    try {
      await page.goto('<iframe id="f"></iframe>');
      await page.evaluate(() => {
        const w = (document.getElementById('f') as HTMLIFrameElement).contentWindow as Window & typeof globalThis;
        const log: string[] = [];
        (window as unknown as { log: string[] }).log = log;
        setTimeout(() => log.push(`top@${Date.now()}`), 20);
        w.setTimeout(() => log.push(`frame@${w.Date.now()}`), 10);
        w.setTimeout(() => log.push(`frame@${w.Date.now()}`), 30);
      });
      await session.clock.advance(50);
      const t = Date.UTC(2026, 0, 15, 12);
      expect(await page.evaluate(() => (window as unknown as { log: string[] }).log)).toEqual([
        `frame@${t + 10}`,
        `top@${t + 20}`,
        `frame@${t + 30}`,
      ]);
      // The frame's Date is in the profile zone too.
      expect(
        await page.evaluate(() => {
          const w = (document.getElementById('f') as HTMLIFrameElement).contentWindow as Window & typeof globalThis;
          return new w.Date(Date.UTC(2026, 0, 15, 12)).getTimezoneOffset();
        }),
      ).toBe(300);
    } finally {
      session.clock.uninstall();
      await page.close();
    }
  });

  it('detaches a removed frame from the session clock', async () => {
    const page = await session.newPage();
    session.clock.install({ now: 0 });
    try {
      await page.goto('<iframe id="f"></iframe>');
      await page.evaluate(() => {
        const f = document.getElementById('f') as HTMLIFrameElement;
        (f.contentWindow as Window).setTimeout(() => {}, 1000);
      });
      const before = session.clock.pending();
      await page.evaluate(() => document.getElementById('f')?.remove());
      expect(session.clock.pending()).toBe(before - 1);
    } finally {
      session.clock.uninstall();
      await page.close();
    }
  });

  it("makes a frame canvas's WebGL context in the frame realm, one per canvas whichever realm asks", async () => {
    const page = await session.newPage();
    await page.goto('<iframe id="f"></iframe>', { url: 'https://example.test/' });
    const r = await page.evaluate(() => {
      const w = (document.getElementById('f') as HTMLIFrameElement).contentWindow as Window & typeof globalThis;
      const c = w.document.createElement('canvas');
      const own = c.getContext('webgl') as WebGLRenderingContext;
      const viaTop = HTMLCanvasElement.prototype.getContext.call(c, 'webgl');
      const fresh = w.document.createElement('canvas');
      const topFirst = HTMLCanvasElement.prototype.getContext.call(fresh, 'webgl');
      return [
        own instanceof w.WebGLRenderingContext,
        own instanceof WebGLRenderingContext,
        viaTop === own,
        topFirst instanceof w.WebGLRenderingContext,
        own.getParameter(own.MAX_TEXTURE_SIZE),
      ];
    });
    expect(r).toEqual([true, false, true, true, 16384]);
    await page.close();
  });

  it('gates frame windows for the browser version', async () => {
    const page = await session.newPage();
    await page.goto('<iframe id="f"></iframe>', { url: 'https://example.test/' });
    const r = await page.evaluate(() => {
      const w = (document.getElementById('f') as HTMLIFrameElement).contentWindow as unknown as Record<string, unknown>;
      return {
        top: [typeof (window as unknown as Record<string, unknown>).DOMError, typeof window.open],
        frame: [typeof w.DOMError, typeof w.open, typeof (w.CSS as { supports?: unknown }).supports],
      };
    });
    expect(r.frame).toEqual(r.top.concat('function'));
    await page.close();
  });
});
