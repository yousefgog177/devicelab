// ua-ch collector: extracts Chromium's UA-CH brand-list/GREASE algorithm constants at a pinned tag,
// checks the ESM port (brand-list.mjs) against the constants and against every brand-list expectation in
// user_agent_utils_unittest.cc, and emits the brand lists for the profile-set browser versions.
//
// Usage: node tools/collectors/ua-ch/index.mjs [chromiumTag ...]
// Output: research/browsers/ua-ch.json
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fetchCached, raw, writeRecords, ROOT } from '../lib/fetch-cached.mjs';
import * as port from './brand-list.mjs';

const CHECKED = '2026-12-20';
const pins = JSON.parse(await readFile(path.join(ROOT, 'research', 'pins.json'), 'utf8'));
const tags = process.argv.slice(2).length ? process.argv.slice(2) : [pins.browsers.chrome.sourceTag, pins.browsers.chrome.beta];
const BRAVE_TAG = pins.browsers.brave.sourceTag;

const UTILS = 'components/embedder_support/user_agent_utils.cc';
const TEST = 'components/embedder_support/user_agent_utils_unittest.cc';
const META = 'third_party/blink/common/user_agent/user_agent_metadata.cc';

// ---------- minimal C++ tokenizer (string literals, raw strings, identifiers, numbers, punctuation) ----------
function tokenize(src) {
  const toks = [];
  let i = 0, line = 1;
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { line++; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (src.startsWith('//', i)) { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (src.startsWith('/*', i)) { const e = src.indexOf('*/', i + 2); line += (src.slice(i, e).match(/\n/g) || []).length; i = e + 2; continue; }
    if (c === '#') { while (i < src.length && src[i] !== '\n') i++; continue; } // preprocessor line
    if (src.startsWith('R"(', i)) {
      const e = src.indexOf(')"', i + 3);
      toks.push({ t: 'str', v: src.slice(i + 3, e), line });
      line += (src.slice(i, e).match(/\n/g) || []).length; i = e + 2; continue;
    }
    if (c === '"') {
      let j = i + 1, v = '';
      while (src[j] !== '"') { if (src[j] === '\\') { const n = src[j + 1]; v += n === 'n' ? '\n' : n; j += 2; } else v += src[j++]; }
      toks.push({ t: 'str', v, line }); i = j + 1; continue;
    }
    if (c === "'") { const e = src.indexOf("'", i + 2); toks.push({ t: 'chr', v: src.slice(i + 1, e), line }); i = e + 1; continue; }
    const id = /^[A-Za-z_][A-Za-z0-9_]*(?:::[A-Za-z_][A-Za-z0-9_]*)*/.exec(src.slice(i, i + 200));
    if (id) { toks.push({ t: 'id', v: id[0], line }); i += id[0].length; continue; }
    const num = /^-?\d+u?/.exec(src.slice(i, i + 20));
    if (num && (c !== '-' || /[=(,]/.test(toks.at(-1)?.v ?? ''))) { toks.push({ t: 'num', v: Number.parseInt(num[0], 10), line }); i += num[0].length; continue; }
    const two = src.slice(i, i + 2);
    if (['==', '!=', '<=', '>=', '++', '->', '&&', '||'].includes(two)) { toks.push({ t: 'p', v: two, line }); i += 2; continue; }
    toks.push({ t: 'p', v: c, line }); i++;
  }
  return toks;
}

// ---------- check the port's constants against the source text ----------
function checkConstants(src) {
  const failures = [];
  const chars = /greasey_chars\s*=\s*\{([^}]*)\}/.exec(src);
  const parsedChars = chars ? [...chars[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]) : null;
  if (JSON.stringify(parsedChars) !== JSON.stringify(port.GREASEY_CHARS)) failures.push({ what: 'greasey_chars', source: parsedChars, port: port.GREASEY_CHARS });
  const vers = /greased_versions\s*=\s*\{([^}]*)\}/.exec(src);
  const parsedVers = vers ? [...vers[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]) : null;
  if (JSON.stringify(parsedVers) !== JSON.stringify(port.GREASED_VERSIONS)) failures.push({ what: 'greased_versions', source: parsedVers, port: port.GREASED_VERSIONS });
  for (const n of [3, 4]) {
    const re = new RegExp(`std::array<std::array<size_t, ${n}>, \\d+> orders\\{\\s*\\{([\\s\\S]*?)\\}\\};`);
    const m = re.exec(src);
    const parsed = m ? [...m[1].matchAll(/\{([\d,\s]+)\}/g)].map((x) => x[1].split(',').map((s) => Number(s.trim()))) : null;
    if (JSON.stringify(parsed) !== JSON.stringify(port.ORDERS[n])) failures.push({ what: `orders${n}`, source: parsed, port: port.ORDERS[n] });
  }
  // Structural checks on the algorithm body.
  const needles = [
    'greasey_chars[(seed) % greasey_chars.size()], "A",',
    'greasey_chars[(seed + 1) % greasey_chars.size()], "Brand"',
    'greased_versions[seed % greased_versions.size()]',
    'base::StrCat({greasey_version, ".0.0.0"})',
    'brand_version_list = {std::move(greasey_bv),',
    'return {seed % size, (seed + 1) % size};',
    'shuffled_brand_version_list[order[i]] = brand_version_list[i];',
    'return ShuffleBrandList(brand_version_list, seed);',
  ];
  for (const n of needles) if (!src.replace(/\s+/g, ' ').includes(n.replace(/\s+/g, ' '))) failures.push({ what: 'structure', missing: n });
  return failures;
}

function lineOf(src, needle) {
  const idx = src.indexOf(needle);
  return idx < 0 ? null : src.slice(0, idx).split('\n').length;
}

// ---------- interpret the brand-list unit tests ----------
function splitTests(toks) {
  const tests = [];
  for (let i = 0; i < toks.length; i++) {
    if ((toks[i].v === 'TEST_F' || toks[i].v === 'TEST') && toks[i + 1]?.v === '(') {
      const name = toks[i + 4].v;
      let j = i; while (toks[j].v !== '{') j++;
      let depth = 0, k = j;
      for (; k < toks.length; k++) { if (toks[k].v === '{') depth++; if (toks[k].v === '}' && --depth === 0) break; }
      tests.push({ name, line: toks[i].line, body: toks.slice(j + 1, k) });
      i = k;
    }
  }
  return tests;
}

function splitStatements(body) {
  const out = []; let cur = []; let depth = 0;
  for (const t of body) {
    if (t.v === '(' || t.v === '{' || t.v === '[') depth++;
    if (t.v === ')' || t.v === '}' || t.v === ']') depth--;
    if (t.v === ';' && depth === 0 && t.t === 'p') { out.push(cur); cur = []; continue; }
    cur.push(t);
  }
  if (cur.length) out.push(cur);
  return out;
}

// split a token list on top-level commas
function splitArgs(toks) {
  const args = []; let cur = []; let depth = 0;
  for (const t of toks) {
    if (t.t === 'p' && ['(', '{', '['].includes(t.v)) depth++;
    if (t.t === 'p' && [')', '}', ']'].includes(t.v)) depth--;
    if (t.t === 'p' && t.v === ',' && depth === 0) { args.push(cur); cur = []; continue; }
    cur.push(t);
  }
  if (cur.length) args.push(cur);
  return args;
}

function interpretTests(src) {
  const toks = tokenize(src);
  const tests = splitTests(toks).filter((t) => /BrandVersion|Greased/.test(t.name));
  const results = [];
  for (const test of tests) {
    const env = { metadata: { major: [], full: [] }, vars: {} };
    const evalExpr = (e) => {
      const s = e.map((t) => t.v).join(' ');
      if (e.length === 1 && e[0].t === 'str') return e[0].v;
      if (e.length === 1 && e[0].t === 'num') return e[0].v;
      if (e.length === 1 && e[0].t === 'id' && e[0].v in env.vars) return env.vars[e[0].v];
      if (e[0].v === 'std::nullopt') return null;
      if (e[0].v === 'blink::UserAgentBrandVersionType::kMajorVersion') return 'major';
      if (e[0].v === 'blink::UserAgentBrandVersionType::kFullVersion') return 'full';
      if (e[0].v === 'base::StrCat') { const inner = e.slice(3, -2); return splitArgs(inner).map(evalExpr).join(''); }
      if (s === 'metadata . SerializeBrandMajorVersionList ( )') return port.serializeBrandList(env.metadata.major);
      if (s === 'metadata . SerializeBrandFullVersionList ( )') return port.serializeBrandList(env.metadata.full);
      if (e.length === 3 && e[1].v === '.' && env.vars[e[0].v] && typeof env.vars[e[0].v] === 'object') return env.vars[e[0].v][e[2].v];
      if (e[0].v === 'GenerateBrandVersionList') {
        const a = splitArgs(e.slice(2, -1)).map(evalExpr);
        return port.generateBrandVersionList(a[0], a[1], a[2], a[3], a[4] ?? null);
      }
      if (e[0].v === 'GetGreasedUserAgentBrandVersion') {
        const a = splitArgs(e.slice(2, -1)).map(evalExpr);
        return port.getGreasedBrandVersion(a[0], a[1]);
      }
      if (e[0].v === '{') { const a = splitArgs(e.slice(1, -1)).map(evalExpr); return { brand: a[0], version: a[1] }; }
      throw new Error(`unsupported expression: ${s}`);
    };
    for (const st of splitStatements(test.body)) {
      const s = st.map((t) => t.v).join(' ');
      const line = st[0]?.line;
      try {
        if (/^(EXPECT_DCHECK_DEATH|EXPECT_THAT)/.test(s)) { results.push({ test: test.name, line, kind: 'skipped', reason: st[0].v === 'EXPECT_THAT' ? 'depends on the build version (GetUserAgentBrandMajorVersionList)' : 'DCHECK death test; the port throws RangeError for negative seeds' }); continue; }
        if (st[0].v === 'for') {
          // GetGreasedUserAgentBrandVersionNoLeadingWhitespace: seeds 0..109 never start with a space.
          let ok = true;
          for (let i = 0; i < 110; i++) for (const ty of ['major', 'full']) if (port.getGreasedBrandVersion(i, ty).brand[0] === ' ') ok = false;
          results.push({ test: test.name, line, kind: 'loop-no-leading-space', pass: ok });
          continue;
        }
        if (s.startsWith('blink::UserAgentMetadata metadata') || s.startsWith('blink::UserAgentBrandVersion greased_bv') && st.length === 2) continue;
        if (/^metadata \. brand_(version|full_version)_list =/.test(s)) {
          const which = st[2].v === 'brand_version_list' ? 'major' : 'full';
          const rhs = st.slice(4);
          if (rhs[0].v !== 'GenerateBrandVersionList') { results.push({ test: test.name, line, kind: 'skipped', reason: `${rhs[0].v} uses the build's own version` }); env.metadata[which] = null; continue; }
          env.metadata[which] = evalExpr(rhs);
          continue;
        }
        const decl = /^(?:std::string|blink::UserAgentBrandVersion) (\w+) =/.exec(s);
        if (decl) { env.vars[decl[1]] = evalExpr(st.slice(3)); continue; }
        const asg = /^(\w+) =/.exec(s);
        if (asg && st[1].v === '=') { env.vars[asg[1]] = evalExpr(st.slice(2)); continue; }
        if (st[0].v === 'EXPECT_EQ' || st[0].v === 'EXPECT_NE') {
          const [a, b] = splitArgs(st.slice(2, -1));
          if (env.metadata.major === null || env.metadata.full === null) { results.push({ test: test.name, line, kind: 'skipped', reason: 'metadata set from build version' }); continue; }
          const va = evalExpr(a), vb = evalExpr(b);
          if (typeof va === 'string' && va.length === 1 && b.length === 1) { /* char compare */ }
          const pass = st[0].v === 'EXPECT_EQ' ? va === vb : va !== vb;
          results.push({ test: test.name, line, kind: st[0].v, expected: st[0].v === 'EXPECT_EQ' ? (a.length === 1 || a[0].v === 'base::StrCat' ? va : vb) : undefined, actual: st[0].v === 'EXPECT_EQ' ? (a.length === 1 || a[0].v === 'base::StrCat' ? vb : va) : undefined, pass });
          continue;
        }
        results.push({ test: test.name, line, kind: 'unhandled', statement: s });
      } catch (err) {
        results.push({ test: test.name, line, kind: 'error', statement: s, error: String(err.message) });
      }
    }
  }
  return results;
}

// ---------- main ----------
const runs = [];
for (const tag of tags) {
  const utils = await fetchCached('ua-ch', tag, raw('chromium/chromium', tag, UTILS), UTILS);
  const test = await fetchCached('ua-ch', tag, raw('chromium/chromium', tag, TEST), TEST);
  const meta = await fetchCached('ua-ch', tag, raw('chromium/chromium', tag, META), META);
  const constantFailures = checkConstants(utils);
  const testResults = interpretTests(test);
  const checked = testResults.filter((r) => r.kind === 'EXPECT_EQ' || r.kind === 'EXPECT_NE' || r.kind === 'loop-no-leading-space');
  const failed = checked.filter((r) => !r.pass);
  const unhandled = testResults.filter((r) => r.kind === 'unhandled' || r.kind === 'error');
  runs.push({
    tag,
    constantFailures,
    lines: {
      GetUserAgentBrandList: lineOf(utils, 'const blink::UserAgentBrandList GetUserAgentBrandList('),
      GetRandomOrder: lineOf(utils, 'std::vector<size_t> GetRandomOrder('),
      GenerateBrandVersionList: lineOf(utils, 'blink::UserAgentBrandList GenerateBrandVersionList('),
      GetGreasedUserAgentBrandVersion: lineOf(utils, 'blink::UserAgentBrandVersion GetGreasedUserAgentBrandVersion('),
      SerializeBrandVersionList: lineOf(meta, 'std::string SerializeBrandVersionList('),
    },
    unittest: { assertionsChecked: checked.length, passed: checked.length - failed.length, failed, unhandled, skipped: testResults.filter((r) => r.kind === 'skipped') },
  });
  console.error(`${tag}: constants ${constantFailures.length ? 'MISMATCH' : 'ok'}; unit-test assertions ${checked.length - failed.length}/${checked.length} pass; unhandled ${unhandled.length}`);
}

// Brave's override, checked structurally.
const braveOverride = await fetchCached('ua-ch', `brave-${BRAVE_TAG}`, raw('brave/brave-core', BRAVE_TAG, 'chromium_src/' + UTILS), 'chromium_src/' + UTILS);
const bravePatch = await fetchCached('ua-ch', `brave-${BRAVE_TAG}`, raw('brave/brave-core', BRAVE_TAG, 'patches/components-embedder_support-user_agent_utils.cc.patch'), 'patches/components-embedder_support-user_agent_utils.cc.patch');
const braveChecks = {
  brandIsBrave: /kBraveBrandNameForCHUA\[\]\s*=\s*"Brave"/.test(braveOverride),
  fullVersionIsMajorDotZeros: /BRAVE_BRAND_VERSION_OVERRIDE_FOR_FULL_BRAND_VERSION_TYPE\s*\\\s*base::StrCat\(\{major_version, "\.0\.0\.0"\}\)/.test(braveOverride),
  patchAppliesBothMacros: bravePatch.includes('+  BRAVE_GET_USER_AGENT_BRAND_LIST') && bravePatch.includes('+          ? BRAVE_BRAND_VERSION_OVERRIDE_FOR_FULL_BRAND_VERSION_TYPE'),
};

// Edge: the vendor doc's sample Sec-CH-UA (one major version) checked against the port.
const edgeHtml = await fetchCached('ua-ch', 'vendor-docs', 'https://learn.microsoft.com/en-us/microsoft-edge/web-platform/user-agent-guidance', 'edge-user-agent-guidance.html');
const edgeText = edgeHtml.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const edgeSamples = [...edgeText.matchAll(/Sec-CH-UA ("[^"]+";v="\d+"(?:, "[^"]+";v="\d+")+)/g)].map((m) => m[1]);
const edgeDocChecks = edgeSamples.map((sample) => {
  const major = Number(/"Microsoft Edge";v="(\d+)"/.exec(sample)?.[1]);
  const ported = Number.isFinite(major) ? port.serializeBrandList(port.generateBrandVersionList(major, 'Microsoft Edge', String(major), 'major')) : null;
  return { sample, major, ported, match: ported === sample };
});
console.error(`edge vendor-doc samples: ${edgeDocChecks.map((c) => `${c.major}:${c.match ? 'match' : 'differs'}`).join(', ') || 'none found'}`);

const src = (repo, p, revision, lines) => ({ kind: 'source', repo, path: p, revision, ...(lines ? { lines } : {}), checked: CHECKED });
const primary = runs[0];
const L = primary.lines;
const algoSources = [
  src('chromium/src', UTILS, primary.tag, `${L.GetUserAgentBrandList}-${L.GetUserAgentBrandList + 21},${L.GetRandomOrder}-${L.GetRandomOrder + 42},${L.GenerateBrandVersionList - 7}-${L.GetGreasedUserAgentBrandVersion + 17}`),
  src('chromium/src', TEST, primary.tag),
  src('chromium/src', META, primary.tag, `${L.SerializeBrandVersionList}-${L.SerializeBrandVersionList + 28}`),
];
const braveSources = [
  src('brave/brave-core', 'chromium_src/' + UTILS, BRAVE_TAG),
  src('brave/brave-core', 'patches/components-embedder_support-user_agent_utils.cc.patch', BRAVE_TAG),
];
const edgeDoc = { kind: 'vendor-doc', url: 'https://learn.microsoft.com/en-us/microsoft-edge/web-platform/user-agent-guidance', retrieved: CHECKED };

const profileBrowsers = [
  { id: 'chrome-stable', product: 'chrome', fullVersion: pins.browsers.chrome.stable, sources: algoSources, status: 'derived-from-source' },
  { id: 'chrome-beta', product: 'chrome', fullVersion: pins.browsers.chrome.beta, sources: algoSources, status: 'derived-from-source' },
  { id: 'chromium-stable', product: 'chromium', fullVersion: pins.browsers.chrome.stable, sources: algoSources, status: 'derived-from-source' },
  { id: 'brave-stable', product: 'brave', fullVersion: pins.browsers.chrome.stable, browserVersion: pins.browsers.brave.stable, sources: [...algoSources, ...braveSources], status: 'derived-from-source' },
  { id: 'edge-stable', product: 'edge', fullVersion: pins.browsers.edge.stable, chromiumFullVersion: null, sources: [...algoSources, edgeDoc], status: 'needs-probe' },
  { id: 'edge-beta', product: 'edge', fullVersion: pins.browsers.edge.beta, chromiumFullVersion: null, sources: [...algoSources, edgeDoc], status: 'needs-probe' },
];

const records = [];
records.push({
  id: 'ua-ch-algorithm',
  kind: 'algorithm',
  description: 'Chromium brand list: [GREASE, Chromium, product brand?, additional?] permuted by a fixed table indexed by major % (n!); GREASE brand "Not<c1>A<c2>Brand" with c1 = chars[major % 11], c2 = chars[(major+1) % 11], version ["8","99","24"][major % 3] (".0.0.0" appended in the full-version list). Serialized as an RFC 8941 list: "brand";v="version", joined by ", ".',
  constants: { greaseyChars: port.GREASEY_CHARS, greasedVersions: port.GREASED_VERSIONS, permutationTableSizes: { 2: 2, 3: 6, 4: 24 } },
  port: 'tools/collectors/ua-ch/brand-list.mjs',
  verification: runs.map((r) => ({ tag: r.tag, constantsMatchSource: r.constantFailures.length === 0, constantFailures: r.constantFailures, unitTestAssertions: r.unittest.assertionsChecked, unitTestPassed: r.unittest.passed, failures: r.unittest.failed, unhandled: r.unittest.unhandled, skipped: r.unittest.skipped })),
  brave: { brand: 'Brave', fullVersionListUsesMajorDotZeros: braveChecks.fullVersionIsMajorDotZeros, checks: braveChecks },
  edgeVendorDocSamples: edgeDocChecks,
  sources: [...algoSources, ...braveSources, edgeDoc],
  review: 'draft',
});
for (const b of profileBrowsers) {
  const lists = port.brandLists(b);
  const major = b.fullVersion.split('.')[0];
  records.push({
    id: `ua-ch-${b.id}`,
    kind: 'brand-list',
    product: b.product,
    browserVersion: b.browserVersion ?? b.fullVersion,
    chromiumMajor: Number(major),
    secChUa: lists.secChUa,
    secChUaFullVersionList: b.product === 'edge' ? null : lists.secChUaFullVersionList,
    brands: lists.brands,
    fullVersionList: b.product === 'edge' ? null : lists.fullVersionList,
    status: b.status,
    ...(b.status === 'needs-probe' ? { probe: 'Launch Edge at this version on the Windows reference host, request a page from the network lab with Accept-CH: Sec-CH-UA-Full-Version-List, and record Sec-CH-UA, Sec-CH-UA-Full-Version-List and navigator.userAgentData.brands. The Sec-CH-UA value here assumes Edge keeps the upstream algorithm with brand "Microsoft Edge"; the full-version list is left null because the version Edge puts on the Chromium brand is closed-source.' } : {}),
    sources: b.sources,
    review: 'draft',
  });
}

const header = { collector: 'ua-ch', revision: tags.join(','), generated: CHECKED, braveRevision: BRAVE_TAG };
const out = await writeRecords('browsers/ua-ch.json', header, records);
console.error(`wrote ${out}`);
const bad = runs.some((r) => r.constantFailures.length || r.unittest.failed.length || r.unittest.unhandled.length);
process.exitCode = bad ? 1 : 0;
