// Dev-host probe (NOT a reference-host harvest): runs probe.html in a locally installed Chromium-family
// browser with each --use-angle backend and saves the raw results, to confirm the renderer-string
// formats that angle-strings derives from source. Usage:
//   node tools/collectors/angle-strings/probe/run-dev-host.mjs "<path to msedge.exe or chrome.exe>" <browser-name> <version>
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const [exe, name = 'edge', version = 'unknown'] = process.argv.slice(2);
const page = pathToFileURL(path.join(here, 'probe.html')).href;
const runs = {};
for (const backend of ['default', 'd3d11', 'd3d11on12', 'vulkan', 'gl', 'swiftshader']) {
  const udd = mkdtempSync(path.join(os.tmpdir(), 'devicelab-probe-'));
  const args = ['--headless=new', `--user-data-dir=${udd}`, '--enable-unsafe-webgpu', '--virtual-time-budget=8000', '--dump-dom', page];
  if (backend !== 'default') args.unshift(`--use-angle=${backend}`, '--enable-unsafe-swiftshader');
  let dom = '';
  try { dom = execFileSync(exe, args, { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { dom = e.stdout ?? ''; }
  const m = /<pre id="out">(.*)<\/pre>/s.exec(dom);
  runs[backend] = { args: args.filter((a) => !a.startsWith('--user-data-dir')), result: m ? JSON.parse(m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')) : null };
}
const outDir = path.resolve(here, '..', '..', '..', '..', 'research', 'notes', 'R3-probes');
mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `dev-host-${name}${version.split('.')[0]}-angle-backends.json`);
writeFileSync(out, JSON.stringify({
  probe: 'tools/collectors/angle-strings/probe/probe.html', host: 'dev-win11-local', hostIsReference: false,
  label: 'Development host sample, NOT a reference host and not an M1 GPU. Confirms string formats derived from source only.',
  browser: { name, version }, date: new Date().toISOString().slice(0, 10),
  note: 'screen.* values reflect the headless default window, not the physical display.', runs,
}, null, 2) + '\n');
console.log('wrote', out);
