// devicelab GPU capture kit, local static server v0.3.0 (Node built-ins only).
// Serves only the kit's own page files from this folder on 127.0.0.1, with Cross-Origin-Opener-Policy: same-origin and
// Cross-Origin-Embedder-Policy: require-corp, so the page is cross-origin isolated (self.crossOriginIsolated === true)
// and performance.now() is fine-grained. No HTTPS is needed: http://127.0.0.1 is a potentially trustworthy origin, so
// the page is a secure context (WebGPU and cross-origin isolation both work). A file:// page cannot be isolated
// because there are no response headers to carry COOP/COEP.
//
// Usage (standalone, for opening the kit in a browser by hand):
//   node research/gpu-dataset/capture-kit/serve.mjs [--port 8787]      -> prints http://127.0.0.1:<port>/probe.html
// Used by run-cdp.mjs --serve and by devicelab's session capture (packages/devicelab/src/capture.ts), imported; a free
// port is chosen.
// Kit 0.3.0: also serves the DOM reference scenes, /scenes/<scene>.html from the scenes/ folder (run-cdp.mjs --scenes).
//
// Privacy: binds to the loopback interface only, serves an allow-list (the two page files and scenes/<lowercase id>.html),
// logs nothing about requests.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCENE_PATH = /^\/scenes\/([a-z0-9-]+\.html)$/;
export const SERVED = { '/probe.html': ['probe.html', 'text/html; charset=utf-8'], '/kit.js': ['kit.js', 'text/javascript; charset=utf-8'] };
export const ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

export function startServer({ port = 0, host = '127.0.0.1' } = {}) {
  const server = http.createServer(async (req, res) => {
    const send = (code, headers, body) => { res.writeHead(code, { ...ISOLATION_HEADERS, ...headers }); res.end(req.method === 'HEAD' ? undefined : body); };
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain' }, 'method not allowed\n');
    const p = new URL(req.url, 'http://127.0.0.1').pathname;
    if (p === '/') return send(302, { Location: '/probe.html' }, '');
    const sm = SCENE_PATH.exec(p);
    const entry = SERVED[p] ?? (sm ? [path.join('scenes', sm[1]), 'text/html; charset=utf-8'] : null);
    if (!entry) return send(404, { 'Content-Type': 'text/plain' }, 'not found\n');
    try { send(200, { 'Content-Type': entry[1] }, await readFile(path.join(here, entry[0]))); } catch { send(500, { 'Content-Type': 'text/plain' }, 'read error\n'); }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const a = server.address();
      // close() also drops open connections: a browser that is still running keeps speculative (preconnected) sockets
      // open, and server.close() alone would wait for them until the request timeout (300 s)
      resolve({ server, port: a.port, origin: `http://${host}:${a.port}`, close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections(); }) });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const i = process.argv.indexOf('--port');
  const s = await startServer({ port: i >= 0 ? Number(process.argv[i + 1]) : 8787 });
  console.log(`devicelab capture kit (cross-origin isolated): ${s.origin}/probe.html  (append ?mode=perf for the perf protocol; Ctrl+C stops)`);
}
