import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  anyScopes,
  discoverTests,
  documentReferences,
  featuresIn,
  mapPath,
  parseHeadersFile,
  parseMeta,
  pythonHandlerIn,
  RESULT_GLOBAL,
  selectTests,
  startWptServer,
  testTimeoutMs,
  type WptServer,
  windowWrapper,
} from '../src/index.js';
import { fixtureRoot } from './helpers.js';

describe('discovery', () => {
  const tests = discoverTests(fixtureRoot, { include: ['suite'] });
  const byId = Object.fromEntries(tests.map((t) => [t.id, t]));

  it('selects by filter, then leaves out by exclude', () => {
    const ids = (o: { filter?: string[]; exclude?: string[] }) =>
      selectTests({ root: fixtureRoot, include: ['suite'], ...o }).map((t) => t.id);
    expect(ids({ exclude: ['/suite/never-', 'uses-fetch'] })).toEqual(
      tests.map((t) => t.id).filter((id) => !id.includes('never-') && !id.includes('uses-fetch')),
    );
    expect(ids({ filter: ['pass-fail', 'never-'], exclude: ['never-'] })).toEqual(['/suite/pass-fail.html']);
  });

  it('finds testharness tests, window scopes of .any.js and .window.js, and variants', () => {
    expect(tests.map((t) => t.id)).toEqual([
      '/suite/doc.xhtml',
      '/suite/needs-missing.html',
      '/suite/needs-sub.sub.html',
      '/suite/never-completes.html',
      '/suite/pass-fail.html',
      '/suite/reftest.html',
      '/suite/timers.any.html',
      '/suite/timers.any.worker.html',
      '/suite/uses-fetch.window.html?a',
      '/suite/uses-fetch.window.html?b',
    ]);
    // support files: resources/ directories and plain .js files are never tests
    expect(tests.some((t) => t.id.includes('support') || t.id.includes('helper'))).toBe(false);
  });

  it('skips what the static server and window-only runner cannot do, with the reason', () => {
    expect(byId['/suite/needs-sub.sub.html']?.skip).toMatch(/substitution/);
    expect(byId['/suite/needs-missing.html']?.skip).toBe(
      'needs /not-checked-out/helper.js, outside the checked-out subset',
    );
    expect(byId['/suite/reftest.html']).toMatchObject({
      kind: 'reftest',
      skip: expect.stringMatching(/testharness tests only/),
    });
    expect(byId['/suite/timers.any.worker.html']?.skip).toMatch(/dedicatedworker scope/);
    // pass-fail.html builds '<img src="/not-checked-out/x.png">' in a script: a string, not a reference
    for (const id of ['/suite/pass-fail.html', '/suite/timers.any.html', '/suite/doc.xhtml'])
      expect(byId[id]?.skip, id).toBeUndefined();
  });

  it('reads timeouts and the features a test needs', () => {
    expect(byId['/suite/timers.any.html']?.timeout).toBe('long');
    expect(byId['/suite/pass-fail.html']?.timeout).toBe('normal');
    expect(byId['/suite/uses-fetch.window.html?a']?.needs).toEqual(['fetch']);
    expect(byId['/suite/pass-fail.html']?.needs).toEqual([]);
    expect(testTimeoutMs({ timeout: 'normal' })).toBe(15_000);
    expect(testTimeoutMs({ timeout: 'long' })).toBe(65_000);
    expect(testTimeoutMs({ timeout: 'normal' }, 0.1)).toBe(1_500);
  });

  it('parses META lines, scopes, references and features', () => {
    expect(
      parseMeta('// META: global=window,worker\n// META: script=/a.js\n\ntest(() => {});\n// META: title=late'),
    ).toEqual([
      { key: 'global', value: 'window,worker' },
      { key: 'script', value: '/a.js' },
    ]);
    expect(anyScopes([])).toEqual(['window', 'dedicatedworker']);
    expect(anyScopes([{ key: 'global', value: 'window,worker' }])).toEqual([
      'window',
      'dedicatedworker',
      'sharedworker',
      'serviceworker',
    ]);
    expect(
      documentReferences(
        '<script src="/r/a.js"></script><link rel=match href="ref.html"><img src=x.png><a href="/no.html"><script src="https://example.test/x.js"></script>',
      ),
    ).toEqual(['/r/a.js', 'x.png']);
    // markup quoted in script code: the escaped quote before a data: URL is not part of the reference
    expect(documentReferences('d.write("<script src=\\"data:text/javascript,1\\"></script>")')).toEqual([]);
    expect(documentReferences("d.write('<script src=\\'/r/b.js\\'></script>')")).toEqual(['/r/b.js']);
    expect(pythonHandlerIn('iframe.src = "encoding.py?label=" + label;')).toBe('encoding.py');
    expect(pythonHandlerIn("fetch('/common/redirect.py')")).toBe('/common/redirect.py');
    expect(pythonHandlerIn('const copy = "x.pyc"; // python')).toBeNull();
    expect(featuresIn('const f = document.createElement("iframe"); new Worker("w.js"); fetch("x")')).toEqual([
      'fetch',
      'iframe',
      'worker',
    ]);
  });
});

describe('static server', () => {
  let server: WptServer;
  beforeAll(async () => {
    server = await startWptServer(fixtureRoot);
  });
  afterAll(async () => server.close());

  const get = (p: string) => fetch(server.origin + p);

  it('listens on 127.0.0.1 only', () => {
    expect(server.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  it('serves files with WPT MIME types and .headers files', async () => {
    const html = await get('/suite/pass-fail.html');
    expect(html.status).toBe(200);
    expect(html.headers.get('content-type')).toBe('text/html');
    expect((await get('/suite/doc.xhtml')).headers.get('content-type')).toBe('application/xhtml+xml');
    expect((await get('/suite/helper.js')).headers.get('content-type')).toBe('text/javascript');
    const txt = await get('/suite/data.txt');
    expect(txt.headers.get('content-type')).toBe('text/plain');
    expect(txt.headers.get('x-devicelab-fixture')).toBe('yes');
    expect(await txt.text()).toBe('data\n');
  });

  it('generates .any.html and .window.html wrappers from the .js tests', async () => {
    const any = await get('/suite/timers.any.html');
    expect(any.headers.get('content-type')).toBe('text/html');
    const body = await any.text();
    expect(body).toContain('self.GLOBAL = {');
    expect(body).toContain('<meta name="timeout" content="long">');
    expect(body).toContain('<title>devicelab fixture: timers and globals</title>');
    expect(body).toContain('<script src="/suite/sub/meta-helper.js"></script>');
    expect(body.indexOf('testharnessreport.js')).toBeLessThan(body.indexOf('/suite/timers.any.js'));
    const win = await (await get('/suite/uses-fetch.window.html?a')).text();
    expect(win).not.toContain('self.GLOBAL');
    expect(win).toContain('<script src="/suite/uses-fetch.window.js"></script>');
    expect(windowWrapper('// META: title=a<b&c\n', '/x.window.js', 'window')).toContain('<title>a&lt;b&amp;c</title>');
  });

  it('replaces testharnessreport.js with the result collector', async () => {
    const r = await get('/resources/testharnessreport.js');
    expect(r.headers.get('content-type')).toBe('text/javascript');
    const js = await r.text();
    expect(js).toContain('add_completion_callback');
    expect(js).toContain(RESULT_GLOBAL);
  });

  it('refuses paths outside the root and .git, and answers 404 for missing files', async () => {
    expect((await get('/suite/nothing-here.html')).status).toBe(404);
    expect((await get('/suite/sub')).status).toBe(404);
    expect((await get('/suite/..%5c..%5c..%5cpackage.json')).status).toBe(403);
    expect((await get('/.git/HEAD')).status).toBe(403);
    expect((await fetch(`${server.origin}/suite/helper.js`, { method: 'POST' })).status).toBe(405);
    expect(mapPath(fixtureRoot, '/../x')).toBe(mapPath(fixtureRoot, '/x'));
    expect(mapPath(fixtureRoot, '/a/..%5c..%5c..%5cx')).toBeNull();
    expect(mapPath(fixtureRoot, '/a/%2e%2e/%2e%2e/x')).toBe(mapPath(fixtureRoot, '/x'));
    expect(mapPath(fixtureRoot, '/%00')).toBeNull();
  });

  it('parses wptserve .headers files', () => {
    expect(parseHeadersFile('Content-Type: text/plain\r\nX-A:  b c \n\nbad line\n')).toEqual([
      ['Content-Type', 'text/plain'],
      ['X-A', 'b c'],
    ]);
  });
});
