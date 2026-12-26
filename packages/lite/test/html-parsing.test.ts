/**
 * HTML parsing and serialization methods lite adds to or corrects in jsdom (html-parsing.ts), with their per-version
 * gating.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLiteSession, type LiteSession } from '../src/index.js';
import { resolveWith, targetProfile } from './fixtures.js';

declare global {
  interface Element {
    setHTMLUnsafe(html: string, options?: { runScripts?: boolean; sanitizer?: unknown }): void;
    getHTML(options?: { serializableShadowRoots?: boolean; shadowRoots?: ShadowRoot[] }): string;
  }
  interface ShadowRoot {
    setHTMLUnsafe(html: string, options?: { runScripts?: boolean; sanitizer?: unknown }): void;
    getHTML(options?: { serializableShadowRoots?: boolean; shadowRoots?: ShadowRoot[] }): string;
  }
  interface Window {
    ran?: number;
  }
}

let edge: LiteSession;
let chrome150: LiteSession;
let chrome120: LiteSession;

beforeAll(async () => {
  edge = await createLiteSession(await targetProfile());
  chrome150 = await createLiteSession(await resolveWith({ browser: { name: 'chrome', version: '150' } } as never));
  chrome120 = await createLiteSession(await resolveWith({ browser: { name: 'chrome', version: '120' } } as never));
});

afterAll(async () => {
  await edge?.close();
  await chrome150?.close();
  await chrome120?.close();
});

describe('setHTMLUnsafe and Document.parseHTMLUnsafe', () => {
  it('parse in the element, template and shadow host context and replace the children', async () => {
    const r = await edge.page.evaluate(() => {
      const div = document.createElement('div');
      div.append('old');
      div.setHTMLUnsafe('<b>x</b>y');
      const tr = document.createElement('tr');
      tr.setHTMLUnsafe('<td>cell</td>');
      const template = document.createElement('template');
      template.setHTMLUnsafe('<p>t</p>');
      const host = document.createElement('div');
      const shadow = host.attachShadow({ mode: 'open' });
      shadow.setHTMLUnsafe('<i>s</i>');
      const xml = document.implementation.createDocument('http://www.w3.org/1999/xhtml', 'html', null);
      const xdiv = xml.createElement('div');
      xdiv.setHTMLUnsafe('<p>unclosed<br>');
      return [
        div.innerHTML,
        tr.innerHTML,
        template.content.childNodes.length,
        template.childNodes.length,
        shadow.innerHTML,
        xdiv.childNodes.length,
        xdiv.firstChild?.nodeName,
      ];
    });
    expect(r).toEqual(['<b>x</b>y', '<td>cell</td>', 1, 0, '<i>s</i>', 1, 'p']);
  });

  it('runs scripts only with runScripts, and never an unclosed one', async () => {
    const r = await edge.page.evaluate(() => {
      window.ran = 0;
      const box = document.body.appendChild(document.createElement('div'));
      box.setHTMLUnsafe('<script>window.ran += 1</script>');
      const inert = window.ran;
      box.setHTMLUnsafe('<script>window.ran += 10</script>', { runScripts: true });
      const run = window.ran;
      box.setHTMLUnsafe('<script>window.ran += 100', { runScripts: true });
      const unclosed = window.ran;
      const range = document.createRange();
      range.selectNodeContents(box);
      box.replaceChildren(range.createContextualFragment('<script>window.ran += 1000'));
      const ccfUnclosed = window.ran;
      box.replaceChildren(range.createContextualFragment('<script>window.ran += 1000</script>'));
      const ccf = window.ran;
      box.remove();
      let sanitizer = '';
      try {
        box.setHTMLUnsafe('<p>', { sanitizer: {} });
      } catch (e) {
        sanitizer = (e as DOMException).name;
      }
      return [inert, run, unclosed, ccfUnclosed, ccf, sanitizer];
    });
    expect(r).toEqual([0, 10, 10, 10, 1010, 'NotSupportedError']);
  });

  it('Document.parseHTMLUnsafe makes an HTML document of the caller origin at about:blank', async () => {
    const r = await edge.page.evaluate(() => {
      const doc = (Document as unknown as { parseHTMLUnsafe(s: string): Document }).parseHTMLUnsafe(
        '<title>T</title><p>z<script>window.ran = -1</script>',
      );
      return [doc.title, doc.URL, doc.contentType, doc.body.firstChild?.nodeName, doc.defaultView, window.ran !== -1];
    });
    expect(r).toEqual(['T', 'about:blank', 'text/html', 'P', null, true]);
  });
});

describe('getHTML', () => {
  it('serializes children and the shadow roots it is given', async () => {
    const r = await edge.page.evaluate(() => {
      const host = document.createElement('div');
      host.innerHTML = '<span a="&lt;">x</span>';
      const shadow = host.attachShadow({ mode: 'closed' });
      shadow.innerHTML = '<b>in</b>';
      const template = document.createElement('template');
      template.innerHTML = '<i>t</i>';
      return [host.getHTML(), host.getHTML({ shadowRoots: [shadow] }), shadow.getHTML(), template.getHTML()];
    });
    expect(r).toEqual([
      '<span a="&lt;">x</span>',
      '<template shadowrootmode="closed"><b>in</b></template><span a="&lt;">x</span>',
      '<b>in</b>',
      '<i>t</i>',
    ]);
  });
});

describe('gating', () => {
  it('Chrome 150 has setHTMLUnsafe without runScripts; Chrome 120 has none of them', async () => {
    const a = await chrome150.page.evaluate(() => {
      window.ran = 0;
      const box = document.body.appendChild(document.createElement('div'));
      box.setHTMLUnsafe('<script>window.ran = 1</script>', { runScripts: true });
      box.remove();
      return [window.ran, typeof box.getHTML, 'parseHTMLUnsafe' in Document];
    });
    const b = await chrome120.page.evaluate(() => [
      'setHTMLUnsafe' in Element.prototype,
      'setHTMLUnsafe' in ShadowRoot.prototype,
      'getHTML' in Element.prototype,
      'parseHTMLUnsafe' in Document,
    ]);
    expect(a).toEqual([0, 'function', true]);
    expect(b).toEqual([false, false, false, false]);
  });
});
