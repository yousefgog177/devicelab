// Dev-host probe (NOT a reference host): serves layout-units.html on 127.0.0.1, opens it in each locally
// installed engine (headless), receives the measured geometry by POST and saves it under
// research/notes/R4-probes/. Usage: node run-layout-units.mjs <engine> <executable> [extra args...]
//   engine: blink | gecko | webkit
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const [engine, exe, ...extra] = process.argv.slice(2);
const page = readFileSync(path.join(here, 'layout-units.html'));
let child;
const done = new Promise((resolve) => {
  const server = http.createServer((req, res) => {
    if (req.method === 'POST') { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { res.end('ok'); server.close(); resolve(JSON.parse(b)); }); return; }
    res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(page);
  }).listen(0, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${server.address().port}/`;
    const profile = mkdtempSync(path.join(os.tmpdir(), 'devicelab-lu-'));
    const args = engine === 'gecko' ? ['-headless', '-no-remote', '-profile', profile, url]
      : engine === 'blink' ? ['--headless=new', `--user-data-dir=${profile}`, url]
      : [...extra, url];
    child = spawn(exe, args, { stdio: 'ignore' });
  });
  setTimeout(() => resolve(null), 60000);
});
const result = await done;
try { child?.kill(); } catch {}
const outDir = path.resolve(here, '..', '..', '..', '..', 'research', 'notes', 'R4-probes');
mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `layout-units-${engine}.json`);
writeFileSync(out, JSON.stringify({ probe: 'tools/collectors/rendering-sources/probe/layout-units.html', host: 'dev-win11-local', hostIsReference: false, engine, executable: path.basename(exe), date: new Date().toISOString().slice(0, 10), result }, null, 2) + '\n');
console.log('wrote', out, result ? JSON.stringify(result.analysis) : 'NO RESULT');
process.exit(0);
