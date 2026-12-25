// realm-reach probe runner for Chromium-family browsers over CDP (plans/01-research.md R5,
// "Realm-reach tests"). Serves pages/ on a local port, launches the browser with a fresh
// profile, installs a preload script in every realm through CDP auto-attach with
// waitForDebuggerOnStart (Page.addScriptToEvaluateOnNewDocument for page targets,
// Runtime.evaluate before Runtime.runIfWaitingForDebugger for worker targets), loads
// pages/index.html, and records, per realm, whether the preload's global existed at the
// realm's first statement. A baseline run without any preload validates the page.
//
// Usage: node realm-reach/index.mjs <browser-exe> <label>
//   e.g. node realm-reach/index.mjs "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" edge-159-win11
// Output: research/emulation/probes/realm-reach-<label>.json (raw probe output)
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { RESEARCH } from '../lib/fetch-cached.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const [exe, label] = process.argv.slice(2);
if (!exe || !label) { console.error('usage: index.mjs <browser-exe> <label>'); process.exit(2); }
const PRELOAD = 'globalThis.__devicelabPreload = { t: Date.now() };';
const REALMS = ['window', 'iframe-same-origin', 'iframe-cross-site', 'iframe-srcdoc', 'iframe-about-blank', 'popup',
  'dedicated-worker', 'nested-dedicated-worker', 'blob-worker', 'shared-worker', 'service-worker', 'audio-worklet', 'paint-worklet'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- static server + report sink ----------
let reports = [];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'POST' && url.pathname === '/report') {
    let body = ''; for await (const c of req) body += c;
    try { reports.push({ ...JSON.parse(body), origin: req.headers.origin || req.headers.host }); } catch {}
    res.writeHead(204, { 'access-control-allow-origin': '*' }); return res.end();
  }
  const file = path.join(here, 'pages', url.pathname === '/' ? 'index.html' : path.basename(url.pathname));
  if (!existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store', 'service-worker-allowed': '/' });
  res.end(await readFile(file));
});
await new Promise((r) => server.listen(0, '::', r));
const PORT = server.address().port;

// ---------- CDP client ----------
class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = [];
    ws.onmessage = (ev) => { const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) { const { res, rej } = this.pending.get(m.id); this.pending.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); }
      else this.handlers.forEach((h) => h(m)); }; }
  send(method, params = {}, sessionId) { const id = ++this.id; this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((res, rej) => { this.pending.set(id, { res, rej }); setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error(`timeout ${method}`)); } }, 15000); }); }
  on(h) { this.handlers.push(h); }
}

function decodePngPixel(buf, x, y) {
  let i = 8, w, h, bitDepth, colorType; const idat = [];
  while (i < buf.length) { const len = buf.readUInt32BE(i); const type = buf.toString('ascii', i + 4, i + 8); const data = buf.subarray(i + 8, i + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bitDepth = data[8]; colorType = data[9]; }
    if (type === 'IDAT') idat.push(data); i += 12 + len; }
  if (bitDepth !== 8 || ![2, 6].includes(colorType)) return null;
  const bpp = colorType === 6 ? 4 : 3; const raw = zlib.inflateSync(Buffer.concat(idat)); const stride = w * bpp;
  const out = Buffer.alloc(h * stride); let prev = Buffer.alloc(stride);
  for (let r = 0; r < h; r++) { const f = raw[r * (stride + 1)]; const line = raw.subarray(r * (stride + 1) + 1, (r + 1) * (stride + 1)); const cur = Buffer.alloc(stride);
    for (let c = 0; c < stride; c++) { const a = c >= bpp ? cur[c - bpp] : 0, b = prev[c], cc = c >= bpp ? prev[c - bpp] : 0;
      const p = a + b - cc, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - cc);
      cur[c] = (line[c] + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : cc][f]) & 255; }
    cur.copy(out, r * stride); prev = cur; }
  const o = (y * w + x) * bpp; return [out[o], out[o + 1], out[o + 2]];
}

async function run(variant) {
  reports = [];
  const profile = await mkdtemp(path.join(os.tmpdir(), 'devicelab-reach-'));
  const proc = spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
  let wsUrl;
  for (let t = 0; t < 100 && !wsUrl; t++) { await sleep(200); const f = path.join(profile, 'DevToolsActivePort');
    if (existsSync(f)) { const [port, p] = (await readFile(f, 'utf8')).trim().split(/\r?\n/); if (p) wsUrl = `ws://127.0.0.1:${port}${p}`; } }
  if (!wsUrl) throw new Error('browser did not start');
  const ws = new WebSocket(wsUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  const cdp = new CDP(ws);
  const version = await cdp.send('Browser.getVersion');
  const attached = [];
  const pageSessions = [];
  const steps = [];
  const sessionOf = new Map();
  const autoAttach = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
  cdp.on(async (m) => {
    if (m.method !== 'Target.attachedToTarget') return;
    const { sessionId, targetInfo } = m.params; const type = targetInfo.type;
    attached.push({ type, url: targetInfo.url });
    try {
      if (variant === 'cdp-autoattach-preload') {
        const t0 = Date.now();
        if (type === 'page' || type === 'iframe') {
          await cdp.send('Page.enable', {}, sessionId);
          await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PRELOAD, runImmediately: true }, sessionId);
        } else if (type === 'service_worker') {
          // Awaiting Runtime.evaluate on a paused service worker does not return before the
          // worker runs (observed: no response), so queue it and resume; the probe records
          // whether the queued evaluation still lands before the first statement.
          cdp.send('Runtime.evaluate', { expression: PRELOAD }, sessionId).then(() => steps.push({ type, url: targetInfo.url, evaluateReturnedMs: Date.now() - t0 })).catch((e) => steps.push({ type, url: targetInfo.url, error: String(e) }));
        } else if (/worker|worklet/.test(type)) await cdp.send('Runtime.evaluate', { expression: PRELOAD }, sessionId);
        steps.push({ type, url: targetInfo.url, preloadMs: Date.now() - t0 });
      }
      if (type === 'page') { pageSessions.push(sessionId); sessionOf.set(targetInfo.targetId, sessionId); }
      await cdp.send('Target.setAutoAttach', autoAttach, sessionId).catch(() => {});
      await cdp.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {});
    } catch (e) { attached.push({ type, error: String(e) }); }
  });
  await cdp.send('Target.setAutoAttach', autoAttach);
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  for (let t = 0; t < 50 && !sessionOf.has(targetId); t++) await sleep(100);
  const ps = sessionOf.get(targetId);
  await sleep(500);
  await cdp.send('Page.navigate', { url: `http://localhost:${PORT}/index.html` }, ps);
  await sleep(4000);
  // popup needs a user gesture
  await cdp.send('Runtime.evaluate', { expression: 'openPopup()', userGesture: true }, ps).catch(() => {});
  await sleep(4000);
  // paint worklet pixel
  let paint = null;
  try {
    const s = ps;
    const r = await cdp.send('Runtime.evaluate', { expression: 'JSON.stringify(document.getElementById("paint").getBoundingClientRect())', returnByValue: true }, s);
    const rect = JSON.parse(r.result.value);
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 } }, s);
    const px = decodePngPixel(Buffer.from(shot.data, 'base64'), Math.floor(rect.width / 2), Math.floor(rect.height / 2));
    paint = { pixel: px, preloadFirst: px ? (px[1] > 200 && px[0] < 60 ? true : px[0] > 200 && px[1] < 60 ? false : null) : null };
  } catch (e) { paint = { error: String(e) }; }
  await cdp.send('Browser.close').catch(() => {});
  ws.close(); await sleep(1000); try { proc.kill(); } catch {}
  await rm(profile, { recursive: true, force: true }).catch(() => {});
  const byRealm = {};
  for (const realm of REALMS) {
    const rs = reports.filter((r) => r.realm === realm);
    byRealm[realm] = realm === 'paint-worklet' ? paint : rs.length ? { preloadFirst: rs.every((r) => r.preloadFirst === true) ? true : rs.some((r) => r.preloadFirst === true) ? 'mixed' : rs[0].preloadFirst, reports: rs.length, ...(rs[0].error ? { error: rs[0].error } : {}) } : { preloadFirst: null, reports: 0, note: 'realm did not report' };
  }
  return { variant, steps, browser: version.product, userAgent: version.userAgent, protocolVersion: version.protocolVersion, attachedTargets: attached, realms: byRealm };
}

const results = [];
for (const v of ['baseline-no-preload', 'cdp-autoattach-preload']) results.push(await run(v));
server.close();
const out = { probe: 'realm-reach', runner: 'tools/collectors/realm-reach/index.mjs', pages: 'tools/collectors/realm-reach/pages/', host: 'dev-win11-local', date: new Date().toISOString().slice(0, 10), headless: 'new', label, preload: PRELOAD, results };
await mkdir(path.join(RESEARCH, 'emulation', 'probes'), { recursive: true });
const file = path.join(RESEARCH, 'emulation', 'probes', `realm-reach-${label}.json`);
await writeFile(file, JSON.stringify(out, null, 2) + '\n');
for (const r of results) { console.log(r.variant, r.browser); for (const [k, v] of Object.entries(r.realms)) console.log('  ', k.padEnd(26), JSON.stringify(v)); }
