// devicelab GPU capture kit: hosted submission page (submit.html), Phase 0 community flow.
// research/gpu-dataset/phase0-plan.md sections 5.1-5.3:
//   1 nothing runs until the contributor presses Start (kit.js is only loaded then);
//   2 the full result is shown: a summary, the raw JSON that would be uploaded, and the scene images;
//   3 a separate Submit step needs the explicit consent tick box; the consent text and its version come from
//     consent/v1.md (DRAFT pending legal review); declining or closing the page discards everything;
//   4 optional pseudonymous contributor key (off by default): when the contributor ticks the box, the page makes an
//     Ed25519 key pair with WebCrypto (private key non-extractable), keeps it in this origin's IndexedDB only, and signs
//     each upload body with it: headers DeviceLab-Contributor-Key (raw 32-byte public key) and
//     DeviceLab-Contributor-Signature (64-byte signature over the exact request body bytes), both base64url, as
//     packages/submissions/src/server.ts verifies them. The server stores only ck- + a hash of the public key. The key
//     holds no name or email; only the public key leaves the browser; "Forget my key" deletes the database; "Revoke
//     and forget" first asks the server to refuse the key from now on (POST <api>/contributor-keys/revoke, a body naming
//     the key's own id signed by the key), then deletes it. Browsers without Ed25519 in WebCrypto (or without
//     IndexedDB) do not see the option;
//   5 the response's submission id and random deletion token are shown for the contributor to copy.
// The page reads no personal data: no cookies, user-agent string or high-entropy client hints beyond the browser brand
// and major version and the OS platform version (cut to major.minor here and again by the server). It uses no storage
// unless the contributor opts in to the contributor key (item 4), and then only for that key.
// Endpoint: ?endpoint=<url> or <meta name="devicelab-endpoint">; default http://127.0.0.1:8788/v1/submissions (the
// local `node packages/submissions/dist/cli.js serve` default port). The server must list the page origin in
// allowedOrigins for the browser to read its answer.
// Kit build hash: SHA-256 of the concatenated kit files (KIT_FILES, as run-cdp.mjs does for its files). The upload is
// marked signed only when kit-release.json next to the page names the same hash (with its minisign signature);
// otherwise the server refuses the build and the page says so.
// pageOrigin: a category only, never the URL, host name or port: 'file' for file://, 'http-loopback-coop-coep' for the
// loopback COOP/COEP server (serve.mjs, cross-origin isolated), 'https-hosted' for an https: page on a host that is not
// loopback. Any other origin (plain http: on a non-loopback host, loopback without isolation) sends none.
// Outside a browser (no `window`) only the pure helpers are exposed as globalThis.__devicelabSubmitPure, for tests.
'use strict';
(() => {
  const SCHEMA_VERSION = '0.2.1';
  const LICENCE = 'CDLA-Permissive-2.0';
  const CONSENT_FILE = 'consent/v1.md';
  const KIT_FILES = ['kit.js', 'submit.html', 'submit.js'];
  const DEFAULT_ENDPOINT = 'http://127.0.0.1:8788/v1/submissions';
  const CONTRIBUTOR_KEY_HEADER = 'DeviceLab-Contributor-Key';
  const CONTRIBUTOR_SIGNATURE_HEADER = 'DeviceLab-Contributor-Signature';
  const ED25519 = { name: 'Ed25519' };
  const REVOKE_ACTION = 'revoke-contributor-key';

  const PCI_VENDORS = { nvidia: '0x10de', amd: '0x1002', ati: '0x1002', intel: '0x8086', apple: '0x106b', qualcomm: '0x5143', arm: '0x13b5', microsoft: '0x1414' };

  /** PCI vendor and device ids and the ANGLE backend from the unmasked WebGL renderer (and WebGPU adapter vendor). */
  function parseGpu(renderer, webgpuVendor) {
    const r = typeof renderer === 'string' ? renderer : '';
    const dev = /\(0x([0-9a-f]{4,8})\)/i.exec(r);
    const pciDevice = dev ? `0x${dev[1].slice(-4).toLowerCase()}` : null;
    const lower = r.toLowerCase();
    let pciVendor = null;
    for (const [name, id] of Object.entries(PCI_VENDORS)) if (lower.includes(name)) { pciVendor = id; break; }
    if (!pciVendor && typeof webgpuVendor === 'string') pciVendor = PCI_VENDORS[webgpuVendor.toLowerCase()] ?? null;
    const angle = /swiftshader/i.test(r) ? 'swiftshader'
      : /direct3d11|d3d11/i.test(r) ? 'd3d11'
      : /direct3d9|d3d9/i.test(r) ? 'd3d9'
      : /vulkan/i.test(r) ? 'vulkan'
      : /metal/i.test(r) ? 'metal'
      : /opengl es/i.test(r) ? 'gles'
      : /opengl/i.test(r) ? 'gl'
      : 'unknown';
    return { pciVendor, pciDevice, angle };
  }

  /** Browser name and major version from client-hint brands (no user-agent string). */
  function browserOf(brands) {
    const list = Array.isArray(brands) ? brands : [];
    const pick = (rx) => list.find((b) => rx.test(String(b.brand)));
    const known = [[/Microsoft Edge/i, 'edge'], [/Brave/i, 'brave'], [/Google Chrome/i, 'chrome'], [/Chromium/i, 'chromium']];
    for (const [rx, name] of known) {
      const b = pick(rx);
      if (b && /^\d+$/.test(String(b.version))) return { name, version: String(b.version) };
    }
    return { name: 'other', version: '0' };
  }

  function osOf(platform, platformVersion) {
    const p = String(platform ?? '').toLowerCase();
    const name = p.startsWith('win') ? 'windows' : p.startsWith('mac') ? 'macos' : p.includes('chrome') ? 'chromeos'
      : p.startsWith('android') ? 'android' : p.startsWith('linux') ? 'linux' : 'unknown';
    const v = /^\d+(\.\d+)?/.exec(String(platformVersion ?? ''));
    return { name, version: v ? v[0] : 'unknown' };
  }

  /** localhost, *.localhost, 127.0.0.0/8 and [::1]: the hosts serve.mjs and the local server run on. */
  function isLoopbackHost(hostname) {
    const h = String(hostname ?? '').toLowerCase();
    return h === 'localhost' || h.endsWith('.localhost') || h === '[::1]' || h === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
  }

  /** The pageOrigin category of the page (see the header); never the URL or host name. */
  function pageOriginOf(env, browserCapture) {
    if (env.protocol === 'file') return 'file';
    if (env.loopback) return browserCapture?.crossOriginIsolated ? 'http-loopback-coop-coep' : undefined;
    return env.protocol === 'https' ? 'https-hosted' : undefined;
  }

  /**
   * The upload document for a kit result. `consent` must say agreed: true; the consent block, licence and text
   * version are only added here, after the tick box.
   */
  function buildSubmission({ browserCapture, kit, env = {}, consent, date }) {
    if (!consent || consent.agreed !== true) throw new Error('the consent tick box is required before Submit');
    if (typeof consent.consentTextVersion !== 'string' || !consent.consentTextVersion)
      throw new Error('the consent text version is unknown');
    const A = browserCapture?.layers?.A ?? {};
    const gl = A.webgl2?.available !== false && A.webgl2?.unmaskedRenderer ? A.webgl2 : A.webgl1 ?? {};
    const gpu = parseGpu(gl.unmaskedRenderer, A.webgpu?.default?.info?.vendor);
    const os = osOf(env.platform, env.platformVersion);
    const pageOrigin = pageOriginOf(env, browserCapture);
    return {
      schemaVersion: SCHEMA_VERSION,
      kit: {
        version: kit.version,
        buildSha256: kit.buildSha256,
        files: KIT_FILES,
        signed: kit.signed === true,
        ...(kit.signed === true && typeof kit.signature === 'string' ? { signature: kit.signature } : {}),
      },
      consent: {
        mode: 'community-opt-in',
        personalDataCollected: false,
        uploaded: true,
        licence: LICENCE,
        consentTextVersion: consent.consentTextVersion,
      },
      metadata: {
        capturedAt: String(date ?? new Date().toISOString()).slice(0, 10),
        // Schema 0.2.1 requires host.gpu: a source an devicelab profile cannot relabel. A web page has none, so it says
        // so (the native helper or a runner fills it for owner and partner captures).
        host: { label: 'community', isReference: false, os, gpu: { source: 'unavailable', pciVendor: null, pciDevice: null, driverVersion: null } },
        browser: browserOf(env.brands),
        launch: { headless: false, switches: [], ...(pageOrigin ? { pageOrigin } : {}) },
        gpu: { pciVendor: gpu.pciVendor, pciDevice: gpu.pciDevice, driverVendor: null, driverVersion: null },
        backend: {
          angle: gpu.angle,
          // Dawn's default backend is not readable from the page; Chromium uses D3D12 on Windows and Metal on macOS.
          webgpu: !A.webgpu?.default?.available ? 'unknown' : os.name === 'windows' ? 'd3d12' : os.name === 'macos' ? 'metal' : 'unknown',
          glImplementationParts: null,
          skiaBackendType: null,
        },
      },
      browserCapture,
      pageError: null,
    };
  }

  /** Short summary lines of a kit result. */
  function summarise(browserCapture) {
    const A = browserCapture?.layers?.A ?? {};
    const gpu = parseGpu(A.webgl2?.unmaskedRenderer ?? A.webgl1?.unmaskedRenderer, A.webgpu?.default?.info?.vendor);
    const scenes = browserCapture?.layers?.pixels?.scenes ?? [];
    return [
      ['Kit version', browserCapture?.kitVersion ?? '?'],
      ['WebGL renderer', A.webgl2?.unmaskedRenderer ?? A.webgl1?.unmaskedRenderer ?? 'not available'],
      ['PCI vendor / device', `${gpu.pciVendor ?? '?'} / ${gpu.pciDevice ?? '?'}`],
      ['ANGLE backend', gpu.angle],
      ['WebGPU', A.webgpu?.default?.available ? `${A.webgpu.default.info?.vendor ?? '?'} ${A.webgpu.default.info?.architecture ?? ''}`.trim() : 'not available'],
      ['Scenes rendered', String(scenes.length)],
      ['Mode', `${browserCapture?.mode ?? '?'} (cross-origin isolated: ${browserCapture?.crossOriginIsolated === true})`],
      ['Run time', `${browserCapture?.totalMs ?? '?'} ms`],
      ['Probe errors', String(Object.keys(browserCapture?.errors ?? {}).length)],
    ];
  }

  function parseConsentText(text) {
    const version = /^consentTextVersion:\s*(\S+)\s*$/m.exec(text)?.[1] ?? null;
    const status = /^status:\s*(\S+)/m.exec(text)?.[1] ?? null;
    return { version, status, body: text.replace(/^<!--[\s\S]*?-->\s*/, '') };
  }

  const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  /** Unpadded base64url of bytes (an ArrayBuffer or a view), without btoa so it also runs outside a browser. */
  function base64url(buf) {
    const b = ArrayBuffer.isView(buf) ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) : new Uint8Array(buf);
    let out = '';
    for (let i = 0; i < b.length; i += 3) {
      const n = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
      out += B64URL[(n >> 18) & 63] + B64URL[(n >> 12) & 63];
      if (i + 1 < b.length) out += B64URL[(n >> 6) & 63];
      if (i + 2 < b.length) out += B64URL[n & 63];
    }
    return out;
  }

  /** Whether `subtle` can make and use Ed25519 keys; the contributor-key option is hidden otherwise. */
  async function contributorKeySupported(subtle) {
    if (!subtle || typeof subtle.generateKey !== 'function') return false;
    try {
      const k = await subtle.generateKey(ED25519, false, ['sign', 'verify']);
      const sig = await subtle.sign(ED25519, k.privateKey, new Uint8Array(1));
      const raw = await subtle.exportKey('raw', k.publicKey);
      return sig.byteLength === 64 && raw.byteLength === 32;
    } catch {
      return false;
    }
  }

  /** A new contributor key pair; the private key is not extractable, so not even the page can read it out. */
  const newContributorKey = (subtle) => subtle.generateKey(ED25519, false, ['sign', 'verify']);

  /** The two headers the server verifies: the raw public key and a signature over the exact body bytes, base64url. */
  async function contributorHeaders(subtle, keyPair, bodyBytes) {
    const [raw, sig] = await Promise.all([subtle.exportKey('raw', keyPair.publicKey), subtle.sign(ED25519, keyPair.privateKey, bodyBytes)]);
    return { [CONTRIBUTOR_KEY_HEADER]: base64url(raw), [CONTRIBUTOR_SIGNATURE_HEADER]: base64url(sig) };
  }

  /** The id the server records for a key: ck- + the first 32 hex of SHA-256 over the raw public key. */
  async function contributorIdOf(subtle, publicKey) {
    const raw = await subtle.exportKey('raw', publicKey);
    const digest = new Uint8Array(await subtle.digest('SHA-256', raw));
    return `ck-${Array.from(digest.slice(0, 16), (x) => x.toString(16).padStart(2, '0')).join('')}`;
  }

  /** The revocation endpoint next to the submissions endpoint (<api>/submissions -> <api>/contributor-keys/revoke). */
  const revokeEndpointOf = (submissionsEndpoint) =>
    String(submissionsEndpoint).replace(/\/+$/, '').replace(/\/submissions$/, '') + '/contributor-keys/revoke';

  /** The signed request that revokes the key on the server: a body naming the key's own id, signed by that key. */
  async function revocationRequest(subtle, keyPair) {
    const id = await contributorIdOf(subtle, keyPair.publicKey);
    // ASCII JSON, so char codes are the UTF-8 bytes (no TextEncoder needed outside a browser)
    const bytes = Uint8Array.from(JSON.stringify({ action: REVOKE_ACTION, contributor: id }), (ch) => ch.charCodeAt(0));
    const headers = { 'Content-Type': 'application/json', ...(await contributorHeaders(subtle, keyPair, bytes)) };
    return { id, bytes, headers };
  }

  const pure = {
    SCHEMA_VERSION, LICENCE, KIT_FILES, DEFAULT_ENDPOINT, CONTRIBUTOR_KEY_HEADER, CONTRIBUTOR_SIGNATURE_HEADER,
    parseGpu, browserOf, osOf, isLoopbackHost, pageOriginOf, buildSubmission, summarise, parseConsentText,
    base64url, contributorKeySupported, newContributorKey, contributorHeaders, contributorIdOf, revokeEndpointOf,
    revocationRequest,
  };
  if (typeof window === 'undefined') { globalThis.__devicelabSubmitPure = pure; return; }

  // ---------- page ----------
  const $ = (id) => document.getElementById(id);
  const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
  const state = { result: null, kit: null, consent: null, env: null, keyPair: null };

  const endpoint = () => $('endpoint').value.trim() || DEFAULT_ENDPOINT;
  const setStatus = (text) => { $('run-status').textContent = text; };

  function initEndpoint() {
    const q = new URLSearchParams(location.search).get('endpoint');
    const meta = document.querySelector('meta[name="devicelab-endpoint"]')?.getAttribute('content');
    $('endpoint').value = q || meta || DEFAULT_ENDPOINT;
  }

  async function kitBuild(version) {
    const parts = await Promise.all(KIT_FILES.map(async (f) => new Uint8Array(await (await fetch(f, { cache: 'no-store' })).arrayBuffer())));
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
    const buildSha256 = hex(await crypto.subtle.digest('SHA-256', all));
    let release = null;
    try { const r = await fetch('kit-release.json', { cache: 'no-store' }); if (r.ok) release = await r.json(); } catch { release = null; }
    const signed = !!release && release.buildSha256 === buildSha256 && typeof release.minisig === 'string';
    return { version: signed && release.version ? release.version : version, buildSha256, signed, ...(signed ? { signature: release.minisig } : {}) };
  }

  async function environment() {
    const uad = navigator.userAgentData;
    let platformVersion = '';
    try { platformVersion = uad?.getHighEntropyValues ? (await uad.getHighEntropyValues(['platformVersion'])).platformVersion ?? '' : ''; } catch { platformVersion = ''; }
    return {
      brands: uad?.brands ?? [],
      platform: uad?.platform ?? '',
      platformVersion,
      protocol: location.protocol.replace(':', ''),
      loopback: isLoopbackHost(location.hostname),
    };
  }

  function loadKit() {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'kit.js';
      s.onload = () => (window.__devicelabCapture ? window.__devicelabCapture.then(resolve, reject) : reject(new Error('kit.js did not start')));
      s.onerror = () => reject(new Error('kit.js could not be loaded'));
      document.body.appendChild(s);
    });
  }

  function showResult(r) {
    const tbody = $('summary');
    tbody.replaceChildren();
    for (const [k, v] of summarise(r)) {
      const tr = document.createElement('tr');
      const th = document.createElement('th'); th.textContent = k;
      const td = document.createElement('td'); td.textContent = v;
      tr.append(th, td); tbody.appendChild(tr);
    }
    const preview = buildSubmission({ browserCapture: r, kit: state.kit, env: state.env, consent: { agreed: true, consentTextVersion: state.consent?.version ?? 'pending' } });
    $('raw').textContent = JSON.stringify(preview, null, 2);
    $('raw-size').textContent = `${new Blob([JSON.stringify(preview)]).size} bytes`;
    const box = $('scenes');
    box.replaceChildren();
    for (const s of r.layers?.pixels?.scenes ?? []) {
      if (typeof s.png !== 'string' || !s.png.startsWith('data:image/png;base64,')) continue;
      const fig = document.createElement('figure');
      const img = document.createElement('img'); img.src = s.png; img.alt = `${s.scene} ${s.variantId ?? ''}`.trim(); img.width = Math.min(256, s.width ?? 256);
      const cap = document.createElement('figcaption'); cap.textContent = `${s.scene}${s.variantId ? ` (${s.variantId})` : ''} ${s.width}x${s.height}`;
      fig.append(img, cap); box.appendChild(fig);
    }
    $('kit-build').textContent = `${state.kit.buildSha256} (${state.kit.signed ? 'signed release' : 'NOT a signed release: the server will refuse it'})`;
    $('result').hidden = false;
    $('consent-step').hidden = false;
  }

  async function start() {
    $('start').disabled = true;
    setStatus('running the capture locally; nothing is sent…');
    try {
      const [consentText, env] = await Promise.all([fetch(CONSENT_FILE, { cache: 'no-store' }).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`consent text: HTTP ${r.status}`)))), environment()]);
      state.consent = parseConsentText(consentText);
      state.env = env;
      $('consent-text').textContent = state.consent.body;
      $('consent-version').textContent = `${state.consent.version ?? 'unknown'}${state.consent.status ? ` (${state.consent.status})` : ''}`;
      const r = await loadKit();
      state.result = r;
      state.kit = await kitBuild(r.kitVersion);
      setStatus(`done in ${r.totalMs} ms; review the result below. Nothing has been sent.`);
      showResult(r);
    } catch (e) {
      setStatus(`the capture failed: ${e?.message ?? e}`);
      $('start').disabled = false;
    }
  }

  function discard() {
    state.result = null; state.kit = null;
    for (const id of ['summary', 'scenes']) $(id).replaceChildren();
    $('raw').textContent = '';
    $('agree').checked = false;
    $('submit').disabled = true;
    $('result').hidden = true;
    $('consent-step').hidden = true;
    setStatus('discarded: nothing was sent. Reload the page to run again.');
  }

  async function submit() {
    if (!state.result || !$('agree').checked) return;
    $('submit').disabled = true;
    $('submit-status').textContent = 'sending…';
    try {
      const doc = buildSubmission({ browserCapture: state.result, kit: state.kit, env: state.env, consent: { agreed: true, consentTextVersion: state.consent?.version } });
      // The signature covers these exact bytes, so they are what is sent.
      const bytes = new TextEncoder().encode(JSON.stringify(doc));
      const headers = { 'Content-Type': 'application/json' };
      const keyed = !!state.keyPair && $('contributor-opt').checked;
      if (keyed) Object.assign(headers, await contributorHeaders(crypto.subtle, state.keyPair, bytes));
      const res = await fetch(endpoint(), { method: 'POST', headers, body: bytes, credentials: 'omit', referrerPolicy: 'no-referrer' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        $('submit-status').textContent = `refused (${res.status} ${body.error ?? ''}): ${(body.reasons ?? []).join('; ')}`;
        $('submit').disabled = false;
        return;
      }
      $('submission-id').value = body.submissionId ?? '';
      $('deletion-token').value = body.deletionToken ?? '';
      $('submit-status').textContent = `received ${body.receivedDate ?? ''}, state ${body.state ?? '?'}${body.flags?.length ? `, flags ${body.flags.join(', ')}` : ''}${keyed ? ', signed with your contributor key' : ''}`;
      $('receipt').hidden = false;
    } catch (e) {
      $('submit-status').textContent = `could not reach ${endpoint()}: ${e?.message ?? e}`;
      $('submit').disabled = false;
    }
  }

  // ---------- optional contributor key (item 4) ----------
  // Stored as the CryptoKeyPair itself (structured clone) in this origin's IndexedDB; nothing is opened or created
  // there until the contributor opts in, or a key from an earlier opt-in exists.
  const KEY_DB = 'devicelab-contributor-key';
  const KEY_STORE = 'keys';
  const KEY_ID = 'contributor';

  function keyDb(mode, op) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(KEY_DB, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(KEY_STORE);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction(KEY_STORE, mode);
        const req = op(tx.objectStore(KEY_STORE));
        tx.oncomplete = () => { db.close(); resolve(req.result); };
        tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
      };
    });
  }

  async function keyDbExists() {
    if (typeof indexedDB.databases !== 'function') return false;
    try { return (await indexedDB.databases()).some((d) => d.name === KEY_DB); } catch { return false; }
  }

  const setKeyStatus = (text) => { $('contributor-status').textContent = text; };

  async function showKey() {
    const has = !!state.keyPair;
    $('forget-key').disabled = !has;
    $('revoke-key').disabled = !has;
    setKeyStatus(has ? `your contributor id on the server: ${await contributorIdOf(crypto.subtle, state.keyPair.publicKey)}` : 'no contributor key in this browser');
  }

  async function initContributorKey() {
    if (!window.isSecureContext || !window.indexedDB || !(await contributorKeySupported(window.crypto?.subtle))) return;
    $('contributor').hidden = false;
    if (await keyDbExists()) {
      try { state.keyPair = (await keyDb('readonly', (s) => s.get(KEY_ID))) ?? null; } catch { state.keyPair = null; }
    }
    $('contributor-opt').checked = !!state.keyPair;
    await showKey();
  }

  async function toggleContributorKey() {
    if (!$('contributor-opt').checked) { setKeyStatus('your next upload is sent without the key (it stays in this browser until you forget it)'); return; }
    try {
      if (!state.keyPair) {
        const k = await newContributorKey(crypto.subtle);
        await keyDb('readwrite', (s) => s.put(k, KEY_ID));
        state.keyPair = k;
      }
      await showKey();
    } catch (e) {
      $('contributor-opt').checked = false;
      setKeyStatus(`could not keep a key in this browser: ${e?.message ?? e}`);
    }
  }

  async function forgetContributorKey() {
    state.keyPair = null;
    $('contributor-opt').checked = false;
    await new Promise((resolve) => { const r = indexedDB.deleteDatabase(KEY_DB); r.onsuccess = r.onerror = r.onblocked = () => resolve(); });
    await showKey();
    setKeyStatus('key deleted from this browser; later uploads cannot be linked to earlier ones');
  }

  async function revokeContributorKey() {
    if (!state.keyPair) return;
    try {
      const { bytes, headers } = await revocationRequest(crypto.subtle, state.keyPair);
      const res = await fetch(revokeEndpointOf(endpoint()), { method: 'POST', headers, body: bytes, credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!res.ok) { setKeyStatus(`the server did not revoke the key (${res.status}); it is still in this browser`); return; }
      await forgetContributorKey();
      setKeyStatus('key revoked on the server and deleted from this browser');
    } catch (e) {
      setKeyStatus(`could not reach the server: ${e?.message ?? e}`);
    }
  }

  async function withdraw() {
    const id = $('submission-id').value; const token = $('deletion-token').value;
    if (!id || !token) return;
    const res = await fetch(`${endpoint().replace(/\/+$/, '')}/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, credentials: 'omit', referrerPolicy: 'no-referrer' }).catch(() => null);
    $('withdraw-status').textContent = !res ? 'could not reach the server' : res.status === 204 ? 'deleted' : `not deleted (${res.status})`;
  }

  const copy = (id) => { const v = $(id).value; if (v) navigator.clipboard?.writeText(v).catch(() => $(id).select()); };

  document.addEventListener('DOMContentLoaded', () => {
    initEndpoint();
    $('start').addEventListener('click', start);
    $('discard').addEventListener('click', discard);
    $('agree').addEventListener('change', () => { $('submit').disabled = !$('agree').checked || !state.result; });
    $('submit').addEventListener('click', submit);
    $('copy-token').addEventListener('click', () => copy('deletion-token'));
    $('copy-id').addEventListener('click', () => copy('submission-id'));
    $('withdraw').addEventListener('click', withdraw);
    $('contributor-opt').addEventListener('change', toggleContributorKey);
    $('forget-key').addEventListener('click', forgetContributorKey);
    $('revoke-key').addEventListener('click', revokeContributorKey);
    initContributorKey().catch(() => { $('contributor').hidden = true; });
  });
})();
