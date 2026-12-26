/**
 * A static test server for a WPT checkout on 127.0.0.1 (plans/08 "Conformance suites"): the part of `wpt serve` that
 * the testharness.js tests of the included directories need, and nothing else.
 *
 * - Files under the checkout root with WPT's MIME types; `<file>.headers` and `__dir__.headers` add response headers
 *   (one `Name: value` per line), as wptserve does.
 * - `X.any.html` and `X.window.html` are generated from `X.any.js` and `X.window.js` with wptserve's window
 *   templates (`// META: script=` and `title=` and `timeout=long` applied).
 * - wptserve's one rewrite: `/resources/WebIDLParser.js` serves `/resources/webidl2/lib/webidl2.js`.
 * - `/resources/testharnessreport.js` is replaced by devicelab's, which stores the results for the runner
 *   (`report-script.ts`), as wptrunner replaces it with its own.
 * - No other wptserve feature: no HTTPS, HTTP/2, host names, `.sub.` substitution or Python handlers; tests that need
 *   one are skipped by discovery (`discover.ts`). Paths outside the root, and `.git`, are refused.
 */
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { parseMeta } from './discover.js';
import { TESTHARNESS_REPORT_JS } from './report-script.js';

export const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html',
  '.htm': 'text/html',
  '.xhtml': 'application/xhtml+xml',
  '.xht': 'application/xhtml+xml',
  '.svg': 'image/svg+xml',
  '.xml': 'application/xml',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.idl': 'text/plain',
  '.webidl': 'text/plain',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

/** wptserve's path rewrites (tools/serve/serve.py `rewrites`). */
export const REWRITES: Readonly<Record<string, string>> = {
  '/resources/WebIDLParser.js': '/resources/webidl2/lib/webidl2.js',
};

export interface WptServer {
  /** `http://127.0.0.1:<port>` */
  readonly origin: string;
  readonly port: number;
  /** Requests served, for diagnostics: path and status. */
  readonly log: readonly { path: string; status: number }[];
  close(): Promise<void>;
}

const escapeHtml = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/**
 * The window wrapper of an `.any.js` or `.window.js` test (wptserve `AnyHtmlHandler` / `WindowHandler`), with the
 * test script at `scriptPath` (a URL path).
 */
export function windowWrapper(source: string, scriptPath: string, flavour: 'any' | 'window'): string {
  const meta = parseMeta(source);
  const lines = ['<!doctype html>', '<meta charset=utf-8>'];
  for (const m of meta) {
    if (m.key === 'timeout' && m.value === 'long') lines.push('<meta name="timeout" content="long">');
    if (m.key === 'title') lines.push(`<title>${escapeHtml(m.value)}</title>`);
  }
  if (flavour === 'any') {
    lines.push(
      '<script>',
      'self.GLOBAL = {',
      '  isWindow: function() { return true; },',
      '  isWorker: function() { return false; },',
      '  isShadowRealm: function() { return false; },',
      '};',
      '</script>',
    );
  }
  lines.push('<script src="/resources/testharness.js"></script>');
  lines.push('<script src="/resources/testharnessreport.js"></script>');
  for (const m of meta) if (m.key === 'script') lines.push(`<script src="${escapeHtml(m.value)}"></script>`);
  lines.push('<div id=log></div>');
  lines.push(`<script src="${escapeHtml(scriptPath)}"></script>`);
  return `${lines.join('\n')}\n`;
}

/** Response headers from a wptserve `.headers` file. */
export function parseHeadersFile(text: string): [string, string][] {
  const out: [string, string][] = [];
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) out.push([line.slice(0, i).trim(), line.slice(i + 1).trim()]);
  }
  return out;
}

function extraHeaders(file: string): [string, string][] {
  const out: [string, string][] = [];
  for (const h of [path.join(path.dirname(file), '__dir__.headers'), `${file}.headers`]) {
    if (existsSync(h)) out.push(...parseHeadersFile(readFileSync(h, 'utf8')));
  }
  return out;
}

/** The absolute file a URL path maps to under `root`, or null when it escapes the root or names `.git`. */
export function mapPath(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const rel = path.posix.normalize(decoded).replace(/^\/+/, '');
  if (rel.split('/').some((p) => p === '..' || p === '.git')) return null;
  const abs = path.resolve(root, rel);
  const base = path.resolve(root);
  if (abs !== base && !abs.startsWith(base + path.sep)) return null;
  return abs;
}

/** Starts the server on 127.0.0.1 (`port` 0: a free port). */
export async function startWptServer(root: string, options: { port?: number } = {}): Promise<WptServer> {
  const log: { path: string; status: number }[] = [];
  const send = (res: ServerResponse, urlPath: string, status: number, type: string, body: string | Buffer) => {
    log.push({ path: urlPath, status });
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const urlPath = REWRITES[url.pathname] ?? url.pathname;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(res, urlPath, 405, 'text/plain', 'method not allowed\n');
      return;
    }
    if (urlPath === '/resources/testharnessreport.js') {
      send(res, urlPath, 200, 'text/javascript', TESTHARNESS_REPORT_JS);
      return;
    }
    const file = mapPath(root, urlPath);
    if (file === null) {
      send(res, urlPath, 403, 'text/plain', 'forbidden\n');
      return;
    }
    const wrapper = /^(.*)\.(any|window)\.html$/.exec(file);
    if (wrapper && !existsSync(file)) {
      const js = `${wrapper[1]}.${wrapper[2]}.js`;
      if (existsSync(js)) {
        const scriptPath = urlPath.replace(/\.html$/, '.js');
        send(
          res,
          urlPath,
          200,
          'text/html',
          windowWrapper(readFileSync(js, 'utf8'), scriptPath, wrapper[2] as 'any' | 'window'),
        );
        return;
      }
    }
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(file);
    } catch {
      send(res, urlPath, 404, 'text/plain', 'not found\n');
      return;
    }
    if (!st.isFile()) {
      send(res, urlPath, 404, 'text/plain', 'not found\n');
      return;
    }
    const headers: Record<string, string> = {
      'Content-Type': MIME_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': String(st.size),
      'Cache-Control': 'no-store',
    };
    for (const [k, v] of extraHeaders(file)) headers[k] = v;
    log.push({ path: urlPath, status: 200 });
    res.writeHead(200, headers);
    if (req.method === 'HEAD') res.end();
    else createReadStream(file).pipe(res);
  };
  const server = createServer(handle);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return {
    origin: `http://127.0.0.1:${port}`,
    port,
    log,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
