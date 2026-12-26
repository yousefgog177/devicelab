/**
 * HTTP front of the submission service, Node built-ins only (node:http).
 *
 *   POST   /v1/submissions        one capture JSON (Content-Type application/json, size-limited)
 *                                 optional DeviceLab-Contributor-Key / DeviceLab-Contributor-Signature (base64url)
 *                                 201 { submissionId, deletionToken, receivedDate, state, flags, checks }
 *   DELETE /v1/submissions/:id    Authorization: Bearer <deletionToken>; 204, or 404 for an unknown id or wrong token
 *   POST   /v1/contributor-keys/revoke
 *                                 body {"action":"revoke-contributor-key","contributor":"ck-..."} signed by that key
 *                                 (contributor headers as above); 200 { contributor, revoked: true, date }
 *   GET    /v1/kit-releases       accepted signed kit builds { releases: [{ version, buildSha256 }] }
 *   GET    /v1/health             { ok: true }
 *
 * With `pages` the server also answers GET/HEAD for those paths (the local run mode serves the kit's submit page this
 * way, with COOP/COEP so the page is cross-origin isolated).
 *
 * Privacy: the handler never reads the peer address, the User-Agent, Cookie or forwarding headers, and it logs
 * nothing. Responses carry no cookies and are not cacheable. Errors are JSON { error, reasons }.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type ContributorProof, type IngestOptions, Ingestor, verifyContributor } from './ingest.js';
import { parseRevocation } from './keys.js';
import { DEFAULT_RATE_LIMITS, RateLimiter, type RateLimitOptions } from './ratelimit.js';
import { SUBMISSION_ID } from './store.js';
import { isoDate, systemClock } from './util.js';

/** A static file served by the server (local run mode). */
export interface StaticPage {
  body: Buffer;
  type: string;
}

/** Headers of served pages: same-origin only, cross-origin isolated (COOP/COEP), no referrer, not cached. */
export const PAGE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
};

export const DEFAULT_MAX_BODY_BYTES = 8 * 1024 * 1024;

export interface ServerOptions extends Omit<IngestOptions, 'rateLimiter'> {
  maxBodyBytes?: number;
  rateLimits?: RateLimitOptions;
  /** Origins allowed to call the API from a browser (the hosted kit page). None by default. */
  allowedOrigins?: readonly string[];
  /** Static files by URL path (for example "/" and "/submit.js"); GET and HEAD only. */
  pages?: ReadonlyMap<string, StaticPage>;
  nowMs?: () => number;
}

const BASE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
};

class BodyTooLarge extends Error {}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (c: Buffer) => {
      if (done) return;
      size += c.length;
      if (size > limit) {
        done = true;
        reject(new BodyTooLarge());
        req.resume();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!done) {
        done = true;
        resolve(Buffer.concat(chunks));
      }
    });
    req.on('error', (e) => {
      if (!done) {
        done = true;
        reject(e);
      }
    });
  });
}

export function createSubmissionServer(opts: ServerOptions): {
  server: Server;
  ingestor: Ingestor;
  rateLimiter: RateLimiter;
} {
  const maxBody = opts.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const rateLimiter = new RateLimiter(opts.rateLimits ?? DEFAULT_RATE_LIMITS, opts.nowMs ?? Date.now);
  const ingestor = new Ingestor({ ...opts, rateLimiter });
  const origins = new Set(opts.allowedOrigins ?? []);

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const cors: Record<string, string> = {};
    const origin = req.headers.origin;
    if (typeof origin === 'string' && origins.has(origin)) {
      cors['Access-Control-Allow-Origin'] = origin;
      cors.Vary = 'Origin';
    }
    const send = (status: number, body?: unknown, extra: Record<string, string> = {}) => {
      const text = body === undefined ? '' : `${JSON.stringify(body)}\n`;
      res.writeHead(status, {
        ...BASE_HEADERS,
        ...cors,
        ...extra,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
        'Content-Length': String(Buffer.byteLength(text)),
      });
      res.end(text);
    };
    const error = (status: number, code: string, reasons: string[] = [], extra: Record<string, string> = {}) =>
      send(status, { error: code, reasons }, extra);

    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    const method = req.method ?? 'GET';

    const page = opts.pages?.get(path);
    if (page) {
      if (method !== 'GET' && method !== 'HEAD') return error(405, 'method-not-allowed', [], { Allow: 'GET, HEAD' });
      res.writeHead(200, { ...PAGE_HEADERS, 'Content-Type': page.type, 'Content-Length': String(page.body.length) });
      res.end(method === 'HEAD' ? undefined : page.body);
      return;
    }

    if (method === 'OPTIONS' && path.startsWith('/v1/')) {
      return send(204, undefined, {
        'Access-Control-Allow-Methods': 'POST, DELETE, GET',
        'Access-Control-Allow-Headers':
          'Content-Type, Authorization, DeviceLab-Contributor-Key, DeviceLab-Contributor-Signature',
        'Access-Control-Max-Age': '600',
      });
    }
    if (path === '/v1/health')
      return method === 'GET' ? send(200, { ok: true }) : error(405, 'method-not-allowed', [], { Allow: 'GET' });
    if (path === '/v1/kit-releases') {
      if (method !== 'GET') return error(405, 'method-not-allowed', [], { Allow: 'GET' });
      return send(200, {
        releases: opts.releases.list().map((r) => ({ version: r.version, buildSha256: r.buildSha256 })),
      });
    }

    if (path === '/v1/submissions') {
      if (method !== 'POST') return error(405, 'method-not-allowed', [], { Allow: 'POST' });
      const type = String(req.headers['content-type'] ?? '').toLowerCase();
      if (!/^application\/json\s*(;\s*charset=utf-8\s*)?$/.test(type)) {
        req.resume();
        return error(415, 'unsupported-media-type', ['Content-Type must be application/json']);
      }
      const declared = Number(req.headers['content-length'] ?? Number.NaN);
      if (Number.isFinite(declared) && declared > maxBody) {
        req.resume();
        return error(413, 'body-too-large', [`at most ${maxBody} bytes`], { Connection: 'close' });
      }
      if (!rateLimiter.takeGlobal()) {
        req.resume();
        return error(429, 'rate-limited', ['the service is busy; try again later'], { 'Retry-After': '60' });
      }
      let body: Buffer;
      try {
        body = await readBody(req, maxBody);
      } catch (e) {
        if (e instanceof BodyTooLarge)
          return error(413, 'body-too-large', [`at most ${maxBody} bytes`], { Connection: 'close' });
        return error(400, 'bad-request', ['the body could not be read']);
      }
      const key = req.headers['devicelab-contributor-key'];
      const signature = req.headers['devicelab-contributor-signature'];
      let proof: ContributorProof | undefined;
      if (key !== undefined || signature !== undefined) {
        if (typeof key !== 'string' || typeof signature !== 'string') {
          return error(400, 'bad-contributor-signature', ['contributor key and signature go together']);
        }
        proof = { key, signature };
      }
      const r = await ingestor.ingest(body, proof);
      if (!r.ok) return error(r.status, r.error, r.reasons, r.status === 429 ? { 'Retry-After': '3600' } : {});
      const { ok: _ok, status, ...out } = r;
      return send(status, out);
    }

    if (path === '/v1/contributor-keys/revoke') {
      if (method !== 'POST') return error(405, 'method-not-allowed', [], { Allow: 'POST' });
      if (!opts.keys) {
        req.resume();
        return error(404, 'not-found');
      }
      if (!rateLimiter.takeGlobal()) {
        req.resume();
        return error(429, 'rate-limited', ['the service is busy; try again later'], { 'Retry-After': '60' });
      }
      let body: Buffer;
      try {
        body = await readBody(req, 4096);
      } catch (e) {
        if (e instanceof BodyTooLarge)
          return error(413, 'body-too-large', ['at most 4096 bytes'], { Connection: 'close' });
        return error(400, 'bad-request', ['the body could not be read']);
      }
      const key = req.headers['devicelab-contributor-key'];
      const signature = req.headers['devicelab-contributor-signature'];
      if (typeof key !== 'string' || typeof signature !== 'string')
        return error(400, 'bad-contributor-signature', ['the request must be signed by the key it revokes']);
      const v = verifyContributor({ key, signature }, body);
      if (!v.ok) return error(400, 'bad-contributor-signature', [v.reason]);
      const r = parseRevocation(body);
      if (!r.ok) return error(400, 'bad-request', [r.reason]);
      if (r.contributor !== v.id)
        return error(400, 'bad-contributor-signature', [
          'a key can revoke only itself (contributor must be its own id)',
        ]);
      const rev = opts.keys.revoke({ id: v.id, date: isoDate((opts.clock ?? systemClock)()), by: 'contributor' });
      return send(200, { contributor: rev.id, revoked: true, date: rev.date });
    }

    const m = /^\/v1\/submissions\/([^/]+)$/.exec(path);
    if (m) {
      if (method !== 'DELETE') return error(405, 'method-not-allowed', [], { Allow: 'DELETE' });
      const id = decodeURIComponent(m[1] as string);
      const auth = String(req.headers.authorization ?? '');
      const token = /^Bearer\s+([A-Za-z0-9_-]{16,128})$/.exec(auth)?.[1];
      if (!SUBMISSION_ID.test(id) || !token) return error(404, 'not-found');
      const r = opts.store.delete(id, token);
      if (r === 'deleted') return send(204);
      if (r === 'not-deletable')
        return error(409, 'not-deletable', [
          'the submission was approved; published aggregates are recomputed at the next release',
        ]);
      return error(404, 'not-found');
    }
    return error(404, 'not-found');
  };

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) {
        res.writeHead(500, { ...BASE_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
        res.end('{"error":"internal","reasons":[]}\n');
      } else res.destroy();
    });
  });
  // Socket-level errors are answered without logging anything about the peer.
  server.on('clientError', (_err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });
  server.requestTimeout = 60_000;
  server.headersTimeout = 20_000;
  return { server, ingestor, rateLimiter };
}

/** Starts listening; resolves with the bound address. */
export function listen(
  server: Server,
  port = 0,
  host = '127.0.0.1',
): Promise<{ port: number; host: string; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const a = server.address() as AddressInfo;
      resolve({ port: a.port, host, close: () => new Promise((r) => server.close(() => r())) });
    });
  });
}
