import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLiteSession, type LitePage, type LiteSession } from '../src/index.js';
import { parseOpenFeatures } from '../src/windows.js';
import { targetProfile } from './fixtures.js';

let session: LiteSession;
let server: Server;
let base: string;
const requests: { url: string; headers: IncomingHttpHeaders }[] = [];

beforeAll(async () => {
  session = await createLiteSession(await targetProfile());
  server = createServer((req, res) => {
    requests.push({ url: req.url ?? '', headers: req.headers });
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (req.url === '/child') {
      res.end(`<!doctype html><title>child</title><script>
        window.seen = [navigator.platform, navigator.hardwareConcurrency, opener === null ? 'no opener' : typeof opener];
        addEventListener('message', (e) => { window.got = [e.data, e.origin, e.source === opener]; });
        if (opener) opener.postMessage('hello from child', '*');
      </script>`);
      return;
    }
    if (req.url === '/second') {
      res.end('<!doctype html><title>second</title>');
      return;
    }
    res.end('<!doctype html><title>top</title>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await session.close();
  await new Promise((r) => server.close(r));
});

async function waitFor<T>(read: () => T | undefined, ms = 5000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = read();
    if (v !== undefined) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

type W = Window & typeof globalThis & Record<string, unknown>;

describe('window.open', () => {
  it('opens a new page of the session with the install; the handle stays valid across its navigation', async () => {
    const page = await session.newPage();
    await page.goto(`${base}/top`);
    const before = session.pages().length;
    requests.length = 0;
    const handle = page.window.open('/child') as W;
    expect(handle).not.toBeNull();
    expect(session.pages()).toHaveLength(before + 1);
    const popup = session.pages().at(-1) as LitePage;
    expect(popup.opener()).toBe(page);
    // Initially about:blank, then the child document: the same handle.
    expect(handle.location.href).toBe('about:blank');
    const seen = await waitFor(() => (handle.seen as unknown[] | undefined) ?? undefined);
    expect(seen).toEqual(['Win32', 16, 'object']);
    expect(handle.document.title).toBe('child');
    expect(handle.location.href).toBe(`${base}/child`);
    expect(handle.window).toBe(handle);
    expect(handle.self).toBe(handle);
    expect(handle.top).toBe(handle);
    expect(handle.closed).toBe(false);
    expect(handle.getComputedStyle(handle.document.body).display).toBe('block');
    // The navigation request: the profile's headers and the opener as Referer.
    const r = requests.find((x) => x.url === '/child');
    expect(r?.headers['user-agent']).toMatch(/Edg\/159/);
    expect(r?.headers['sec-ch-ua']).toMatch(/Microsoft Edge/);
    expect(r?.headers.referer).toBe(`${base}/top`);
    // Lite navigates the popup again: the handle follows.
    await popup.goto(`${base}/second`);
    expect(handle.document.title).toBe('second');
    handle.close();
    expect(handle.closed).toBe(true);
    await waitFor(() => (popup.closed ? true : undefined));
    expect(session.pages()).toHaveLength(before);
    expect(handle.document).toBeUndefined();
    await page.close();
  });

  it('gives the opened page an opener, and postMessage carries origin and source both ways', async () => {
    const page = await session.newPage();
    await page.goto(`${base}/top`);
    const messages: unknown[] = [];
    page.window.addEventListener('message', (e) => messages.push([e.data, e.origin]));
    const handle = page.window.open(`${base}/child`) as W;
    await waitFor(() => (messages.length ? true : undefined));
    expect(messages).toEqual([['hello from child', base]]);
    const popup = session.pages().at(-1) as LitePage;
    const opener = popup.window.opener as W;
    expect(opener).toBe(popup.window.opener);
    expect(opener.document.title).toBe('top');
    let source: unknown;
    page.window.addEventListener('message', (e) => {
      source = e.source;
    });
    popup.evaluate(() => (window.opener as Window).postMessage('again', '*'));
    await waitFor(() => (source !== undefined ? true : undefined));
    expect(source).toBe(handle);
    handle.postMessage({ n: 1 }, base);
    await waitFor(() => (handle.got ? true : undefined));
    expect(handle.got).toEqual([{ n: 1 }, base, true]);
    // A target origin that does not match is dropped.
    handle.postMessage('dropped', 'https://elsewhere.test');
    await tick();
    expect((handle.got as unknown[])[0]).toEqual({ n: 1 });
    handle.close();
    await page.close();
  });

  it('honours noopener and noreferrer', async () => {
    const page = await session.newPage();
    await page.goto(`${base}/top`);
    const before = session.pages().length;
    requests.length = 0;
    expect(page.window.open(`${base}/child`, '_blank', 'noopener')).toBeNull();
    expect(page.window.open(`${base}/child`, '', 'noreferrer')).toBeNull();
    expect(session.pages()).toHaveLength(before + 2);
    const popups = session.pages().slice(-2);
    await waitFor(() => (popups.every((p) => (p.window as unknown as W).seen) ? true : undefined));
    for (const p of popups) {
      expect((p.window as unknown as W).seen).toEqual(['Win32', 16, 'no opener']);
      expect(p.opener()).toBeNull();
    }
    const refs = requests.filter((x) => x.url === '/child').map((x) => x.headers.referer);
    expect(refs.sort()).toEqual([`${base}/top`, undefined].sort());
    for (const p of popups) await p.close();
    await page.close();
  });

  it('reuses a named window, keeps window.name across its navigations, and closes from the page itself', async () => {
    const page = await session.newPage();
    await page.goto(`${base}/top`);
    const a = page.window.open('', 'side') as W;
    const b = page.window.open(`${base}/second`, 'side') as W;
    expect(b).toBe(a);
    await waitFor(() => (a.document?.title === 'second' ? true : undefined));
    expect(a.name).toBe('side');
    // window.close() inside the opened page closes it (in a task).
    a.eval('window.close()');
    expect(a.closed).toBe(true);
    await waitFor(() => (session.pages().every((p) => p.window.name !== 'side') ? true : undefined));
    // A page lite opened (not a script) ignores close().
    page.window.close();
    expect(page.closed).toBe(false);
    expect(
      page.console.some((m) => m.text.includes('Scripts may close only the windows that were opened by them')),
    ).toBe(true);
    await page.close();
  });

  it('opens from an iframe, with the frame window as opener', async () => {
    const page = await session.newPage();
    await page.goto('<iframe id="f"></iframe>', { url: `${base}/top` });
    const fw = (page.document.getElementById('f') as HTMLIFrameElement).contentWindow as W;
    const handle = fw.open('about:blank') as W;
    const popup = session.pages().at(-1) as LitePage;
    expect(popup.window.opener).toBe(fw);
    expect(popup.opener()).toBe(page);
    expect(handle.document.body).not.toBeNull();
    handle.close();
    await page.close();
  });

  it('runs the WPT adoption case: a node adopted into the popup document', async () => {
    const page = await session.newPage();
    await page.goto('<div id="d1"></div><div id="d2"></div>', { url: `${base}/top` });
    const r = await page.evaluate(() => {
      const d1 = document.getElementById('d1') as HTMLElement;
      d1.appendChild(document.createElement('iframe'));
      document.getElementById('d2')?.remove();
      const popup = window.open() as Window;
      const before = d1.ownerDocument === document;
      popup.document.body.appendChild(document.body);
      const after = d1.ownerDocument === popup.document;
      popup.close();
      return [before, after];
    });
    expect(r).toEqual([true, true]);
    await page.close();
  });

  it('rejects invalid URLs with a SyntaxError', async () => {
    const page = await session.newPage();
    await page.goto(`${base}/top`);
    const name = await page.evaluate(() => {
      try {
        window.open('http://[bad');
        return 'none';
      } catch (e) {
        return (e as DOMException).name;
      }
    });
    expect(name).toBe('SyntaxError');
    await page.close();
  });
});

describe('parseOpenFeatures', () => {
  it('tokenizes like the HTML spec', () => {
    expect(parseOpenFeatures('noopener')).toMatchObject({ noopener: true, noreferrer: false });
    expect(parseOpenFeatures('width=100, NoOpener=yes')).toMatchObject({ noopener: true });
    expect(parseOpenFeatures('noopener=0')).toMatchObject({ noopener: false });
    expect(parseOpenFeatures('noopener=no')).toMatchObject({ noopener: false });
    expect(parseOpenFeatures('noreferrer')).toMatchObject({ noopener: true, noreferrer: true });
    expect(parseOpenFeatures(' a = 1 ,b').tokens).toEqual({ a: '1', b: '' });
  });
});
