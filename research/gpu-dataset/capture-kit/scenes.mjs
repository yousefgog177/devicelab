// devicelab GPU capture kit 0.3.0: DOM reference scenes rendered through runner screenshots (run-cdp.mjs --scenes).
// The in-page kit (kit.js) reads back canvas, WebGL and WebGPU scenes itself. Scenes drawn by the page compositor (text,
// layout, CSS colour, compositing, SVG, form controls, scrollbars, <img> decoding) cannot be read back from the page, so
// the runner renders each one with Emulation.setDeviceMetricsOverride at every DPR the manifest lists, waits for fonts
// and two frames, takes Page.captureScreenshot (PNG, fromSurface) and hashes the decoded RGBA pixels.
//
// Node built-ins only: the PNG is decoded with node:zlib (8-bit greyscale, RGB, grey+alpha or RGBA, non-interlaced,
// which covers Chromium screenshots). The RGBA hash has the same definition as the in-page rgbaSha256: SHA-256 over
// tightly packed 8-bit RGBA rows, top row first.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SCENES_DIR = path.join(here, 'scenes');
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- PNG decoding ----------
export function decodePng(buf) {
  const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
  if (buf.length < 8 || SIG.some((b, i) => buf[i] !== b)) throw new Error('not a PNG');
  let off = 8, w = 0, h = 0, depth = 0, ctype = 0, interlace = 0; const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off); const type = buf.toString('latin1', off + 4, off + 8); const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; interlace = data[12]; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[ctype];
  if (depth !== 8 || !channels || interlace) throw new Error(`unsupported PNG (bit depth ${depth}, colour type ${ctype}, interlace ${interlace})`);
  const raw = inflateSync(Buffer.concat(idat)); const stride = w * channels;
  if (raw.length < h * (stride + 1)) throw new Error('truncated PNG data');
  const px = Buffer.alloc(h * stride); const bpp = channels;
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)]; const src = y * (stride + 1) + 1; const dst = y * stride; const up = dst - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[dst + x - bpp] : 0; const b = y ? px[up + x] : 0; const c = y && x >= bpp ? px[up + x - bpp] : 0; const v = raw[src + x];
      let p;
      if (f === 0) p = v; else if (f === 1) p = v + a; else if (f === 2) p = v + b; else if (f === 3) p = v + ((a + b) >> 1);
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); p = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      else throw new Error(`bad PNG filter ${f}`);
      px[dst + x] = p & 255;
    }
  }
  if (ctype === 6) return { width: w, height: h, rgba: px };
  const rgba = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    if (ctype === 2) { rgba[i * 4] = px[i * 3]; rgba[i * 4 + 1] = px[i * 3 + 1]; rgba[i * 4 + 2] = px[i * 3 + 2]; rgba[i * 4 + 3] = 255; }
    else if (ctype === 0) { rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = px[i]; rgba[i * 4 + 3] = 255; }
    else { rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = px[i * 2]; rgba[i * 4 + 3] = px[i * 2 + 1]; }
  }
  return { width: w, height: h, rgba };
}
export const rgbaSha256 = (rgba) => sha256(rgba);

// ---------- scene table ----------
// DOM scenes of reference/scenes/manifest.json with a page in scenes/. variants: rendered once per variant (key
// render.<scene>.<variantId>@<dpr>x). layout-zoom renders the fractional-boxes page with page zoom emulated through the
// device scale factor (dpr x zoom) and a CSS viewport of viewport / zoom (rounded to whole CSS px): Chromium applies
// page zoom and the device scale factor through the same zoom factor (use-zoom-for-dsf), but this is not the browser's
// zoom UI, and window.devicePixelRatio reads dpr x zoom as it does under browser zoom.
export const DOM_SCENES = {
  'text-latin-sizes': {}, 'text-latin-fractional-sizes': {}, 'text-cjk': {}, 'text-arabic-hebrew-bidi': {}, 'text-indic': {}, 'text-emoji': {}, 'text-on-transparent-layers': {}, 'text-synthetic-styles': {},
  'layout-fractional-boxes': {}, 'layout-borders-hairline': {}, 'layout-flex-grid-rounding': {},
  'layout-zoom': { page: 'layout-fractional-boxes.html', variants: [{ id: 'zoom-90', zoom: 0.9 }, { id: 'zoom-110', zoom: 1.1 }, { id: 'zoom-125', zoom: 1.25 }],
    method: 'page zoom emulated: deviceScaleFactor = dpr x zoom, CSS viewport = round(viewport / zoom); the layout-fractional-boxes page' },
  'color-css-wide-gamut': {}, 'color-gradients-banding': { note: 'CSS version; kit.js renders the Canvas 2D proxy in-page (variantId canvas2d-gradients)' },
  'images-formats': {}, 'images-icc-profiles': {}, 'images-scaling': {}, 'images-animated-first-frame': {},
  'compositing-blend-modes': { note: 'CSS version; kit.js renders the Canvas 2D proxy in-page (variantId canvas2d-composite-ops)' }, 'compositing-filters': {}, 'compositing-transforms-3d': {},
  'svg-basic': {}, 'form-controls-default': {}, 'scrollbars-overflow': {},
};
// Manifest scenes read back in-page by kit.js (browserCapture.layers.pixels), not by screenshot.
export const IN_PAGE_SCENES = new Set(['canvas2d-paths', 'canvas2d-images-filters', 'canvas2d-p3', 'webgl-triangles-msaa', 'webgl-precision', 'webgl-texture-filtering', 'webgpu-basic']);
export const IMPLEMENTATION = 'kit-v0.3-dom';

export function loadManifest(file) {
  const bytes = readFileSync(file); const m = JSON.parse(bytes.toString('utf8'));
  return { manifest: m, sha256: sha256(bytes) };
}
export const sceneKey = (scene, variantId, dpr, gpuPath) => `render.${scene}${variantId ? `.${variantId}` : ''}@${dpr}x${gpuPath && gpuPath !== 'hardware' ? `.${gpuPath}` : ''}`;
export const pngName = (scene, variantId, dpr, gpuPath) => `${scene}${variantId ? `--${variantId}` : ''}@${dpr}x${gpuPath && gpuPath !== 'hardware' ? `.${gpuPath}` : ''}.png`;

// filter: null (every DOM scene) or a list of scene ids; dprOverride: null or a list of DPRs
export function planScenes(manifest, { filter = null, dprOverride = null, gpuPath = 'hardware' } = {}) {
  const plan = [], skipped = [];
  for (const s of manifest.scenes) {
    if (filter && !filter.includes(s.scene)) continue;
    const d = DOM_SCENES[s.scene];
    if (!d) { skipped.push({ scene: s.scene, reason: IN_PAGE_SCENES.has(s.scene) ? 'read back in-page by kit.js (browserCapture.layers.pixels), not by screenshot' : s.category === 'canvas2d' ? 'Canvas 2D scene: belongs in kit.js (in-page readback) and is not implemented there yet' : 'no DOM scene page in capture-kit/scenes/' }); continue; }
    if (!(s.gpuPaths ?? []).includes(gpuPath)) { skipped.push({ scene: s.scene, reason: `manifest gpuPaths ${JSON.stringify(s.gpuPaths)} do not include ${gpuPath}` }); continue; }
    const page = d.page ?? `${s.scene}.html`; const pageBytes = readFileSync(path.join(SCENES_DIR, page));
    plan.push({ scene: s.scene, category: s.category, page, pageSha256: sha256(pageBytes), viewport: s.viewport, dprs: dprOverride ?? s.dpr, variants: d.variants ?? [null], method: d.method ?? null, note: d.note ?? null });
  }
  if (filter) for (const f of filter) if (!manifest.scenes.some((s) => s.scene === f)) skipped.push({ scene: f, reason: 'not in reference/scenes/manifest.json' });
  return { plan, skipped };
}

// ---------- rendering ----------
const PAGE_PROBE = `(async () => {
  const s = window.__devicelabScene;
  if (!s || !s.ready) throw new Error('page has no window.__devicelabScene');
  const details = await s.ready;
  await document.fonts.ready;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const probes = [...document.querySelectorAll('[data-fp]')].map((e) => { const cs = getComputedStyle(e); return { label: e.dataset.fp, computedFamily: cs.fontFamily, computedSize: cs.fontSize, lang: e.closest('[lang]')?.getAttribute('lang') ?? null }; });
  return { scene: s.scene, version: s.version, details, probes, devicePixelRatio, innerWidth, innerHeight, fontFaceSetSize: document.fonts.size, fontFaceSetStatus: document.fonts.status };
})()`;

// Platform fonts (CSS.getPlatformFontsForNode) used for the text of an element and its descendants, merged by face.
async function platformFonts(send, sid, nodeId) {
  const desc = (await send('DOM.querySelectorAll', { nodeId, selector: '*' }, sid)).result?.nodeIds ?? [];
  const faces = new Map();
  for (const n of [nodeId, ...desc]) {
    const r = (await send('CSS.getPlatformFontsForNode', { nodeId: n }, sid)).result?.fonts ?? [];
    for (const f of r) { const k = `${f.familyName}\u0000${f.postScriptName ?? ''}`; const e = faces.get(k) ?? { familyName: f.familyName, postScriptName: f.postScriptName ?? null, isCustomFont: !!f.isCustomFont, glyphCount: 0 }; e.glyphCount += f.glyphCount ?? 0; faces.set(k, e); }
  }
  return [...faces.values()].sort((a, b) => b.glyphCount - a.glyphCount || (a.familyName < b.familyName ? -1 : 1));
}

async function evaluate(send, sid, expression, timeoutMs) {
  const r = await Promise.race([send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sid), sleep(timeoutMs).then(() => ({ timeout: true }))]);
  if (r.timeout) throw new Error(`evaluate timed out after ${timeoutMs} ms`);
  if (r.error) throw new Error(`CDP ${r.error.message}`);
  if (r.result?.exceptionDetails) throw new Error(`page exception: ${(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text ?? '').slice(0, 300)}`);
  return r.result?.result?.value;
}

async function navigate(send, sid, url) {
  const r = await send('Page.navigate', { url }, sid);
  if (r.error || r.result?.errorText) throw new Error(`navigation failed: ${r.error?.message ?? r.result.errorText}`);
  for (let i = 0; i < 400; i++) { // up to 20 s
    const s = await send('Runtime.evaluate', { expression: 'document.readyState + "|" + location.href', returnByValue: true }, sid);
    const v = s.result?.result?.value ?? '';
    if (v.startsWith('complete|') && v.slice(9) === url) return;
    await sleep(50);
  }
  throw new Error('page did not finish loading in 20 s');
}

// Settling. A static page is not final at its first frame: transformed layers are re-rasterised at their final scale
// for up to about 2 s (compositing-transforms-3d at DPR 1.5 on Edge 159), and image and native-theme repaints can land
// a few hundred ms late. A screenshot is accepted when SETTLE_RUN consecutive captures, SETTLE_GAP_MS apart (plus two
// frames), decode to the same RGBA hash; after MAX_SHOTS captures the last one is kept and marked unstable.
export const SETTLE = { initialMs: 300, gapMs: 200, run: 3, maxShots: 12 };
const twoFrames = 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))';
async function stableScreenshot(send, sid) {
  const hashes = []; let run = 0, last = null;
  await sleep(SETTLE.initialMs);
  for (let i = 0; i < SETTLE.maxShots; i++) {
    const r = await send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }, sid);
    if (!r.result?.data) throw new Error(`captureScreenshot failed: ${r.error?.message ?? 'no data'}`);
    const png = Buffer.from(r.result.data, 'base64'); const img = decodePng(png); const h = rgbaSha256(img.rgba);
    run = last && last.hash === h ? run + 1 : 1; last = { png, img, hash: h }; hashes.push(h);
    if (run >= SETTLE.run) break;
    if (i + 1 < SETTLE.maxShots) { await evaluate(send, sid, twoFrames, 10000); await sleep(SETTLE.gapMs); }
  }
  return { ...last, shots: hashes.length, stable: run >= SETTLE.run, distinctHashes: new Set(hashes).size };
}

// plan: from planScenes; pageUrl(page) -> URL; sceneDir: folder for PNGs (<capture>/render); pngPrefix: path recorded in
// the capture (relative to the capture file). Returns { scenes, errors, totalMs }.
export async function renderScenes({ send: rawSend, sid, plan, pageUrl, sceneDir, pngPrefix, gpuPath, log = () => {} }) {
  const t0 = Date.now(); const scenes = [], errors = [];
  // every CDP call gets a deadline, so a stalled call becomes a recorded render error instead of a hung run
  const send = (method, params, s) => Promise.race([rawSend(method, params, s), sleep(30000).then(() => ({ error: { message: `${method} did not answer in 30 s` } }))]);
  for (const m of ['Page.enable', 'Runtime.enable', 'DOM.enable', 'CSS.enable']) await send(m, {}, sid);
  await send('Page.bringToFront', {}, sid);
  mkdirSync(sceneDir, { recursive: true });
  let stalled = null; // set when a CDP call misses its deadline: the tab no longer answers, later renders are not tried
  for (const p of plan) {
    for (const v of p.variants) {
      for (const dpr of p.dprs) {
        const ts = Date.now(); const zoom = v?.zoom ?? 1;
        const key = sceneKey(p.scene, v?.id, dpr, gpuPath);
        if (stalled) { errors.push({ key, scene: p.scene, ...(v ? { variantId: v.id } : {}), dpr, error: `not rendered: the tab stopped answering at ${stalled}` }); continue; }
        try {
          const cssW = Math.round(p.viewport[0] / zoom), cssH = Math.round(p.viewport[1] / zoom);
          const mr = await send('Emulation.setDeviceMetricsOverride', { width: cssW, height: cssH, deviceScaleFactor: dpr * zoom, mobile: false, screenWidth: cssW, screenHeight: cssH }, sid);
          if (mr.error) throw new Error(`setDeviceMetricsOverride: ${mr.error.message}`);
          await navigate(send, sid, pageUrl(p.page));
          const info = await evaluate(send, sid, PAGE_PROBE, 30000);
          const expected = p.page.replace(/\.html$/, ''); // layout-zoom renders the layout-fractional-boxes page
          if (info.scene !== expected) throw new Error(`page reports scene ${info.scene}, expected ${expected}`);
          // fonts: per data-fp element, and for the whole body
          const root = (await send('DOM.getDocument', { depth: 0 }, sid)).result.root.nodeId;
          const probeIds = (await send('DOM.querySelectorAll', { nodeId: root, selector: '[data-fp]' }, sid)).result?.nodeIds ?? [];
          const body = (await send('DOM.querySelector', { nodeId: root, selector: 'body' }, sid)).result?.nodeId;
          const probes = [];
          for (let i = 0; i < info.probes.length && i < probeIds.length; i++) probes.push({ ...info.probes[i], platformFonts: await platformFonts(send, sid, probeIds[i]) });
          const documentFonts = body ? await platformFonts(send, sid, body) : [];
          const shot = await stableScreenshot(send, sid);
          const file = pngName(p.scene, v?.id, dpr, gpuPath);
          writeFileSync(path.join(sceneDir, file), shot.png);
          const expectW = Math.round(cssW * dpr * zoom), expectH = Math.round(cssH * dpr * zoom);
          scenes.push({
            key, scene: p.scene, ...(v ? { variantId: v.id } : {}), implementation: IMPLEMENTATION,
            variant: `${IMPLEMENTATION}: scenes/${p.page} v${info.version}${v ? `, ${v.id}` : ''}${p.method ? ` (${p.method})` : ''}`,
            page: `scenes/${p.page}`, pageSha256: p.pageSha256, pageVersion: info.version,
            viewport: p.viewport, cssViewport: [cssW, cssH], dpr, ...(v?.zoom ? { zoom: v.zoom } : {}), deviceScaleFactor: dpr * zoom, gpuPath,
            width: shot.img.width, height: shot.img.height, rgbaSha256: shot.hash, pngSha256: sha256(shot.png), png: `${pngPrefix}/${file}`,
            screenshot: { shots: shot.shots, stable: shot.stable, distinctHashes: shot.distinctHashes, sizeAsExpected: shot.img.width === expectW && shot.img.height === expectH },
            fonts: { probes, document: documentFonts, fontFaceSetSize: info.fontFaceSetSize, fontFaceSetStatus: info.fontFaceSetStatus },
            details: { ...(info.details ?? {}), observed: { devicePixelRatio: info.devicePixelRatio, innerWidth: info.innerWidth, innerHeight: info.innerHeight }, ...(p.note ? { note: p.note } : {}) },
            capturedAt: new Date().toISOString(), timingMs: Date.now() - ts,
          });
          log(`${key} ${shot.hash.slice(0, 12)} ${shot.img.width}x${shot.img.height} shots ${shot.shots}${shot.stable ? '' : ' UNSTABLE'} ${Date.now() - ts} ms`);
        } catch (e) {
          errors.push({ key, scene: p.scene, ...(v ? { variantId: v.id } : {}), dpr, error: String(e.message ?? e).slice(0, 500) });
          if (/did not answer in/.test(String(e.message))) stalled = key;
          log(`${key} ERROR ${e.message}`);
        }
      }
    }
  }
  if (!stalled) await send('Emulation.clearDeviceMetricsOverride', {}, sid);
  return { scenes, errors, totalMs: Date.now() - t0 };
}
