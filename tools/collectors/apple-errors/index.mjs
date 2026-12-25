// apple-errors: Safari-side network error codes (NSURLErrorDomain and kCFErrorDomainCFNetwork).
// The macOS SDK headers (NSURLError.h, CFNetworkErrors.h) are not available on this Windows host,
// so the collector combines three public sources and records which one supplies each field:
//   1. Apple developer documentation JSON (names, abstracts) -- authoritative for names and meaning.
//   2. swiftlang/swift-corelibs-foundation NSURLError.swift (Apple's open-source Foundation) -- NSURLError numeric codes.
//   3. dotnet/macios src/CoreFoundation/CFNetwork.cs (Microsoft's .NET bindings generated from the Xcode SDK headers)
//      -- CFNetworkErrors numeric codes. Secondary source: values must be re-checked against the SDK header on a Mac.
// Usage: node tools/collectors/apple-errors/index.mjs
// Output: research/network/apple-errors.json
import { fetchCached, raw, writeRecords } from '../lib/fetch-cached.mjs';

const CHECKED = '2026-12-20';
const CORELIBS = { repo: 'swiftlang/swift-corelibs-foundation', tag: 'swift-6.4.4-RELEASE', path: 'Sources/Foundation/NSURLError.swift' };
const MACIOS = { repo: 'dotnet/macios', tag: 'dotnet-11.0.1xx-xcode27.3-11109', path: 'src/CoreFoundation/CFNetwork.cs' };
const DOCS = {
  urlError: 'https://developer.apple.com/tutorials/data/documentation/foundation/urlerror/code.json',
  cfNetwork: 'https://developer.apple.com/tutorials/data/documentation/cfnetwork/cfnetworkerrors.json',
};
const DOC_PAGES = {
  urlError: 'https://developer.apple.com/documentation/foundation/urlerror/code',
  cfNetwork: 'https://developer.apple.com/documentation/cfnetwork/cfnetworkerrors',
};

const text = (arr) => (arr || []).map((a) => a.text ?? (a.code ? a.code : '')).join('').trim();

function docCases(json) {
  const d = JSON.parse(json);
  const ids = d.topicSections.flatMap((s) => s.identifiers);
  return ids.map((id) => d.references[id]).filter((r) => r && r.kind === 'symbol').map((r) => ({
    title: r.title, nav: (r.navigatorTitle || [{}])[0].text || null,
    swiftName: (r.fragments || []).filter((f) => f.kind === 'identifier').map((f) => f.text)[0] || null,
    abstract: text(r.abstract), url: `https://developer.apple.com${r.url}`,
  }));
}

function corelibsCodes(src) {
  const out = new Map();
  src.split(/\r?\n/).forEach((l, i) => {
    const m = l.match(/public var (NSURLError\w+): Int \{ return (-?\d+) \}/);
    if (m && !m[1].startsWith('NSURLErrorCancelledReason')) out.set(m[1], { code: Number(m[2]), line: i + 1 });
  });
  return out;
}

function maciosCodes(src) {
  const out = new Map();
  let inEnum = false;
  src.split(/\r?\n/).forEach((l, i) => {
    if (/enum CFNetworkErrors\b/.test(l)) inEnum = true;
    else if (inEnum && /^\s*\}/.test(l)) inEnum = false;
    const m = inEnum && l.match(/^\s*(\w+)\s*=\s*(-?\d+),/);
    if (m) out.set(m[1], { code: Number(m[2]), line: i + 1 });
  });
  return out;
}

const norm = (s) => s.toLowerCase().replace(/^kcf/, '').replace(/stream/g, '').replace(/error/g, '').replace(/^url/, '')
  .replace(/^hosthost/, 'host').replace(/^httpcookie/, '');

const [urlDoc, cfDoc, corelibs, macios] = await Promise.all([
  fetchCached('apple-errors', 'docs-2026-12-20', DOCS.urlError, 'urlerror-code.json'),
  fetchCached('apple-errors', 'docs-2026-12-20', DOCS.cfNetwork, 'cfnetworkerrors.json'),
  fetchCached('apple-errors', CORELIBS.tag, raw(CORELIBS.repo, CORELIBS.tag, CORELIBS.path), 'NSURLError.swift'),
  fetchCached('apple-errors', MACIOS.tag, raw(MACIOS.repo, MACIOS.tag, MACIOS.path), 'CFNetwork.cs'),
]);

const records = [];
const gaps = [];
// NSURLErrorDomain
const nsCodes = corelibsCodes(corelibs);
const urlCases = docCases(urlDoc);
const seen = new Set();
for (const c of urlCases) {
  const guess = `NSURLError${c.swiftName[0].toUpperCase()}${c.swiftName.slice(1)}`;
  const objcName = [...nsCodes.keys()].find((k) => k.toLowerCase() === guess.toLowerCase()) || guess;
  const v = nsCodes.get(objcName);
  seen.add(objcName);
  const sources = [{ kind: 'vendor-doc', url: c.url, retrieved: CHECKED }];
  if (v) sources.push({ kind: 'source', repo: CORELIBS.repo, path: CORELIBS.path, revision: CORELIBS.tag, lines: String(v.line), checked: CHECKED });
  else gaps.push(`${objcName}: no numeric value in ${CORELIBS.repo}@${CORELIBS.tag}`);
  records.push({
    family: 'safari', domain: 'NSURLErrorDomain', name: objcName, swiftName: `URLError.Code.${c.swiftName}`,
    code: v ? v.code : null, codeSource: v ? 'swift-corelibs-foundation' : null,
    description: c.abstract, status: v ? 'verified' : 'needs-probe', sources, review: 'draft',
  });
}
for (const [name, v] of nsCodes) {
  if (seen.has(name)) continue;
  records.push({
    family: 'safari', domain: 'NSURLErrorDomain', name, swiftName: null, code: v.code, codeSource: 'swift-corelibs-foundation',
    description: '', status: 'unverified',
    sources: [{ kind: 'source', repo: CORELIBS.repo, path: CORELIBS.path, revision: CORELIBS.tag, lines: String(v.line), checked: CHECKED }],
    review: 'draft',
  });
  gaps.push(`${name}: in swift-corelibs-foundation but not listed in Apple's URLError.Code documentation`);
}
// kCFErrorDomainCFNetwork
const cfCodes = maciosCodes(macios);
const byNorm = new Map([...cfCodes].map(([k, v]) => [norm(k), { name: k, ...v }]));
for (const c of docCases(cfDoc)) {
  if (!c.nav || !c.nav.startsWith('kCF')) continue;
  const v = byNorm.get(norm(c.nav));
  const sources = [{ kind: 'vendor-doc', url: c.url, retrieved: CHECKED }];
  if (v) sources.push({ kind: 'source', repo: MACIOS.repo, path: MACIOS.path, revision: MACIOS.tag, lines: String(v.line), checked: CHECKED });
  else gaps.push(`${c.nav}: no numeric value matched in ${MACIOS.repo}@${MACIOS.tag}`);
  records.push({
    family: 'safari', domain: 'kCFErrorDomainCFNetwork', name: c.nav, swiftName: c.swiftName ? `CFNetworkErrors.${c.swiftName}` : null,
    code: v ? v.code : null, codeSource: v ? 'dotnet-macios (generated from Xcode SDK headers; secondary)' : null,
    description: c.abstract,
    status: v ? 'unverified' : 'needs-probe',
    sources, review: 'draft',
  });
}
records.sort((a, b) => a.domain.localeCompare(b.domain) || (b.code ?? 0) - (a.code ?? 0) || a.name.localeCompare(b.name));
const header = {
  collector: 'apple-errors',
  revision: `${CORELIBS.repo}@${CORELIBS.tag}; ${MACIOS.repo}@${MACIOS.tag}; Apple docs retrieved ${CHECKED}`,
  generated: CHECKED,
  gap: 'macOS SDK headers NSURLError.h and CFNetworkErrors.h were not read (no macOS SDK on this host). NSURLError codes come from Apple\'s open-source swift-corelibs-foundation; CFNetworkErrors codes come from dotnet/macios bindings and are marked unverified until checked against the SDK header on a Mac (xcrun --show-sdk-path).',
  docPages: DOC_PAGES,
  gaps: gaps.sort(),
};
console.log('wrote', await writeRecords('network/apple-errors.json', header, records), records.length, 'gaps', gaps.length);
