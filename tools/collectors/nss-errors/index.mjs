// nss-errors: extract SEC_ERROR_*, SSL_ERROR_* and MOZILLA_PKIX_ERROR_* names, numeric codes,
// NSS's English descriptions and Firefox's localized (en-US Fluent) messages, at each pinned
// Firefox tag (release, ESR, beta). Also emits Firefox's cert-error page strings (certError.ftl).
// Usage: node tools/collectors/nss-errors/index.mjs
// Output: research/network/nss-errors.json and research/network/firefox-cert-error-strings.json
import { fetchCached, raw, writeRecords } from '../lib/fetch-cached.mjs';

const REPO = 'mozilla-firefox/firefox';
const TAGS = [
  { tag: 'FIREFOX_162_0_1_RELEASE', channel: 'release', browsers: ['firefox-162'] },
  { tag: 'FIREFOX_153_9_0esr_RELEASE', channel: 'esr', browsers: ['firefox-153esr'] },
  { tag: 'FIREFOX_163_0b6_RELEASE', channel: 'beta', browsers: ['firefox-163-beta'] },
];
const FILES = {
  secerr: 'security/nss/lib/util/secerr.h',
  SECerrs: 'security/nss/lib/util/SECerrs.h',
  sslerr: 'security/nss/lib/ssl/sslerr.h',
  SSLerrs: 'security/nss/lib/ssl/SSLerrs.h',
  pkixnss: 'security/nss/lib/mozpkix/include/pkix/pkixnss.h',
  nsserrorsFtl: 'toolkit/locales/en-US/toolkit/neterror/nsserrors.ftl',
  certErrorFtl: 'toolkit/locales/en-US/toolkit/neterror/certError.ftl',
  tagInfo: 'security/nss/TAG-INFO',
};
const BASES = { SEC_ERROR_BASE: -0x2000, SSL_ERROR_BASE: -0x3000, ERROR_BASE: -0x4000 };
const CHECKED = '2026-12-20';

const src = (tag, path, lines) => ({ kind: 'source', repo: 'mozilla-firefox/firefox', path, revision: tag, lines, checked: CHECKED });

// enum entries "NAME = (BASE + n)" with their line numbers
function parseEnum(text) {
  const map = new Map();
  text.split(/\r?\n/).forEach((l, i) => {
    const m = l.match(/^\s*((?:SEC|SSL|MOZILLA_PKIX|XP)_\w+)\s*(?:\/\*[^*]*\*\/\s*)?=\s*\(?\s*(SEC_ERROR_BASE|SSL_ERROR_BASE|ERROR_BASE)\s*\+\s*(\d+)\s*\)?/);
    if (m) map.set(m[1], { code: BASES[m[2]] + Number(m[3]), line: i + 1 });
  });
  return map;
}
// ER3(NAME, BASE + n, "desc" "desc")
function parseER3(text) {
  const map = new Map();
  const lines = text.split(/\r?\n/);
  const re = /ER3\(\s*(\w+)\s*,\s*\(?\s*(\w+)\s*\+\s*(\d+)\s*\)?\s*,\s*((?:"(?:[^"\\]|\\\r?\n|\\.)*"\s*)+)\)/g;
  let m;
  while ((m = re.exec(text))) {
    const line = text.slice(0, m.index).split('\n').length;
    const endLine = line + m[0].split('\n').length - 1;
    const desc = [...m[4].matchAll(/"((?:[^"\\]|\\\r?\n|\\.)*)"/g)].map((x) => x[1]).join('').replace(/\\\r?\n/g, '').replace(/\\"/g, '"');
    map.set(m[1], { code: BASES[m[2]] + Number(m[3]), desc, lines: `${line}-${endLine}` });
  }
  void lines;
  return map;
}
// Fluent: id = value (single line, or multi-line indented continuation)
function parseFtl(text) {
  const map = new Map();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^([a-z][\w-]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let val = m[2];
    let j = i + 1;
    while (j < lines.length && (/^\s+\S/.test(lines[j]) || (lines[j] === '' && j + 1 < lines.length && /^\s+\S/.test(lines[j + 1])))) {
      val += (val ? '\n' : '') + lines[j].trim();
      j++;
    }
    map.set(m[1], { value: val.trim(), lines: `${i + 1}-${j}` });
  }
  return map;
}

const records = [];
const certStrings = [];
const nssVersions = {};
for (const { tag, channel, browsers } of TAGS) {
  const t = {};
  for (const [k, p] of Object.entries(FILES)) t[k] = await fetchCached('nss-errors', tag, raw(REPO, tag, p), p.split('/').pop());
  nssVersions[tag] = t.tagInfo.trim();
  const enums = new Map([...parseEnum(t.secerr), ...parseEnum(t.sslerr)]);
  const pkixEnum = parseEnum(t.pkixnss);
  const descs = new Map([...parseER3(t.SECerrs), ...parseER3(t.SSLerrs)]);
  const ftl = parseFtl(t.nsserrorsFtl);
  const all = new Map();
  for (const [name, v] of enums) all.set(name, { ...v, header: name.startsWith('SSL_') ? FILES.sslerr : FILES.secerr });
  for (const [name, v] of pkixEnum) all.set(name, { ...v, header: FILES.pkixnss });
  for (const [name, e] of all) {
    const family = name.startsWith('SSL_') ? 'SSL_ERROR' : name.startsWith('MOZILLA_PKIX') ? 'MOZILLA_PKIX_ERROR' : name.startsWith('XP_') ? 'SEC_ERROR (XP_ legacy alias)' : 'SEC_ERROR';
    const d = descs.get(name);
    const ftlId = name.toLowerCase().replace(/_/g, '-');
    const f = ftl.get(ftlId);
    const sources = [src(tag, e.header, String(e.line))];
    if (d) sources.push(src(tag, family === 'SSL_ERROR' ? FILES.SSLerrs : FILES.SECerrs, d.lines));
    if (f) sources.push(src(tag, FILES.nsserrorsFtl, f.lines));
    records.push({
      family: 'firefox', firefoxTag: tag, channel, browsers, nssVersion: nssVersions[tag],
      name, errorFamily: family, code: e.code, codeHex: `-0x${(-e.code).toString(16)}`,
      nssDescription: d ? d.desc : null,
      fluentId: f ? ftlId : null, localizedMessage: f ? f.value : null,
      sources, review: 'draft',
    });
  }
  for (const [id, v] of parseFtl(t.certErrorFtl)) {
    certStrings.push({ firefoxTag: tag, channel, id, value: v.value, sources: [src(tag, FILES.certErrorFtl, v.lines)], review: 'draft' });
  }
}
records.sort((a, b) => a.firefoxTag.localeCompare(b.firefoxTag) || b.code - a.code);
certStrings.sort((a, b) => a.firefoxTag.localeCompare(b.firefoxTag) || a.id.localeCompare(b.id));
const counts = {};
for (const r of records) {
  counts[r.firefoxTag] ??= {};
  counts[r.firefoxTag][r.errorFamily] = (counts[r.firefoxTag][r.errorFamily] || 0) + 1;
}
const header = { collector: 'nss-errors', revision: TAGS.map((x) => x.tag).join(','), generated: CHECKED, nssVersions, counts };
console.log('wrote', await writeRecords('network/nss-errors.json', header, records), counts);
console.log('wrote', await writeRecords('network/firefox-cert-error-strings.json',
  { collector: 'nss-errors', revision: header.revision, generated: CHECKED, sourcePath: FILES.certErrorFtl }, certStrings), certStrings.length);
