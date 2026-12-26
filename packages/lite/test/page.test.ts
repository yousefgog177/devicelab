import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLiteSession, type LiteSession } from '../src/index.js';
import { targetProfile } from './fixtures.js';

let session: LiteSession;
let server: Server;
let base: string;
const requests: { url: string; headers: IncomingHttpHeaders }[] = [];

beforeAll(async () => {
  session = await createLiteSession(await targetProfile());
  server = createServer((req, res) => {
    requests.push({ url: req.url ?? '', headers: req.headers });
    if (req.url === '/app.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      res.end('window.fromScript = navigator.hardwareConcurrency;');
      return;
    }
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/page' });
      res.end();
      return;
    }
    res.writeHead(req.url === '/missing' ? 404 : 200, {
      'content-type': 'text/html; charset=utf-8',
      'set-cookie': 'sid=abc; Path=/',
    });
    res.end('<!doctype html><title>t</title><script src="/app.js"></script><p id="p">served</p>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await session.close();
  await new Promise((r) => server.close(r));
});

describe('Page.goto and evaluate', () => {
  it('runs scripts of HTML content with the profile installed before parsing', async () => {
    const page = await session.newPage();
    expect(
      await page.goto('<script>window.seen = [navigator.platform, screen.width, devicePixelRatio]</script>'),
    ).toBeNull();
    expect(await page.evaluate(() => (window as unknown as { seen: unknown }).seen)).toEqual(['Win32', 2048, 1.25]);
    expect(page.url()).toBe('about:blank');
    await page.close();
  });

  it('passes an argument in and copies the result out', async () => {
    const page = session.page;
    const r = await page.evaluate(
      (a: { n: number; list: string[] }) => ({ doubled: a.n * 2, list: a.list.concat('z') }),
      {
        n: 21,
        list: ['x'],
      },
    );
    expect(r).toEqual({ doubled: 42, list: ['x', 'z'] });
    expect(Array.isArray(r.list) && Object.getPrototypeOf(r.list) === Array.prototype).toBe(true);
    expect(await page.evaluate(async () => new Promise((res) => setTimeout(() => res('later'), 5)))).toBe('later');
    expect(await page.evaluate('() => 1 + 1')).toBe(2);
    await expect(
      page.evaluate(() => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
  });

  it('loads a URL over the node transport with the profile User-Agent and Accept-Language', async () => {
    const page = await session.newPage();
    requests.length = 0;
    const res = await page.goto(`${base}/redirect`);
    expect(res).toMatchObject({ url: `${base}/page`, status: 200, ok: true });
    // The external script is a subresource loaded by jsdom.
    await new Promise<void>((resolve) => {
      if (page.document.readyState === 'complete') resolve();
      else page.window.addEventListener('load', () => resolve());
    });
    expect(
      await page.evaluate(() => [
        document.getElementById('p')?.textContent,
        (window as unknown as { fromScript: number }).fromScript,
      ]),
    ).toEqual(['served', 16]);
    const doc = requests.find((r) => r.url === '/page');
    const script = requests.find((r) => r.url === '/app.js');
    for (const r of [doc, script]) {
      expect(r?.headers['user-agent']).toBe(session.platform.navigator.userAgent);
      expect(r?.headers['accept-language']).toBe('en-US,en;q=0.9');
    }
    expect(await page.evaluate(() => document.cookie)).toBe('sid=abc');
    expect(page.secureContext).toBe(true); // 127.0.0.1 is potentially trustworthy
    expect((await page.goto(`${base}/missing`))?.status).toBe(404);
    await page.close();
  });

  it('loads data: and file: URLs', async () => {
    const page = await session.newPage();
    await page.goto(`data:text/html,${encodeURIComponent('<p id="d">data</p>')}`);
    expect(await page.evaluate(() => [document.getElementById('d')?.textContent, isSecureContext])).toEqual([
      'data',
      false,
    ]);
    const dir = mkdtempSync(path.join(tmpdir(), 'devicelab-lite-'));
    try {
      const file = path.join(dir, 'page.html');
      writeFileSync(file, '<p id="f">file</p><script>window.cores = navigator.hardwareConcurrency</script>');
      await page.goto(pathToFileURL(file).href);
      expect(
        await page.evaluate(() => [
          document.getElementById('f')?.textContent,
          (window as unknown as { cores: number }).cores,
        ]),
      ).toEqual(['file', 16]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    await page.close();
  });

  it('collects console output and script errors instead of printing them', async () => {
    const page = await session.newPage();
    await page.goto('<script>console.log("hello", 1); console.warn("careful"); throw new Error("page error")</script>');
    expect(page.console).toEqual(
      expect.arrayContaining([
        { type: 'log', text: 'hello 1' },
        { type: 'warn', text: 'careful' },
        expect.objectContaining({ type: 'jsdomError' }),
      ]),
    );
    await page.close();
  });

  it('closes pages and the session', async () => {
    const s = await createLiteSession(await targetProfile());
    const page = await s.newPage();
    expect(s.pages()).toHaveLength(2);
    await page.close();
    expect(page.closed).toBe(true);
    expect(s.pages()).toHaveLength(1);
    await expect(page.evaluate(() => 1)).rejects.toThrow('closed');
    const finalReport = await s.close();
    expect(finalReport.session.endedAt).toBeDefined();
    expect(s.pages()).toHaveLength(0);
    expect(s.report()).toBe(finalReport);
    await expect(s.newPage()).rejects.toThrow('closed');
  });
});
