// ua-stylesheets collector (R7): user-agent stylesheets per engine at the pinned tags.
// Raw sheets stay in .cache/sources/ua-stylesheets/<tag>/; the output keeps hashes and a per-sheet summary,
// plus the `display` value each engine's html.css gives to plain element selectors, and a cross-engine diff of it.
// Usage: node tools/collectors/ua-stylesheets/index.mjs
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import * as csstree from 'css-tree';
import { fetchCached, raw, writeRecords } from '../lib/fetch-cached.mjs';

const C = 'ua-stylesheets';
const DATE = '2026-12-20';
const PINS = JSON.parse(await readFile(new URL('../../../research/pins.json', import.meta.url), 'utf8'));
const CHROME_TAG = PINS.browsers.chrome.sourceTag;
const FX_TAG = PINS.browsers.firefox.sourceTag;
const WEBKIT_TAG = 'WebKit-7625.2.8.18.3'; // same tag as webkit-prefs; Safari mapping unconfirmed

async function listChromium(dir) {
  const t = await fetchCached(C, CHROME_TAG, `https://chromium.googlesource.com/chromium/src/+/${CHROME_TAG}/${dir}/?format=JSON`, `${dir}.listing.json`);
  return JSON.parse(t.replace(/^\)\]\}'\n/, '')).entries.filter((e) => e.type === 'blob' && e.name.endsWith('.css')).map((e) => `${dir}/${e.name}`);
}
async function listGithub(repo, tag, dir) {
  const html = await fetchCached(C, tag, `https://github.com/${repo}/tree/${tag}/${dir}`, `${dir}.tree.html`);
  const esc = dir.replace(/[/.]/g, (c) => `\\${c}`);
  return [...new Set([...html.matchAll(new RegExp(`"path":"(${esc}\\/[^"/]+\\.css)","contentType":"file"`, 'g'))].map((m) => m[1]))].sort();
}

const ENGINES = [
  { engine: 'blink', browsers: ['chrome-159', 'edge-159 (unverified)', 'brave-1.101'], repo: 'chromium/chromium', citeRepo: 'chromium/src', tag: CHROME_TAG,
    list: async () => [...(await listChromium('third_party/blink/renderer/core/html/resources')), ...(await listChromium('third_party/blink/renderer/core/css'))], html: ['third_party/blink/renderer/core/html/resources/html.css'] },
  { engine: 'gecko', browsers: ['firefox-162'], repo: 'mozilla-firefox/firefox', citeRepo: 'mozilla-firefox/firefox', tag: FX_TAG,
    list: () => listGithub('mozilla-firefox/firefox', FX_TAG, 'layout/style/res'), html: ['layout/style/res/html.css', 'layout/style/res/forms.css'] },
  { engine: 'webkit', browsers: ['safari (tag mapping unconfirmed)'], repo: 'WebKit/WebKit', citeRepo: 'WebKit/WebKit', tag: WEBKIT_TAG,
    list: () => listGithub('WebKit/WebKit', WEBKIT_TAG, 'Source/WebCore/css'), html: ['Source/WebCore/css/html.css'] },
];

// Gecko/WebKit sheets use preprocessor lines (%ifdef, #if); strip them before parsing and count them.
function preprocess(text) {
  let directives = 0;
  const out = text.split('\n').map((l) => (/^\s*(%|#(if|ifdef|ifndef|else|elif|endif|include|define)\b)/.test(l) ? (directives++, '') : l)).join('\n');
  return { out, directives };
}

function summarise(text) {
  const { out, directives } = preprocess(text);
  const ast = csstree.parse(out, { parseValue: false, parseCustomProperty: false, onParseError: () => {} });
  let rules = 0, selectors = 0, declarations = 0, important = 0;
  const atRules = {}, props = new Set(), display = {};
  csstree.walk(ast, {
    enter(node) {
      if (node.type === 'Atrule') atRules[node.name] = (atRules[node.name] ?? 0) + 1;
      if (node.type === 'Rule') {
        rules++;
        const sel = node.prelude.type === 'Raw' ? node.prelude.value : csstree.generate(node.prelude);
        const parts = sel.split(',').map((s) => s.trim()).filter(Boolean);
        selectors += parts.length;
        // inside @media/@supports? then skip display capture
        const inAt = this.atrule != null;
        node.block.children.forEach((d) => {
          if (d.type !== 'Declaration') return;
          declarations++; props.add(d.property); if (d.important) important++;
          if (d.property === 'display' && !inAt) {
            const v = (d.value.type === 'Raw' ? d.value.value : csstree.generate(d.value)).trim();
            for (const p of parts) if (/^[a-z][a-z0-9-]*$/i.test(p)) display[p.toLowerCase()] = v;
          }
        });
      }
    },
  });
  return { rules, selectors, declarations, important, atRules: Object.fromEntries(Object.entries(atRules).sort()), preprocessorLines: directives, properties: [...props].sort(), display };
}

const records = [];
const displayBy = {};
for (const e of ENGINES) {
  const files = await e.list();
  for (const p of files) {
    let text;
    try { text = await fetchCached(C, e.tag, raw(e.repo, e.tag, p), p); } catch (err) { console.warn(p, err.message); continue; }
    const s = summarise(text);
    if (e.html.includes(p)) displayBy[e.engine] = { ...(displayBy[e.engine] ?? {}), ...s.display };
    records.push({
      kind: 'sheet', engine: e.engine, browsers: e.browsers, tag: e.tag, path: p,
      sha256: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text), lines: text.split('\n').length,
      rules: s.rules, selectors: s.selectors, declarations: s.declarations, importantDeclarations: s.important,
      atRules: s.atRules, preprocessorLines: s.preprocessorLines, propertyCount: s.properties.length, properties: s.properties,
      ...(e.html.includes(p) ? { displayByElement: Object.fromEntries(Object.entries(s.display).sort()) } : {}),
      sources: [{ kind: 'source', repo: e.citeRepo, path: p, revision: e.tag, checked: DATE }], review: 'draft',
    });
    console.log(e.engine, p, s.rules, 'rules');
  }
}

// Cross-engine diff of the display value given to plain element selectors in html.css (and Gecko's forms.css), outside at-rules
const elements = [...new Set(Object.values(displayBy).flatMap((d) => Object.keys(d)))].sort();
const diff = elements.map((el) => ({ element: el, blink: displayBy.blink?.[el] ?? null, gecko: displayBy.gecko?.[el] ?? null, webkit: displayBy.webkit?.[el] ?? null }))
  .filter((r) => new Set([r.blink, r.gecko, r.webkit]).size > 1);
records.push({
  kind: 'display-diff', engines: { blink: CHROME_TAG, gecko: FX_TAG, webkit: WEBKIT_TAG }, differences: diff,
  note: 'Sheets compared: Blink html.css; Gecko html.css + forms.css; WebKit html.css. Only rules whose selector list contains bare element names and that sit outside @media/@supports. null means the engine\'s html.css has no such bare-element display rule (the element may get it from another sheet, a compound selector, or the initial value inline).',
  sources: ENGINES.flatMap((e) => e.html.map((h) => ({ kind: 'source', repo: e.citeRepo, path: h, revision: e.tag, checked: DATE }))), review: 'draft',
});

records.sort((a, b) => (a.kind + (a.engine ?? '') + (a.path ?? '')).localeCompare(b.kind + (b.engine ?? '') + (b.path ?? '')));
await writeRecords('components/ua-stylesheets.json', { collector: C, revision: { blink: CHROME_TAG, gecko: FX_TAG, webkit: WEBKIT_TAG }, generated: DATE }, records);
console.log('sheets', records.length - 1, 'display diffs', diff.length);
