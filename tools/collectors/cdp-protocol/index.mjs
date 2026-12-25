// cdp-protocol collector (plans/01-research.md, R5).
// 1. Lists every CDP domain, command, parameter, return value, event and
//    experimental/deprecated flag from the devtools-protocol npm package pinned
//    in research/pins.json (browser_protocol.pdl + js_protocol.pdl, read
//    locally from node_modules, no download).
// 2. Fetches the PDL for the domains R5 names at a sample of Chromium release
//    tags (Chrome for Testing latest-per-milestone versions, every 5th
//    milestone plus the pinned stable and beta) and the V8 js_protocol.pdl at
//    the V8 revision the pinned tag's DEPS names, and writes a per-version
//    presence / flag table.
// Outputs: research/emulation/cdp-protocol.json,
//          research/emulation/cdp-protocol-versions.json,
//          research/emulation/cdp-protocol-versions.md
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchCached, raw, googlesource, writeRecords, RESEARCH, ROOT } from '../lib/fetch-cached.mjs';
import { parsePdl, includes } from './pdl.mjs';

const COLLECTOR = 'cdp-protocol';
const CHECKED = '2026-12-20';
const here = path.dirname(fileURLToPath(import.meta.url));
const pins = JSON.parse(await readFile(path.join(RESEARCH, 'pins.json'), 'utf8'));
const PINNED = pins.browsers.chrome.sourceTag;
const NPM_VERSION = pins.datasets['devtools-protocol'];
const NAMED = ['Emulation', 'Network', 'Fetch', 'Input', 'WebAuthn', 'DeviceAccess', 'Storage', 'Security', 'Page', 'Target', 'Browser'];
// Chrome for Testing latest-per-milestone versions (retrieved 2026-12-20 from
// https://googlechromelabs.github.io/chrome-for-testing/latest-versions-per-milestone.json).
const SAMPLE = {
  115: '115.0.5790.170', 120: '120.0.6099.109', 125: '125.0.6422.141', 130: '130.0.6723.116',
  135: '135.0.7049.114', 140: '140.0.7339.207', 145: '145.0.7632.117', 150: '150.0.7871.124',
  155: '155.0.8059.84', 159: PINNED, 161: pins.browsers.chrome.beta,
};
const PDL_DIR = 'third_party/blink/public/devtools_protocol';
const REPO = 'chromium/chromium';

// ---- 1. Full listing from the npm package -------------------------------
const npmDir = path.join(here, '..', 'node_modules', 'devtools-protocol');
const npmPkg = JSON.parse(await readFile(path.join(npmDir, 'package.json'), 'utf8'));
if (npmPkg.version !== NPM_VERSION) throw new Error(`devtools-protocol ${npmPkg.version} installed, pins.json says ${NPM_VERSION}`);
async function npmFiles() {
  const top = await readFile(path.join(npmDir, 'pdl', 'browser_protocol.pdl'), 'utf8');
  const files = [];
  for (const inc of includes(top)) files.push({ path: `pdl/${inc}`, text: await readFile(path.join(npmDir, 'pdl', inc), 'utf8') });
  files.push({ path: 'pdl/js_protocol.pdl', text: await readFile(path.join(npmDir, 'pdl', 'js_protocol.pdl'), 'utf8') });
  return files;
}
const npmParsed = parsePdl(await npmFiles());

const domainRecord = (d, src) => ({
  domain: d.domain,
  experimental: !!d.experimental,
  deprecated: !!d.deprecated,
  dependencies: d.dependencies,
  types: d.types.map((t) => ({ name: t.name, extends: t.extends, experimental: !!t.experimental, deprecated: !!t.deprecated, ...(t.enum ? { enum: t.enum } : {}), ...(t.properties ? { properties: t.properties.map(stripLine) } : {}) })),
  commands: d.commands.map((c) => ({ name: c.name, experimental: !!c.experimental, deprecated: !!c.deprecated, ...(c.redirect ? { redirect: c.redirect } : {}), parameters: c.parameters.map(stripLine), returns: c.returns.map(stripLine), line: c.line })),
  events: d.events.map((e) => ({ name: e.name, experimental: !!e.experimental, deprecated: !!e.deprecated, parameters: e.parameters.map(stripLine), line: e.line })),
  sources: [src(d)],
  review: 'draft',
});
function stripLine(m) { const { line, ...rest } = m; return rest; }

const npmRecords = npmParsed.domains.map((d) => domainRecord(d, (dd) => ({
  kind: 'dataset', name: 'devtools-protocol (npm)', version: NPM_VERSION,
  url: `https://github.com/ChromeDevTools/devtools-protocol/blob/v${NPM_VERSION}/${dd.file}#L${dd.line}`, retrieved: CHECKED,
}))).sort((a, b) => a.domain.localeCompare(b.domain));

// ---- 2. Per-version tables at Chromium tags ------------------------------
async function tagFiles(tag) {
  const top = await fetchCached(COLLECTOR, tag, raw(REPO, tag, `${PDL_DIR}/browser_protocol.pdl`), 'browser_protocol.pdl');
  const inc = includes(top);
  if (!inc.length) return [{ path: `${PDL_DIR}/browser_protocol.pdl`, text: top }];
  const files = [];
  for (const i of inc) {
    const dom = path.basename(i, '.pdl');
    if (!NAMED.includes(dom)) continue;
    files.push({ path: `${PDL_DIR}/${i}`, text: await fetchCached(COLLECTOR, tag, raw(REPO, tag, `${PDL_DIR}/${i}`), i.replace('/', '_')) });
  }
  return files;
}
const perVersion = {};
for (const [major, tag] of Object.entries(SAMPLE)) {
  const parsed = parsePdl(await tagFiles(tag));
  perVersion[major] = { tag, version: parsed.version, domains: Object.fromEntries(parsed.domains.filter((d) => NAMED.includes(d.domain)).map((d) => [d.domain, d])) };
}
// V8 js_protocol.pdl at the pinned tag (Runtime, Debugger, Profiler, ...)
const deps = await fetchCached(COLLECTOR, PINNED, raw(REPO, PINNED, 'DEPS'), 'DEPS');
const v8rev = deps.match(/'v8_revision':\s*'([0-9a-f]{40})'/)[1];
const jsPdl = await fetchCached(COLLECTOR, `v8-${v8rev}`, googlesource('v8/v8', v8rev, 'include/js_protocol.pdl'), 'js_protocol.pdl', { base64: true });
const jsParsed = parsePdl([{ path: 'include/js_protocol.pdl', text: jsPdl }]);

const majors = Object.keys(SAMPLE).map(Number).sort((a, b) => a - b);
const versionRecords = [];
for (const dom of NAMED) {
  const items = new Map();
  for (const mj of majors) {
    const d = perVersion[mj].domains[dom];
    if (!d) continue;
    for (const [kind, list] of [['command', d.commands], ['event', d.events]]) {
      for (const it of list) {
        const key = `${kind}:${it.name}`;
        if (!items.has(key)) items.set(key, { kind, name: it.name, by: {} });
        items.get(key).by[mj] = { it, file: d.file };
      }
    }
  }
  for (const { kind, name, by } of items.values()) {
    const present = majors.filter((m) => by[m]);
    const first = present[0];
    const prev = majors[majors.indexOf(first) - 1];
    const last = present[present.length - 1];
    const params = new Map();
    for (const m of present) for (const p of by[m].it.parameters) {
      if (!params.has(p.name)) params.set(p.name, { name: p.name, type: p.type, optional: !!p.optional, firstSeen: String(m) });
      const rec = params.get(p.name);
      rec.type = p.type; rec.optional = !!p.optional;
      if (p.experimental) rec.experimental = true; else delete rec.experimental;
      if (p.deprecated) rec.deprecated = true; else delete rec.deprecated;
      rec.lastSeen = String(m);
    }
    const cite = by[last];
    versionRecords.push({
      id: `${dom}.${name}`,
      domain: dom,
      kind,
      name,
      presentIn: present.map(String),
      firstSeen: String(first),
      since: prev ? `${prev + 1}-${first}` : `<=${first}`,
      ...(last !== majors[majors.length - 1] ? { removedAfter: String(last) } : {}),
      experimentalIn: present.filter((m) => by[m].it.experimental).map(String),
      deprecatedIn: present.filter((m) => by[m].it.deprecated).map(String),
      parameters: [...params.values()].sort((a, b) => a.name.localeCompare(b.name)),
      sources: [{ kind: 'source', repo: 'chromium/src', path: cite.file, revision: SAMPLE[last], lines: String(cite.it.line), checked: CHECKED }],
      review: 'draft',
    });
  }
}
versionRecords.sort((a, b) => a.id.localeCompare(b.id));

// Compare the npm package with the pinned tag for the named domains.
const npmNamed = Object.fromEntries(npmParsed.domains.filter((d) => NAMED.includes(d.domain)).map((d) => [d.domain, d]));
const npmVsPinned = {};
for (const dom of NAMED) {
  const a = new Set((npmNamed[dom]?.commands || []).map((c) => c.name));
  const b = new Set((perVersion[159].domains[dom]?.commands || []).map((c) => c.name));
  npmVsPinned[dom] = { onlyInNpm: [...a].filter((x) => !b.has(x)).sort(), onlyInPinnedTag: [...b].filter((x) => !a.has(x)).sort() };
}

await writeRecords('emulation/cdp-protocol.json', {
  collector: COLLECTOR, revision: `devtools-protocol@${NPM_VERSION}`, generated: CHECKED,
  protocolVersion: npmParsed.version,
  note: 'Every domain from the npm package (browser_protocol + js_protocol). jsProtocolAtPinnedTag lists the V8 js_protocol.pdl domains at the V8 revision the pinned Chromium tag uses.',
  jsProtocolAtPinnedTag: { v8Revision: v8rev, domains: jsParsed.domains.map((d) => ({ domain: d.domain, commands: d.commands.length, events: d.events.length })) },
  counts: { domains: npmRecords.length, commands: npmRecords.reduce((n, d) => n + d.commands.length, 0), events: npmRecords.reduce((n, d) => n + d.events.length, 0) },
}, npmRecords);

await writeRecords('emulation/cdp-protocol-versions.json', {
  collector: COLLECTOR, revision: PINNED, generated: CHECKED,
  sampledVersions: Object.fromEntries(majors.map((m) => [String(m), SAMPLE[m]])),
  domains: NAMED,
  note: '"since" is bounded by the sampled milestones: "126-130" means absent at 125 and present at 130; "<=115" means present at the oldest sample. npmVsPinned compares the npm package (protocol ToT at its commit position) with the pinned stable tag.',
  npmVsPinned,
}, versionRecords);

// Markdown table: one row per command/event, one column per sampled milestone.
const cell = (r, m) => !r.presentIn.includes(String(m)) ? '' : r.deprecatedIn.includes(String(m)) ? 'D' : r.experimentalIn.includes(String(m)) ? 'E' : 'S';
let md = `# CDP per-version table (generated by tools/collectors/cdp-protocol, ${CHECKED})\n\n`;
md += `S = stable, E = experimental, D = deprecated, blank = absent. Columns are Chrome for Testing latest-per-milestone tags: ${majors.map((m) => `${m} = ${SAMPLE[m]}`).join(', ')}.\n`;
for (const dom of NAMED) {
  md += `\n## ${dom}\n\n| ${['kind', 'name', ...majors].join(' | ')} |\n|${'---|'.repeat(majors.length + 2)}\n`;
  for (const r of versionRecords.filter((x) => x.domain === dom)) md += `| ${r.kind} | ${r.name} | ${majors.map((m) => cell(r, m)).join(' | ')} |\n`;
}
await writeFile(path.join(RESEARCH, 'emulation', 'cdp-protocol-versions.md'), md);
console.log(`cdp-protocol: ${npmRecords.length} domains (npm), ${versionRecords.length} per-version items, v8 ${v8rev}`);
