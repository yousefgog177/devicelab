// processing-models collector (track R1, plans/01-research.md, exit check R1.3).
//
// Writes an anchored step list for every processing model lite mode implements, so the lite engine
// (plans/05-lite-engine.md) and its parity tests can cite "<model>#<step>" with the spec anchor.
//   - HTML, Fetch, Secure Contexts, CSS Flexbox: algorithm step trees extracted by the webref
//     project (ed/algorithms/<spec>.json) at the pinned webref commit; every algorithm anchor is
//     checked against ed/ids/<spec>.json at the same commit.
//   - CSS Cascade 5 and 6: no webref algorithm extract exists, so the cascade sorting order,
//     filtering and defaulting are parsed from the Bikeshed sources (w3c/csswg-drafts at the
//     revision webref crawled).
// Output: research/specs/processing-models/<model>.json (collector header + steps) and <model>.md.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { RESEARCH, fetchCached, raw, stableStringify } from '../lib/fetch-cached.mjs';

const WEBREF = 'd6710620eff8d1e783500c0592c596caefe93d44'; // @webref/idl@3.88.3 tag in w3c/webref
const CSSWG = '11f4e10fa4ef5de6b627a24d29a1571425b64f7e'; // csswg-drafts revision webref crawled (ed/index.json)
const GENERATED = '2026-12-20';
const webref = (p) => fetchCached('processing-models', WEBREF, raw('w3c/webref', WEBREF, p), p.replace(/\//g, '__'));
const json = async (p) => JSON.parse(await webref(p));
const index = await json('ed/index.json');
const specInfo = (s) => index.results.find((x) => x.shortname === s);

// Each algorithm is selected by name (webref "name") or, for unnamed algorithms, by a phrase of its
// introduction plus the anchor that heads it (checked in ed/ids).
const MODELS = [
  { model: 'event-loop', title: 'Event loop processing model, microtask checkpoints', lite: 'plans/05-lite-engine.md "The event loop and the frame loop"',
    algorithms: [
      { spec: 'html', intro: 'An event loop must continually run through the following steps', anchor: 'https://html.spec.whatwg.org/multipage/webappapis.html#event-loop-processing-model', label: 'event loop processing model' },
      { spec: 'html', name: 'perform a microtask checkpoint' },
      { spec: 'html', name: 'queue a microtask' },
      { spec: 'html', name: 'spin the event loop' },
    ] },
  { model: 'update-the-rendering', title: 'Rendering opportunities and "update the rendering"', lite: 'plans/05-lite-engine.md "The frame loop"',
    algorithms: [
      { spec: 'html', intro: 'A window event loop eventLoop must also run the following in', anchor: 'https://html.spec.whatwg.org/multipage/webappapis.html#update-the-rendering', label: 'update the rendering (window event loop, in parallel)' },
      { spec: 'html', name: 'run the animation frame callbacks' },
    ] },
  { model: 'timers', title: 'Timers: setTimeout/setInterval initialisation, nesting clamp, run steps after a timeout', lite: 'plans/05-lite-engine.md "Timers"',
    algorithms: [
      { spec: 'html', name: 'timer initialization steps' },
      { spec: 'html', name: 'run steps after a timeout' },
    ] },
  { model: 'navigation', title: 'Navigation and session history', lite: 'plans/05-lite-engine.md "Navigation"',
    algorithms: [
      { spec: 'html', name: 'navigate' },
      { spec: 'html', name: 'create navigation params by fetching' },
      { spec: 'html', name: 'navigate to a fragment' },
      { spec: 'html', name: 'apply the history step' },
      { spec: 'html', name: 'update document for history step application' },
      { spec: 'html', name: 'traverse the history by a delta' },
      { spec: 'html', name: 'create and initialize a Document object' },
      { spec: 'html', name: 'load an HTML document' },
    ] },
  { model: 'fetch', title: 'Fetch: fetch, main fetch and the HTTP fetch family', lite: 'plans/05-lite-engine.md "Fetch semantics and the transport boundary"',
    algorithms: [
      { spec: 'fetch', name: 'fetch' },
      { spec: 'fetch', name: 'main fetch' },
      { spec: 'fetch', name: 'scheme fetch' },
      { spec: 'fetch', name: 'HTTP fetch' },
      { spec: 'fetch', name: 'HTTP-redirect fetch' },
      { spec: 'fetch', name: 'HTTP-network-or-cache fetch' },
      { spec: 'fetch', name: 'HTTP-network fetch' },
      { spec: 'fetch', name: 'CORS-preflight fetch' },
      { spec: 'fetch', name: 'CORS check' },
      { spec: 'fetch', name: 'TAO check' },
      { spec: 'fetch', name: 'fetch response handover' },
    ] },
  { model: 'secure-context', title: 'Secure context and potentially trustworthy origins ([SecureContext] gating)', lite: 'plans/05-lite-engine.md "How secure-context gating works"',
    algorithms: [
      { spec: 'html', name: 'secure context' },
      { spec: 'secure-contexts', name: 'potentially trustworthy URL' },
      { spec: 'secure-contexts', intro: 'Given an origin (origin), the following algorithm returns', anchor: 'https://w3c.github.io/webappsec-secure-contexts/#is-origin-trustworthy', label: 'Is origin potentially trustworthy?' },
    ] },
  { model: 'flex-layout', title: 'Flex layout algorithm (CSS Flexbox 1 section 9)', lite: 'plans/05-lite-engine.md "Layout modes" (Taffy)',
    algorithms: [
      { spec: 'css-flexbox-1', intro: 'The following sections define the algorithm for laying out a flex container', anchor: 'https://drafts.csswg.org/css-flexbox-1/#layout-algorithm', label: 'flex layout algorithm', all: true },
      { spec: 'css-flexbox-1', intro: 'To resolve the flexible lengths of the items within a flex line', anchor: 'https://drafts.csswg.org/css-flexbox-1/#resolve-flexible-lengths', label: 'resolve the flexible lengths' },
    ] },
  { model: 'grid-layout', title: 'Grid layout: auto-placement, grid sizing and track sizing (CSS Grid 2)', lite: 'plans/05-lite-engine.md "Layout modes" (Taffy)',
    algorithms: [
      { spec: 'css-grid-2', intro: 'To aid in clarity, this algorithm is written with the assumption that grid-auto-flow', anchor: 'https://drafts.csswg.org/css-grid-2/#auto-placement-algo', label: 'grid item placement algorithm' },
      { spec: 'css-grid-2', intro: 'This section defines the grid layout algorithm', anchor: 'https://drafts.csswg.org/css-grid-2/#layout-algorithm', label: 'grid layout algorithm' },
      { spec: 'css-grid-2', intro: 'The grid sizing algorithm defines how to resolve these sizing constraints', anchor: 'https://drafts.csswg.org/css-grid-2/#algo-grid-sizing', label: 'grid sizing algorithm' },
      { spec: 'css-grid-2', name: 'track sizing algorithm' },
      { spec: 'css-grid-2', name: 'distribute extra space' },
      { spec: 'css-grid-2', name: 'space to fill' },
    ] },
  { model: 'cascade', title: 'CSS cascade: filtering, cascade sorting order (with layers and scope proximity), defaulting', lite: 'plans/05-lite-engine.md "Cascade and computed values" (Stylo)', bikeshed: true },
];

const strip = (h) => (h || '')
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/\s+/g, ' ').trim();
function links(h) {
  const out = [];
  for (const m of (h || '').matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    const text = strip(m[2]);
    if (text && /^https?:/.test(m[1]) && !out.some((l) => l.href === m[1])) out.push({ text, href: m[1] });
  }
  return out;
}
function convertSteps(steps, prefix) {
  return (steps || []).map((s, i) => {
    const n = prefix ? `${prefix}.${i + 1}` : `${i + 1}`;
    const step = { n, text: strip(s.html) };
    const l = links(s.html);
    if (l.length) step.links = l;
    if (s.steps && s.steps.length) step.steps = convertSteps(s.steps, n);
    return step;
  });
}
const countSteps = (steps) => steps.reduce((a, s) => a + 1 + countSteps(s.steps || []), 0);

async function fromWebref(m) {
  const out = [];
  const problems = [];
  for (const a of m.algorithms) {
    const info = specInfo(a.spec);
    const algos = (await json(`ed/${info.algorithms}`)).algorithms;
    const ids = new Set((await json(`ed/${info.ids}`)).ids);
    let picked;
    if (a.name) picked = algos.filter((x) => x.name === a.name);
    else picked = algos.filter((x) => strip(x.html).startsWith(a.intro));
    if (!a.all) picked = picked.slice(0, 1);
    if (!picked.length) { problems.push(`not found: ${a.spec} ${a.name || a.intro}`); continue; }
    const anchor = a.anchor || picked[0].href;
    const anchorVerified = ids.has(anchor) || [...ids].some((u) => u === anchor);
    if (!anchorVerified) problems.push(`anchor not in ed/ids/${a.spec}.json: ${anchor}`);
    // `all`: the spec splits one numbered list over several sections (flexbox 9.1-9.6); number continuously.
    const steps = a.all ? convertSteps(picked.flatMap((p) => p.steps || [])) : convertSteps(picked[0].steps);
    out.push({
      name: a.label || a.name,
      spec: a.spec,
      anchor,
      anchorVerified,
      intro: strip(picked[0].html).slice(0, 400),
      steps,
      source: { kind: 'source', repo: 'w3c/webref', path: `ed/${info.algorithms}`, revision: WEBREF, checked: GENERATED },
      specCrawl: { url: info.crawled, date: info.date, specRevision: info.revision },
    });
  }
  return { algorithms: out, problems };
}

// ---------- Bikeshed parsing for the cascade ----------
function bsText(s) {
  return strip(s
    .replace(/\[=([^=|\]]+)\|([^=\]]+)=\]/g, '$2').replace(/\[=([^=\]]+)=\]/g, '$1')
    .replace(/''([^']+)''/g, '$1').replace(/\[\[!?([^\]|]+)(\|([^\]]+))?\]\]/g, (_, a, __, b) => (b || `[${a}]`))
    .replace(/<<([^>]+)>>/g, '<$1>'));
}
function section(src, id) {
  const clean = src.replace(/<!--[\s\S]*?-->/g, '');
  const start = clean.search(new RegExp(`<h([2-4])[^>]*id=["']?${id}["']?`));
  if (start < 0) return null;
  const level = clean[start + 2];
  const rest = clean.slice(start + 5);
  const end = rest.search(new RegExp(`<h[2-${level}][\\s>]`));
  return clean.slice(start, end < 0 ? undefined : start + 5 + end);
}
function dlSteps(sec, specUrl, prefix = '') {
  const steps = [];
  const parts = sec.split(/<dt\b/).slice(1);
  parts.forEach((p, i) => {
    const id = (p.match(/^[^>]*id=["']?([\w-]+)/) || [])[1];
    const [dtPart, ...ddParts] = p.replace(/^[^>]*>/, '').split(/<dd\b[^>]*>/);
    const dd = ddParts.join(' ').split(/<\/dl>/)[0];
    const n = prefix ? `${prefix}.${i + 1}` : `${i + 1}`;
    const step = { n, text: `${bsText(dtPart)}: ${bsText(dd.split(/<ol>|<ul>/)[0])}`.slice(0, 1200) };
    if (id) step.anchor = `${specUrl}#${id}`;
    const ol = dd.match(/<ol>([\s\S]*?)<\/ol>/);
    if (ol) step.steps = ol[1].split(/<li>/).slice(1).map((li, j) => ({ n: `${n}.${j + 1}`, text: bsText(li) }));
    steps.push(step);
  });
  return steps;
}
async function cascade() {
  const problems = [];
  const algorithms = [];
  for (const s of ['css-cascade-5', 'css-cascade-6']) {
    const info = specInfo(s);
    const src = await fetchCached('processing-models', CSSWG, raw('w3c/csswg-drafts', CSSWG, `${s}/Overview.bs`), `${s}__Overview.bs`);
    const ids = new Set((await json(`ed/${info.ids}`)).ids);
    const url = info.nightly.url;
    const srcRef = { kind: 'source', repo: 'w3c/csswg-drafts', path: `${s}/Overview.bs`, revision: CSSWG, checked: GENERATED };
    const check = (a) => { const ok = ids.has(a); if (!ok) problems.push(`anchor not in ed/ids/${s}.json: ${a}`); return ok; };
    if (s === 'css-cascade-5') {
      const filt = section(src, 'filtering');
      const items = (filt.match(/<ul>([\s\S]*?)<\/ul>/) || [])[1] || '';
      algorithms.push({ name: 'filtering (declared values)', spec: s, anchor: `${url}#filtering`, anchorVerified: check(`${url}#filtering`),
        intro: bsText(filt.replace(/^<h\d[^>]*>[\s\S]*?<\/h\d>/, '').split(/<ul>/)[0]).slice(0, 600),
        steps: items.split(/<li>/).slice(1).map((li, j) => ({ n: `${j + 1}`, text: bsText(li) })), source: srcRef, specCrawl: { url, date: info.date, specRevision: info.revision } });
    }
    const sort = section(src, 'cascade-sort');
    const steps = dlSteps(sort, url);
    for (const st of steps) if (st.anchor) st.anchorVerified = check(st.anchor);
    algorithms.push({ name: `cascade sorting order (${s})`, spec: s, anchor: `${url}#cascade-sort`, anchorVerified: check(`${url}#cascade-sort`),
      intro: bsText(sort.replace(/^<h\d[^>]*>[\s\S]*?<\/h\d>/, '').split(/<dl>/)[0]).slice(0, 600), steps, source: srcRef, specCrawl: { url, date: info.date, specRevision: info.revision } });
    if (s === 'css-cascade-5') {
      const def = section(src, 'defaulting');
      algorithms.push({ name: 'defaulting (cascaded value to specified value)', spec: s, anchor: `${url}#defaulting`, anchorVerified: check(`${url}#defaulting`),
        intro: '', steps: def.replace(/^<h\d[^>]*>[\s\S]*?<\/h\d>/, '').split(/\n\s*\n/).map(bsText).filter((t) => t && !/^Note:/.test(t)).slice(0, 4).map((t, j) => ({ n: `${j + 1}`, text: t })),
        source: srcRef, specCrawl: { url, date: info.date, specRevision: info.revision } });
    }
  }
  return { algorithms, problems };
}

function md(model, algorithms) {
  const lines = [`# Processing model: ${model.title}`, '',
    `Generated by \`tools/collectors/processing-models\` from w3c/webref@${WEBREF.slice(0, 7)} (algorithm extracts) and w3c/csswg-drafts@${CSSWG.slice(0, 7)} (Bikeshed sources). Review state: draft.`,
    `Implemented in lite mode by: ${model.lite}. Cite a step as \`${model.model}/<algorithm>#<step>\` with the anchor below.`, ''];
  const render = (steps, depth) => {
    for (const s of steps) {
      const anchors = [s.anchor, ...(s.links || []).slice(0, 4).map((l) => `[${l.text}](${l.href})`)].filter(Boolean);
      lines.push(`${'  '.repeat(depth)}- **${s.n}** ${s.text}${anchors.length ? `  (${anchors.map((a) => (a.startsWith('[') ? a : `<${a}>`)).join(', ')})` : ''}`);
      if (s.steps) render(s.steps, depth + 1);
    }
  };
  for (const a of algorithms) {
    lines.push(`## ${a.name}`, '', `Spec: ${a.spec}, anchor <${a.anchor}>${a.anchorVerified ? '' : ' (anchor NOT verified in webref ids)'}; ${countSteps(a.steps)} steps.`, '');
    if (a.intro) lines.push(`> ${a.intro}`, '');
    render(a.steps, 0);
    lines.push('');
  }
  return lines.join('\n');
}

const dir = path.join(RESEARCH, 'specs', 'processing-models');
await mkdir(dir, { recursive: true });
const summary = [];
for (const m of MODELS) {
  const { algorithms, problems } = m.bikeshed ? await cascade() : await fromWebref(m);
  const record = {
    collector: 'processing-models',
    revision: `w3c/webref@${WEBREF} w3c/csswg-drafts@${CSSWG}`,
    generated: GENERATED,
    records: [{
      model: m.model, title: m.title, liteSection: m.lite, algorithms, problems,
      sources: [...new Map(algorithms.flatMap((a) => [a.source, { kind: 'spec', url: a.anchor, checked: GENERATED }]).map((s) => [JSON.stringify(s), s])).values()],
      review: 'draft',
    }],
  };
  await writeFile(path.join(dir, `${m.model}.json`), stableStringify(record));
  await writeFile(path.join(dir, `${m.model}.md`), md(m, algorithms));
  summary.push(`${m.model}: ${algorithms.length} algorithms, ${algorithms.reduce((a, x) => a + countSteps(x.steps), 0)} steps, ${problems.length} problems ${problems.join('; ')}`);
}
console.log(summary.join('\n'));
