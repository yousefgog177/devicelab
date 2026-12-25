// fonts-inventory collector (R9): lists every installed font file on this host with SHA-256, sfnt name-table
// family/style/version, OS/2 weight/width, head revision and per-table checksums. Bitmap .fon files are named
// from the Windows font registry. Windows only for now; on Linux/macOS the same sfnt reader applies to
// /usr/share/fonts, ~/.local/share/fonts, /System/Library/Fonts, /Library/Fonts (not run in this pass).
// Usage: node tools/collectors/fonts-inventory/index.mjs --host dev-win11-local
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RESEARCH, stableStringify } from '../lib/fetch-cached.mjs';

const C = 'fonts-inventory';
const DATE = '2026-12-20';
const host = process.argv.includes('--host') ? process.argv[process.argv.indexOf('--host') + 1] : 'dev-win11-local';
if (process.platform !== 'win32') throw new Error('This pass implements the Windows walk only');

const DIRS = [path.join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts'), path.join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'Windows', 'Fonts')];
const FONT_EXT = /\.(ttf|ttc|otf|otc|fon|fnt)$/i;

// ---------- sfnt reader ----------
const tag4 = (b, o) => b.toString('latin1', o, o + 4);
function readTables(b, off) {
  const n = b.readUInt16BE(off + 4);
  const tables = {};
  for (let i = 0; i < n; i++) {
    const r = off + 12 + i * 16;
    tables[tag4(b, r)] = { checksum: b.readUInt32BE(r + 4).toString(16).padStart(8, '0'), offset: b.readUInt32BE(r + 8), length: b.readUInt32BE(r + 12) };
  }
  return { version: tag4(b, off) === 'OTTO' ? 'OTTO' : b.readUInt32BE(off).toString(16).padStart(8, '0'), tables };
}
function decodeName(b, platform, encoding, start, len) {
  const s = b.subarray(start, start + len);
  if (platform === 3 || platform === 0) {
    const sw = Buffer.from(s); sw.swap16();
    return sw.toString('utf16le');
  }
  return s.toString('latin1');
}
function readNames(b, t) {
  if (!t) return {};
  const base = t.offset;
  const count = b.readUInt16BE(base + 2), strOff = base + b.readUInt16BE(base + 4);
  const best = {};
  const score = (p, e, l) => (p === 3 && (e === 1 || e === 10) && l === 0x409 ? 4 : p === 3 && (e === 1 || e === 10) ? 3 : p === 0 ? 2 : p === 1 && e === 0 && l === 0 ? 1 : 0);
  for (let i = 0; i < count; i++) {
    const r = base + 6 + i * 12;
    const p = b.readUInt16BE(r), e = b.readUInt16BE(r + 2), l = b.readUInt16BE(r + 4), id = b.readUInt16BE(r + 6), len = b.readUInt16BE(r + 8), o = b.readUInt16BE(r + 10);
    if (![1, 2, 3, 4, 5, 6, 16, 17].includes(id)) continue;
    const sc = score(p, e, l);
    if (sc === 0 || (best[id] && best[id].sc >= sc)) continue;
    if (p === 3 && e === 0) continue; // symbol encoding: skip unless nothing else
    best[id] = { sc, v: decodeName(b, p, e, strOff + o, len).replace(/\0/g, '').trim() };
  }
  return Object.fromEntries(Object.entries(best).map(([k, v]) => [k, v.v]));
}
function readFace(b, off, index) {
  const { version, tables } = readTables(b, off);
  const n = readNames(b, tables.name);
  const face = { index, sfntVersion: version, family: n[1] ?? null, subfamily: n[2] ?? null, fullName: n[4] ?? null, version: n[5] ?? null, postscriptName: n[6] ?? null };
  if (n[16]) face.typographicFamily = n[16];
  if (n[17]) face.typographicSubfamily = n[17];
  if (tables['OS/2'] && tables['OS/2'].length >= 64) {
    const o = tables['OS/2'].offset;
    face.weightClass = b.readUInt16BE(o + 4); face.widthClass = b.readUInt16BE(o + 6); face.fsType = b.readUInt16BE(o + 8);
    face.fsSelection = b.readUInt16BE(o + 62);
    face.vendorId = b.toString('latin1', o + 58, o + 62).trim();
  }
  if (tables.head) {
    const o = tables.head.offset;
    face.headRevision = Number((b.readInt32BE(o + 4) / 65536).toFixed(5));
    face.headCheckSumAdjustment = b.readUInt32BE(o + 8).toString(16).padStart(8, '0');
  }
  face.tables = Object.fromEntries(Object.entries(tables).sort(([a], [c]) => (a < c ? -1 : 1)).map(([k, v]) => [k, v.checksum]));
  return face;
}
function parseFont(b) {
  const sig = tag4(b, 0);
  if (sig === 'ttcf') {
    const num = b.readUInt32BE(8);
    return { format: 'ttc', faces: Array.from({ length: num }, (_, i) => readFace(b, b.readUInt32BE(12 + i * 4), i)) };
  }
  if (sig === 'OTTO' || b.readUInt32BE(0) === 0x00010000 || sig === 'true') return { format: sig === 'OTTO' ? 'otf-cff' : 'sfnt-truetype', faces: [readFace(b, 0, 0)] };
  if (b.toString('latin1', 0, 2) === 'MZ') return { format: 'fon (NE bitmap/vector)', faces: [] };
  return { format: 'unknown', faces: [] };
}

// ---------- registry (Windows) ----------
const probeDir = path.join(RESEARCH, 'os', 'probes', host);
await mkdir(probeDir, { recursive: true });
const regRaw = {};
const regByFile = {};
for (const hive of ['HKLM', 'HKCU']) {
  const key = `${hive}\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts`;
  let out = '';
  try { out = execFileSync('reg', ['query', key], { encoding: 'utf8' }); } catch { out = ''; }
  regRaw[hive] = out;
  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/^\s{4}(.+?)\s{4}REG_SZ\s{4}(.+)$/);
    if (m) (regByFile[path.basename(m[2]).toLowerCase()] ??= []).push({ hive, name: m[1] });
  }
}
await writeFile(path.join(probeDir, 'fonts-registry.txt'), Object.entries(regRaw).map(([h, o]) => `### ${h}\n${o}`).join('\n'));
const osInfo = { platform: process.platform, release: os.release(), version: os.version?.() ?? null, arch: process.arch, ver: execFileSync('cmd', ['/c', 'ver'], { encoding: 'utf8' }).trim() };
let displayVersion = null, ubr = null;
try {
  const cv = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'], { encoding: 'utf8' });
  displayVersion = cv.match(/DisplayVersion\s+REG_SZ\s+(\S+)/)?.[1] ?? null; ubr = cv.match(/UBR\s+REG_DWORD\s+(\S+)/)?.[1] ?? null;
  osInfo.productName = cv.match(/ProductName\s+REG_SZ\s+(.+)/)?.[1]?.trim() ?? null;
  osInfo.currentBuild = cv.match(/CurrentBuild\s+REG_SZ\s+(\S+)/)?.[1] ?? null;
} catch {}
osInfo.displayVersion = displayVersion; osInfo.ubr = ubr ? parseInt(ubr, 16) : null;
await writeFile(path.join(probeDir, 'os-info.json'), stableStringify(osInfo));

// ---------- walk ----------
const records = [];
for (const dir of DIRS) {
  if (!existsSync(dir)) continue;
  for (const name of (await readdir(dir)).sort()) {
    if (!FONT_EXT.test(name)) continue;
    const full = path.join(dir, name);
    let b;
    try { b = await readFile(full); } catch (e) { records.push({ file: name, dir, error: e.code }); continue; }
    let parsed;
    try { parsed = parseFont(b); } catch (e) { parsed = { format: 'parse-error', faces: [], error: e.message }; }
    records.push({
      file: name, dir: dir.replace(process.env.LOCALAPPDATA ?? '\0', '%LOCALAPPDATA%').replace(process.env.WINDIR ?? '\0', '%WINDIR%'),
      sha256: createHash('sha256').update(b).digest('hex'), bytes: b.length, format: parsed.format, faces: parsed.faces,
      registry: regByFile[name.toLowerCase()] ?? [],
      ...(parsed.error ? { error: parsed.error } : {}),
    });
  }
}
const families = [...new Set(records.flatMap((r) => r.faces?.map((f) => f.typographicFamily ?? f.family) ?? []).filter(Boolean))].sort();
const outPath = path.join(RESEARCH, 'os', 'fonts', `${host}.json`);
await mkdir(path.dirname(outPath), { recursive: true });
await writeFile(outPath, stableStringify({
  collector: C, revision: `host:${host}`, generated: DATE, host, referenceHost: false,
  os: osInfo, summary: { files: records.length, faces: records.reduce((n, r) => n + (r.faces?.length ?? 0), 0), families: families.length, bytes: records.reduce((n, r) => n + (r.bytes ?? 0), 0) },
  families,
  sources: [{ kind: 'probe', run: `research/os/probes/${host}/fonts-registry.txt`, host }, { kind: 'probe', run: `research/os/probes/${host}/os-info.json`, host }],
  review: 'draft',
  records,
}));
console.log('files', records.length, 'families', families.length, '->', outPath);
