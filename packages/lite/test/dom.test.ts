/**
 * DOM behaviour lite adds to jsdom (dom.ts, html-pi.ts) and `fetch` (fetch.ts), with their per-version gating.
 */
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parsePseudoAttributes } from '../src/dom.js';
import { isLoopbackHost } from '../src/fetch.js';
import { createLiteSession, type LiteSession } from '../src/index.js';
import { resolveWith, targetProfile } from './fixtures.js';

declare global {
  // Chromium 150+ (not in TypeScript's DOM library yet).
  interface ProcessingInstruction {
    getAttribute(name: string): string | null;
    getAttributeNames(): string[];
    hasAttribute(name: string): boolean;
    hasAttributes(): boolean;
    removeAttribute(name: string): void;
    setAttribute(name: string, value: string): void;
    toggleAttribute(name: string, force?: boolean): boolean;
  }
  // Chromium 133+.
  interface ParentNode {
    moveBefore(node: Node, child: Node | null): void;
  }
}

let edge: LiteSession;
let chrome140: LiteSession;
let chrome100: LiteSession;
let server: Server;
let base: string;
const requests: { url: string; method: string; headers: IncomingHttpHeaders; body: string }[] = [];

beforeAll(async () => {
  edge = await createLiteSession(await targetProfile());
  chrome140 = await createLiteSession(await resolveWith({ browser: { name: 'chrome', version: '140' } } as never));
  chrome100 = await createLiteSession(await resolveWith({ browser: { name: 'chrome', version: '100' } } as never));
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      requests.push({ url: req.url ?? '', method: req.method ?? '', headers: req.headers, body });
      if (req.url === '/json') {
        res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'k=v; Path=/' });
        res.end('{"a":[1,2]}');
      } else if (req.url === '/hop') {
        res.writeHead(302, { location: '/json' });
        res.end();
      } else if (req.url === '/away') {
        res.writeHead(302, { location: 'http://example.com/' });
        res.end();
      } else {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<!doctype html><p>page</p>');
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await edge.close();
  await chrome140.close();
  await chrome100.close();
  await new Promise((r) => server.close(r));
});

const DOC_POS_DISCONNECTED = 1 | 32;

describe('compareDocumentPosition across trees', () => {
  it('is consistent in both directions, for nodes of other documents and other trees', async () => {
    const r = await edge.page.evaluate(() => {
      const other = document.implementation.createHTMLDocument('');
      const a = other.createElement('a');
      const b = document.createElement('b');
      const c = document.createElement('c');
      const attr = document.createAttribute('x');
      const pairs: [Node, Node][] = [
        [a, b],
        [b, c],
        [c, document],
        [other, document],
        [attr, b],
      ];
      return pairs.map(([x, y]) => [x.compareDocumentPosition(y), y.compareDocumentPosition(x)]);
    });
    for (const [x, y] of r as [number, number][]) {
      expect(x & DOC_POS_DISCONNECTED).toBe(DOC_POS_DISCONNECTED);
      expect(y & DOC_POS_DISCONNECTED).toBe(DOC_POS_DISCONNECTED);
      expect([x & 6, y & 6].sort()).toEqual([2, 4]);
    }
  });

  it('orders the window document before nodes created later, as Chromium does', async () => {
    const r = await edge.page.evaluate(() => {
      const d1 = document.implementation.createHTMLDocument('');
      return [d1.compareDocumentPosition(document), document.compareDocumentPosition(d1)];
    });
    expect(r).toEqual([35, 37]);
  });

  it('keeps the connected answers and argument checks', async () => {
    const r = await edge.page.evaluate(() => {
      document.body.innerHTML = '<p id="a"></p><p id="b"></p>';
      const [a, b] = [document.getElementById('a') as Element, document.getElementById('b') as Element];
      let err = '';
      try {
        (a.compareDocumentPosition as (x?: unknown) => number)();
      } catch (e) {
        err = (e as Error).name;
      }
      return [a.compareDocumentPosition(b), b.compareDocumentPosition(a), a.compareDocumentPosition(a), err];
    });
    expect(r).toEqual([4, 2, 0, 'TypeError']);
  });
});

describe('ProcessingInstruction attributes', () => {
  it('parses pseudo-attributes from the data as Chromium does', () => {
    expect(parsePseudoAttributes('a="b" x=\'yy\'')).toEqual([
      ['a', 'b'],
      ['x', 'yy'],
    ]);
    expect(parsePseudoAttributes('  a = "b"   c = "d"  ')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    expect(parsePseudoAttributes('a="&#65;&#x4a;&amp;&lt;&gt;&quot;&apos;&#38;lt;"')).toEqual([['a', 'AJ&<>"\'&lt;']]);
    expect(parsePseudoAttributes('a="x\ty\nz"')).toEqual([['a', 'x y z']]);
    expect(parsePseudoAttributes('name="p" ><lol')).toEqual([['name', 'p']]);
    for (const bad of [
      'a=b',
      'a="b"c="d"',
      'a="b" a="c"',
      'a="<"',
      'a="&nbsp;"',
      'a="&#0;"',
      '$="1"',
      'a="b',
      'a="\0"',
    ]) {
      expect(parsePseudoAttributes(bad), bad).toEqual([]);
    }
  });

  it('reads and writes attributes through the data', async () => {
    const r = await edge.page.evaluate(() => {
      const pi = document.createProcessingInstruction('t', 'a="b" x="yy"');
      const records: string[] = [];
      const mo = new MutationObserver(() => {});
      mo.observe(pi, { characterData: true, attributes: true });
      const out: unknown[] = [pi.getAttributeNames(), pi.getAttribute('a'), pi.hasAttribute('x'), pi.hasAttributes()];
      pi.setAttribute('x', 'q"<&>\u00a0');
      pi.setAttribute('c', '1');
      pi.removeAttribute('a');
      out.push(pi.data, pi.getAttribute('x'), pi.toggleAttribute('z'), pi.toggleAttribute('z'), pi.data);
      for (const rec of mo.takeRecords()) records.push(rec.type);
      out.push(records);
      pi.data = 'junk';
      out.push(pi.getAttributeNames(), pi.hasAttributes());
      const errors: string[] = [];
      for (const name of ['', 'a b', 'a/', '=']) {
        try {
          pi.setAttribute(name, 'v');
        } catch (e) {
          errors.push((e as DOMException).name);
        }
      }
      pi.setAttribute('$', 'v'); // Chromium accepts any valid attribute local name
      out.push(errors, ProcessingInstruction.prototype.setAttribute.length);
      try {
        ProcessingInstruction.prototype.getAttribute.call(document.createComment('x'), 'a');
      } catch (e) {
        out.push((e as Error).name);
      }
      return out;
    });
    expect(r).toEqual([
      ['a', 'x'],
      'b',
      true,
      true,
      'x="q&quot;&lt;&amp;&gt;&nbsp;" c="1"',
      'q"<&>\u00a0',
      true,
      false,
      'x="q&quot;&lt;&amp;&gt;&nbsp;" c="1"',
      ['characterData', 'characterData', 'characterData', 'characterData', 'characterData'],
      [],
      false,
      ['InvalidCharacterError', 'InvalidCharacterError', 'InvalidCharacterError', 'InvalidCharacterError'],
      2,
      'TypeError',
    ]);
  });

  it('uses XML escaping in XML documents and survives cloning and ranges', async () => {
    const r = await edge.page.evaluate(() => {
      const xml = new DOMParser().parseFromString('<root/>', 'application/xml');
      const pi = xml.createProcessingInstruction('t', '');
      pi.setAttribute('v', 'a\tb');
      const h = document.createProcessingInstruction('t', 'a="b" x="yy"');
      const c = document.createElement('c');
      c.append(h);
      const range = document.createRange();
      range.setStart(h, 6);
      range.setEnd(h, 12);
      const fragment = range.cloneContents();
      return [
        pi.data,
        (h.cloneNode() as ProcessingInstruction).getAttributeNames(),
        (fragment.firstChild as ProcessingInstruction).getAttributeNames(),
      ];
    });
    expect(r).toEqual(['v="a&#9;b"', ['a', 'x'], ['x']]);
  });

  it('is absent for versions without it', async () => {
    expect(await chrome140.page.evaluate(() => 'getAttribute' in ProcessingInstruction.prototype)).toBe(false);
    expect(await chrome100.page.evaluate(() => 'toggleAttribute' in ProcessingInstruction.prototype)).toBe(false);
  });
});

describe('processing instructions in the HTML parser', () => {
  it('parses <?target data> as Chromium 159 does and serializes it back', async () => {
    const r = await edge.page.evaluate(() => {
      const show = (n: Node) =>
        n.nodeType === 7
          ? `PI(${(n as ProcessingInstruction).target}|${(n as ProcessingInstruction).data})`
          : n.nodeType === 8
            ? `C(${(n as Comment).data})`
            : n.nodeName;
      const out: Record<string, string> = {};
      for (const s of [
        '<?t a="b"?>',
        '<?t-x  y>',
        '<?t?a>',
        '<?_t\0?>',
        '<?xml version="1.0"?>',
        '<?xml-stylesheet x?>',
        '<?t.x?>',
        '<?1a?>',
        '<?t a',
      ]) {
        const d = document.createElement('div');
        d.innerHTML = s;
        out[s] = `${Array.from(d.childNodes, show).join(' ')} => ${d.innerHTML}`;
      }
      return out;
    });
    expect(r).toEqual({
      '<?t a="b"?>': 'PI(t|a="b") => <?t a="b"?>',
      '<?t-x  y>': 'PI(t-x|y) => <?t-x y?>',
      '<?t?a>': 'PI(t|?a) => <?t ?a?>',
      '<?_t\0?>': 'C(?_t\uFFFD?) => <!--?_t\uFFFD?-->',
      '<?xml version="1.0"?>': 'C(?xml version="1.0"?) => <!--?xml version="1.0"?-->',
      '<?xml-stylesheet x?>': 'C(?xml-stylesheet x?) => <!--?xml-stylesheet x?-->',
      '<?t.x?>': 'C(?t.x?) => <!--?t.x?-->',
      '<?1a?>': 'C(?1a?) => <!--?1a?-->',
      '<?t a': ' => ',
    });
  });

  it('applies to the document parser too, where a comment token would go', async () => {
    const page = await edge.newPage();
    await page.goto('<?t a?><!doctype html><html><head><?h?></head><body><?b c="d"?></body></html>');
    const r = await page.evaluate(() => [
      document.firstChild?.nodeType,
      document.head.firstChild?.nodeName,
      (document.body.firstChild as ProcessingInstruction).getAttribute('c'),
    ]);
    expect(r).toEqual([7, 'h', 'd']);
    await page.close();
  });

  it('keeps bogus comments for versions without it', async () => {
    const r = await chrome140.page.evaluate(() => {
      const d = document.createElement('div');
      d.innerHTML = '<?t a?>';
      return [d.firstChild?.nodeType, d.innerHTML];
    });
    expect(r).toEqual([8, '<!--?t a?-->']);
  });
});

describe('moveBefore', () => {
  it('moves a node without removing it: focus, records, ranges and custom element callbacks', async () => {
    const r = await edge.page.evaluate(() => {
      document.body.innerHTML = '<div id="a"><input id="i"><span id="s"></span></div><div id="b"><em></em></div>';
      const a = document.getElementById('a') as HTMLElement;
      const b = document.getElementById('b') as HTMLElement;
      const input = document.getElementById('i') as HTMLInputElement;
      input.focus();
      const log: string[] = [];
      class Mover extends HTMLElement {
        connectedCallback() {
          log.push('connected');
        }
        disconnectedCallback() {
          log.push('disconnected');
        }
        connectedMoveCallback() {
          log.push('moved');
        }
      }
      class Plain extends HTMLElement {
        connectedCallback() {
          log.push('plain-connected');
        }
        disconnectedCallback() {
          log.push('plain-disconnected');
        }
      }
      customElements.define('x-mover', Mover);
      customElements.define('x-plain', Plain);
      const m = document.createElement('x-mover');
      const p = document.createElement('x-plain');
      a.append(m, p);
      log.length = 0;
      const range = document.createRange();
      range.setStart(b, 1);
      range.collapse(true);
      const mo = new MutationObserver(() => {});
      mo.observe(document.body, { childList: true, subtree: true });
      b.moveBefore(input, b.firstChild);
      b.moveBefore(m, null);
      b.moveBefore(p, null);
      const records = mo
        .takeRecords()
        .map((x) => `${(x.target as Element).id}:+${x.addedNodes.length}-${x.removedNodes.length}`);
      return {
        active: document.activeElement === input,
        order: Array.from(b.children, (c) => c.localName),
        log,
        records,
        range: range.startOffset,
        len: Element.prototype.moveBefore.length,
        owners: ['Element', 'Document', 'DocumentFragment'].filter((k) =>
          Object.hasOwn((window as unknown as Record<string, { prototype: object }>)[k]?.prototype ?? {}, 'moveBefore'),
        ),
      };
    });
    expect(r).toEqual({
      active: true,
      order: ['input', 'em', 'x-mover', 'x-plain'],
      log: ['moved', 'plain-disconnected', 'plain-connected'],
      records: ['a:+0-1', 'b:+1-0', 'a:+0-1', 'b:+1-0', 'a:+0-1', 'b:+1-0'],
      range: 2,
      len: 2,
      owners: ['Element', 'Document', 'DocumentFragment'],
    });
  });

  it('throws the DOM errors', async () => {
    const r = await edge.page.evaluate(() => {
      const err = (f: () => void) => {
        try {
          f();
          return 'none';
        } catch (e) {
          return (e as Error).name;
        }
      };
      document.body.innerHTML = '<div id="a"><p id="p"></p></div><div id="b"></div>';
      const a = document.getElementById('a') as HTMLElement;
      const b = document.getElementById('b') as HTMLElement;
      return [
        err(() => a.moveBefore(document.createElement('x'), null)),
        err(() => a.moveBefore(document.getElementById('p') as Node, b)),
        err(() => (a.moveBefore as (n: unknown) => void)(b)),
        err(() => a.moveBefore({} as Node, null)),
        err(() => a.moveBefore(document.body, null)),
        err(() => document.moveBefore(document.createElement('x'), null)),
        err(() => a.moveBefore(document.getElementById('p') as Node, document.getElementById('p'))),
      ];
    });
    expect(r).toEqual([
      'HierarchyRequestError',
      'NotFoundError',
      'TypeError',
      'TypeError',
      'HierarchyRequestError',
      'HierarchyRequestError',
      'none',
    ]);
  });

  it('is absent for versions without it', async () => {
    expect(await chrome100.page.evaluate(() => typeof Element.prototype.moveBefore)).toBe('undefined');
    expect(await chrome140.page.evaluate(() => typeof Element.prototype.moveBefore)).toBe('function');
  });
});

describe('fetch', () => {
  it('fetches same-origin and loopback URLs with the profile headers and session cookies', async () => {
    const page = await edge.newPage();
    await page.goto(`${base}/page`);
    requests.length = 0;
    const r = await page.evaluate(async () => {
      const res = await fetch('/json', { headers: { 'x-test': '1', cookie: 'dropped=1' } });
      const json = await res.json();
      const again = await fetch('/json');
      const posted = await fetch('/hop', { method: 'post', body: 'hello' });
      return {
        json,
        ok: res.ok,
        status: res.status,
        type: res.type,
        ct: res.headers.get('content-type'),
        cookieHeader: res.headers.get('set-cookie'),
        tag: Object.prototype.toString.call(res),
        isArray: Array.isArray(json.a),
        again: await again.text(),
        redirected: posted.redirected,
        postedUrl: posted.url,
        used: [res.bodyUsed, await res.text().catch((e: Error) => e.name)],
      };
    });
    expect(r).toEqual({
      json: { a: [1, 2] },
      ok: true,
      status: 200,
      type: 'basic',
      ct: 'application/json',
      cookieHeader: null,
      tag: '[object Response]',
      isArray: true,
      again: '{"a":[1,2]}',
      redirected: true,
      postedUrl: `${base}/json`,
      used: [true, 'TypeError'],
    });
    const [first, second, hop, afterHop] = requests;
    expect(first?.headers['user-agent']).toContain('Edg/159');
    expect(first?.headers['accept-language']).toBe(edge.platform.acceptLanguage);
    expect(first?.headers['x-test']).toBe('1');
    expect(first?.headers.referer).toBe(`${base}/page`);
    expect(first?.headers['sec-ch-ua']).toBeDefined();
    expect(first?.headers.cookie ?? '').not.toContain('dropped');
    expect(second?.headers.cookie).toContain('k=v');
    expect([hop?.method, hop?.body, hop?.headers.origin]).toEqual(['POST', 'hello', base]);
    expect([afterHop?.method, afterHop?.url]).toEqual(['GET', '/json']);
    await page.close();
  });

  it('refuses URLs outside the session scope, also after a redirect', async () => {
    const page = await edge.newPage();
    await page.goto(`${base}/page`);
    const r = await page.evaluate(async () => {
      const out: string[] = [];
      for (const u of ['http://example.com/', '/away', 'blob:x']) {
        out.push(
          await fetch(u).then(
            () => 'resolved',
            (e: Error) => `${e.name}: ${e.message}`,
          ),
        );
      }
      const c = new AbortController();
      c.abort();
      out.push(
        await fetch('/json', { signal: c.signal }).then(
          () => 'resolved',
          (e: Error) => e.name,
        ),
      );
      out.push(await fetch('data:text/plain,hi').then((x) => x.text()));
      return out;
    });
    expect(r[0]).toMatch(/^TypeError: Failed to fetch: lite fetches only same-origin, loopback and data: URLs/);
    expect(r[1]).toMatch(/^TypeError: Failed to fetch: .*http:\/\/example\.com\//);
    expect(r[2]).toMatch(/^TypeError/);
    expect(r.slice(3)).toEqual(['AbortError', 'hi']);
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('127.1.2.3')).toBe(true);
    expect(isLoopbackHost('[::1]')).toBe(true);
    expect(isLoopbackHost('example.com')).toBe(false);
    await page.close();
  });

  it('is reported as an approximate area', () => {
    const e = edge.report().entries['area.fetch'];
    expect(e).toMatchObject({ status: 'approximate', reason: { code: 'mechanism-limited' } });
    expect(e?.mechanismDetail).toContain('fetch');
  });
});
