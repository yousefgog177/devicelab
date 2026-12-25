// R12 tree-capture probe prototype (CDP path, Chromium family).
// Launches a local Chromium-family browser headless, loads every page of research/accessibility/reference-suite,
// and records for each [data-ax] element the CDP Accessibility node (role, chromeRole, name, ignored, ignoredReasons,
// properties) plus the size of Accessibility.getFullAXTree. Raw output goes to
// research/accessibility/probes/<host>/<browser>-<version>/<page>.json.
// Usage: node probe-cdp-axtree.mjs --exe "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" --host dev-win11-local --name edge
// Notes: this is the desk-side prototype of the probe; the reference-host runs add Firefox (WebDriver BiDi locateNodes +
// Get Computed Role/Label), WebKit/Safari (safaridriver Get Computed Role/Label) and the platform trees (UIA, AT-SPI, AXUIElement).
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, stableStringify } from '../lib/fetch-cached.mjs';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []));
const exe = args.exe; const host = args.host ?? 'dev-win11-local'; const name = args.name ?? 'chromium';
const suite = path.join(ROOT, 'research', 'accessibility', 'reference-suite');
const profile = await mkdtemp(path.join(tmpdir(), 'r12-probe-'));
const port = 9333;
const proc = spawn(exe, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let version;
for (let i = 0; i < 50; i++) {
  try { version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); break; } catch { await sleep(200); }
}
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0; const pending = new Map(); const listeners = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); }
  else listeners.forEach((l) => l(m));
});
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
const waitEvent = (method) => new Promise((r) => { const l = (m) => { if (m.method === method) { listeners.splice(listeners.indexOf(l), 1); r(m.params); } }; listeners.push(l); });

await send('Page.enable'); await send('DOM.enable'); await send('Accessibility.enable');
const browserVersion = version.Browser.split('/')[1];
const outDir = path.join(ROOT, 'research', 'accessibility', 'probes', host, `${name}-${browserVersion}`);
await mkdir(outDir, { recursive: true });
const pick = (n) => n && ({ role: n.role?.value, roleType: n.role?.type, chromeRole: n.chromeRole?.value, name: n.name?.value ?? null,
  nameSources: (n.name?.sources ?? []).filter((s) => s.value || s.attributeValue).map((s) => s.type + (s.attribute ? `:${s.attribute}` : '') + (s.superseded ? ' (superseded)' : '')),
  ignored: n.ignored, ignoredReasons: (n.ignoredReasons ?? []).map((r) => r.name),
  properties: Object.fromEntries((n.properties ?? []).filter((p) => !['focusable', 'readonly'].includes(p.name) || p.value.value).map((p) => [p.name, p.value.value])) });

for (const file of (await readdir(suite)).filter((f) => f.endsWith('.html')).sort()) {
  const loaded = waitEvent('Page.loadEventFired');
  await send('Page.navigate', { url: pathToFileURL(path.join(suite, file)).href });
  await loaded; await sleep(300);
  const { root } = await send('DOM.getDocument', { depth: -1, pierce: true });
  const els = [];
  const walk = (n) => {
    const attrs = n.attributes ?? [];
    const i = attrs.indexOf('data-ax');
    if (i >= 0 && i % 2 === 0) els.push({ id: attrs[i + 1], backendNodeId: n.backendNodeId, tag: n.localName });
    for (const c of [...(n.children ?? []), ...(n.shadowRoots ?? []), ...(n.contentDocument ? [n.contentDocument] : [])]) walk(c);
  };
  walk(root);
  const elements = {};
  for (const e of els) {
    const { nodes } = await send('Accessibility.getPartialAXTree', { backendNodeId: e.backendNodeId, fetchRelatives: false });
    elements[e.id] = { tag: e.tag, ...pick(nodes.find((n) => n.backendDOMNodeId === e.backendNodeId) ?? nodes[0]) };
  }
  const full = await send('Accessibility.getFullAXTree');
  const out = { probe: 'r12-cdp-axtree', host, browser: version.Browser, userAgent: version['User-Agent'], protocolVersion: version['Protocol-Version'],
    page: `research/accessibility/reference-suite/${file}`, mode: 'headless=new', captured: new Date().toISOString().slice(0, 10),
    fullTree: { nodes: full.nodes.length, ignored: full.nodes.filter((n) => n.ignored).length }, elements };
  await writeFile(path.join(outDir, file.replace('.html', '.json')), stableStringify(out));
  console.log(file, els.length, 'elements', full.nodes.length, 'nodes');
}
ws.close(); proc.kill();
await sleep(500);
await rm(profile, { recursive: true, force: true }).catch(() => {});
