// root-stores: root sets per browser version, with constraints and distrust dates.
//   Chrome Root Store: net/data/ssl/chrome_root_store/root_store.textproto at each pinned Chromium tag.
//   Mozilla (NSS builtins): security/nss/lib/ckfw/builtins/certdata.txt at each pinned Firefox tag.
//   Apple: the current trust-store list published on support.apple.com (HTML table).
// Usage: node tools/collectors/root-stores/index.mjs
// Output: research/network/root-stores.json (per-root records) and research/network/root-stores-summary.json
import { createHash } from 'node:crypto';
import { fetchCached, raw, writeRecords } from '../lib/fetch-cached.mjs';

const CHECKED = '2026-12-20';
const CHROME = [
  { tag: '159.0.8154.112', channel: 'stable', browsers: ['chrome-159', 'edge-159 (unverified: Edge uses the Microsoft root program on Windows)', 'brave-1.101'] },
  { tag: '161.0.8219.4', channel: 'beta', browsers: ['chrome-161-beta'] },
];
const FIREFOX = [
  { tag: 'FIREFOX_162_0_1_RELEASE', channel: 'release', browsers: ['firefox-162'] },
  { tag: 'FIREFOX_153_9_0esr_RELEASE', channel: 'esr', browsers: ['firefox-153esr'] },
  { tag: 'FIREFOX_163_0b6_RELEASE', channel: 'beta', browsers: ['firefox-163-beta'] },
];
const APPLE = { url: 'https://support.apple.com/en-us/149945', index: 'https://support.apple.com/en-us/103272' };
const CRS_PATH = 'net/data/ssl/chrome_root_store/root_store.textproto';
const CERTDATA = 'security/nss/lib/ckfw/builtins/certdata.txt';

// ---------- Chrome Root Store textproto ----------
function parseTextproto(text) {
  const lines = text.split(/\r?\n/);
  const version = Number((text.match(/^version_major:\s*(\d+)/m) || [])[1]);
  const entries = [];
  let cur = null, comments = [], depth = 0, constraint = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (!cur) {
      if (l.startsWith('#')) { comments.push(l.replace(/^#\s?/, '')); continue; }
      const m = l.match(/^(trust_anchors|additional_certs)\s*\{/);
      if (m) {
        cur = { kind: m[1] === 'trust_anchors' ? 'trust-anchor' : 'additional-cert', startLine: i + 1, comments, constraints: [], evPolicyOids: [] };
        depth = 1; comments = [];
        continue;
      }
      if (l === '') comments = [];
      continue;
    }
    if (/^constraints:?\s*\{/.test(l)) { constraint = {}; depth++; continue; }
    if (l === '}') {
      depth--;
      if (constraint && depth === 1) { cur.constraints.push(constraint); constraint = null; continue; }
      if (depth === 0) { cur.endLine = i + 1; entries.push(cur); cur = null; }
      continue;
    }
    const kv = l.match(/^(\w+):\s*(.*?)\s*(?:#.*)?$/);
    if (!kv) continue;
    let [, k, v] = kv;
    v = v.replace(/^"(.*)"$/, '$1');
    const target = constraint || cur;
    if (k === 'ev_policy_oids') cur.evPolicyOids.push(v);
    else if (k === 'permitted_dns_names') (target.permittedDnsNames ??= []).push(v);
    else target[k] = /^\d+$/.test(v) ? Number(v) : v === 'true' ? true : v === 'false' ? false : v;
  }
  return { version, entries };
}
const iso = (sec) => new Date(sec * 1000).toISOString().replace('.000Z', 'Z');

// ---------- NSS certdata.txt ----------
function octal(lines) {
  const bytes = [];
  for (const l of lines) for (const m of l.matchAll(/\\([0-7]{3})/g)) bytes.push(parseInt(m[1], 8));
  return Buffer.from(bytes);
}
function parseCertdata(text) {
  const lines = text.split(/\r?\n/);
  const objs = [];
  let cur = null, hdr = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === '') { if (cur) { objs.push(cur); cur = null; } hdr = []; continue; }
    if (l.startsWith('#')) { if (!cur) hdr.push(l); continue; }
    const m = l.match(/^CKA_CLASS CK_OBJECT_CLASS (\w+)/);
    if (m) { if (cur) objs.push(cur); cur = { cls: m[1], attrs: {}, startLine: i + 1, hdr }; hdr = []; continue; }
    if (!cur) continue;
    const a = l.match(/^(CKA_\w+)\s+(\w+)\s*(.*)$/);
    if (!a) continue;
    if (a[2] === 'MULTILINE_OCTAL') {
      const buf = [];
      while (lines[++i] !== 'END') buf.push(lines[i]);
      cur.attrs[a[1]] = octal(buf);
    } else cur.attrs[a[1]] = a[3].replace(/^"(.*)"$/, '$1');
    cur.endLine = i + 1;
  }
  if (cur) objs.push(cur);
  return objs;
}
function utcTimeToIso(buf) {
  const s = buf.toString('latin1');
  const m = s.match(/^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/);
  if (!m) return s;
  const yy = Number(m[1]);
  return `${yy >= 50 ? 1900 + yy : 2000 + yy}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
}

// ---------- Apple support page ----------
function parseApple(html) {
  const body = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '');
  const dec = (s) => s.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
  const text = dec(body);
  const ver = (text.match(/Trust Store version (\d{10}), shipped in ([A-Za-z]+ \d{4}) for (.+?)\. This article/) || []);
  const table = (body.match(/<table[\s\S]*?<\/table>/) || [''])[0];
  const rows = [...table.matchAll(/<tr[\s\S]*?<\/tr>/g)].map((r) => [...r[0].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map((c) => dec(c[1])));
  const head = rows.shift();
  return { version: ver[1] || null, shipped: ver[2] || null, platforms: ver[3] || null, head, rows };
}

const records = [];
const summary = { chrome: {}, firefox: {}, apple: {} };
const sha = { chrome: {}, firefox: {}, apple: null };

for (const { tag, channel, browsers } of CHROME) {
  const text = await fetchCached('root-stores', tag, raw('chromium/chromium', tag, CRS_PATH), 'root_store.textproto');
  const { version, entries } = parseTextproto(text);
  sha.chrome[tag] = new Set();
  const s = { rootStoreVersion: version, trustAnchors: 0, additionalCerts: 0, ev: 0, eutl: 0, withConstraints: 0, sctNotAfter: [], tlsTrustAnchorIds: 0 };
  for (const e of entries) {
    const name = (e.comments.find((c) => /^"?CN=|^"?OU=|^"?O=/.test(c)) || e.comments[0] || '').replace(/^"|"$/g, '');
    const constraints = e.constraints.map((c) => ({
      ...(c.sct_not_after_sec != null ? { sctNotAfter: iso(c.sct_not_after_sec) } : {}),
      ...(c.sct_all_after_sec != null ? { sctAllAfter: iso(c.sct_all_after_sec) } : {}),
      ...(c.min_version ? { minChromeVersion: c.min_version } : {}),
      ...(c.max_version_exclusive ? { maxChromeVersionExclusive: c.max_version_exclusive } : {}),
      ...(c.permittedDnsNames ? { permittedDnsNames: c.permittedDnsNames } : {}),
    }));
    if (e.kind === 'trust-anchor') { s.trustAnchors++; sha.chrome[tag].add(e.sha256_hex); } else s.additionalCerts++;
    if (e.evPolicyOids.length) s.ev++;
    if (e.eutl) s.eutl++;
    if (constraints.length) s.withConstraints++;
    if (e.tls_trust_anchor) s.tlsTrustAnchorIds++;
    for (const c of constraints) if (c.sctNotAfter) s.sctNotAfter.push({ name, sctNotAfter: c.sctNotAfter, minChromeVersion: c.minChromeVersion || null });
    records.push({
      store: 'chrome-root-store', storeVersion: String(version), revision: tag, channel, browsers,
      kind: e.kind, name, sha256: e.sha256_hex, crsRootId: e.crs_root_id ?? null,
      evPolicyOids: e.evPolicyOids, eutl: !!e.eutl,
      tlsTrustAnchor: e.tls_trust_anchor ?? null, trustAnchorId: e.trust_anchor_id ?? null,
      enforceAnchorExpiry: e.enforce_anchor_expiry ?? null, enforceAnchorConstraints: e.enforce_anchor_constraints ?? null,
      constraints, serverAuthTrust: e.kind === 'trust-anchor' ? 'trusted' : 'intermediate (not a trust anchor)',
      distrustAfter: null,
      sources: [{ kind: 'source', repo: 'chromium/src', path: CRS_PATH, revision: tag, lines: `${e.startLine}-${e.endLine}`, checked: CHECKED }],
      review: 'draft',
    });
  }
  s.sctNotAfter.sort((a, b) => a.sctNotAfter.localeCompare(b.sctNotAfter) || a.name.localeCompare(b.name));
  summary.chrome[tag] = s;
}

for (const { tag, channel, browsers } of FIREFOX) {
  const text = await fetchCached('root-stores', tag, raw('mozilla-firefox/firefox', tag, CERTDATA), 'certdata.txt');
  const objs = parseCertdata(text);
  const certs = new Map();
  for (const o of objs.filter((x) => x.cls === 'CKO_CERTIFICATE')) {
    const der = o.attrs.CKA_VALUE;
    const sha1 = createHash('sha1').update(der).digest('hex');
    certs.set(sha1, { o, sha256: createHash('sha256').update(der).digest('hex') });
  }
  sha.firefox[tag] = new Set();
  const s = { certificates: certs.size, serverAuthTrusted: 0, serverAuthMustVerify: 0, emailTrusted: 0, serverDistrustAfter: [], mozillaCaPolicy: 0 };
  for (const t of objs.filter((x) => x.cls === 'CKO_NSS_TRUST')) {
    const sha1 = t.attrs.CKA_CERT_SHA1_HASH.toString('hex');
    const c = certs.get(sha1);
    if (!c) continue;
    const server = (t.attrs.CKA_TRUST_SERVER_AUTH || '').replace('CKT_NSS_', '');
    const email = (t.attrs.CKA_TRUST_EMAIL_PROTECTION || '').replace('CKT_NSS_', '');
    const da = c.o.attrs.CKA_NSS_SERVER_DISTRUST_AFTER;
    const distrustAfter = Buffer.isBuffer(da) ? utcTimeToIso(da) : null;
    const eda = c.o.attrs.CKA_NSS_EMAIL_DISTRUST_AFTER;
    if (server === 'TRUSTED_DELEGATOR') { s.serverAuthTrusted++; sha.firefox[tag].add(c.sha256); } else s.serverAuthMustVerify++;
    if (email === 'TRUSTED_DELEGATOR') s.emailTrusted++;
    if (c.o.attrs.CKA_NSS_MOZILLA_CA_POLICY === 'CK_TRUE') s.mozillaCaPolicy++;
    const label = c.o.attrs.CKA_LABEL;
    if (distrustAfter) s.serverDistrustAfter.push({ name: label, distrustAfter });
    records.push({
      store: 'mozilla-nss-builtins', storeVersion: null, revision: tag, channel, browsers,
      kind: 'trust-anchor', name: label, sha256: c.sha256, crsRootId: null, evPolicyOids: [], eutl: null,
      tlsTrustAnchor: null, trustAnchorId: null, enforceAnchorExpiry: null, enforceAnchorConstraints: null,
      constraints: [],
      serverAuthTrust: server === 'TRUSTED_DELEGATOR' ? 'trusted' : server === 'MUST_VERIFY_TRUST' ? 'not trusted for TLS (MUST_VERIFY_TRUST)' : server,
      emailTrust: email,
      distrustAfter,
      emailDistrustAfter: Buffer.isBuffer(eda) ? utcTimeToIso(eda) : null,
      sources: [
        { kind: 'source', repo: 'mozilla-firefox/firefox', path: CERTDATA, revision: tag, lines: `${c.o.startLine}-${c.o.endLine}`, checked: CHECKED },
        { kind: 'source', repo: 'mozilla-firefox/firefox', path: CERTDATA, revision: tag, lines: `${t.startLine}-${t.endLine}`, checked: CHECKED },
      ],
      review: 'draft',
    });
  }
  s.serverDistrustAfter.sort((a, b) => a.distrustAfter.localeCompare(b.distrustAfter) || a.name.localeCompare(b.name));
  s.nssVersionNote = 'EV policy OIDs for Firefox live in security/manager/ssl/ExtendedValidation.cpp, not certdata.txt (not parsed in this pass)';
  summary.firefox[tag] = s;
}

{
  const html = await fetchCached('root-stores', 'apple-support-2026-12-20', APPLE.url, '149945.html');
  const a = parseApple(html);
  const idx = (n) => a.head.indexOf(n);
  sha.apple = new Set();
  let ev = 0;
  for (const r of a.rows) {
    const fp = r[idx('Fingerprint (SHA-256)')].replace(/\s+/g, '').toLowerCase();
    sha.apple.add(fp);
    const evp = r[idx('EV policy')];
    if (evp && evp !== 'n/a') ev++;
    records.push({
      store: 'apple-trust-store', storeVersion: a.version, revision: a.version, channel: 'current', browsers: ['safari (macOS/iOS 27.3 per Apple)'],
      kind: 'trust-anchor', name: r[idx('Certificate name')], sha256: fp, crsRootId: null,
      evPolicyOids: evp && evp !== 'n/a' ? evp.split(/[\s,]+/).filter(Boolean) : [], eutl: null,
      tlsTrustAnchor: null, trustAnchorId: null, enforceAnchorExpiry: null, enforceAnchorConstraints: null, constraints: [],
      serverAuthTrust: 'trusted (listed as Included Root CA Certificate)', distrustAfter: null,
      keyType: r[idx('Type')], keySize: r[idx('Key size')], sigAlg: r[idx('Sig alg')], expires: r[idx('Expires')],
      sources: [{ kind: 'vendor-doc', url: APPLE.url, retrieved: CHECKED }],
      review: 'draft',
    });
  }
  summary.apple = { trustStoreVersion: a.version, shipped: a.shipped, platforms: a.platforms, roots: a.rows.length, ev,
    note: 'Apple lists included roots only; per-root constraints and distrust are not published in this table (Apple documents them separately in support articles and the Apple Root Certificate Program policy).' };
}

// overlap between stores (TLS-trusted roots of the stable versions)
const inter = (a, b) => [...a].filter((x) => b.has(x)).length;
const cs = sha.chrome['159.0.8154.112'], fs = sha.firefox.FIREFOX_162_0_1_RELEASE, as = sha.apple;
summary.overlap = {
  'chrome-159 & firefox-162': inter(cs, fs), 'chrome-159 & apple': inter(cs, as), 'firefox-162 & apple': inter(fs, as),
  'all three': [...cs].filter((x) => fs.has(x) && as.has(x)).length,
  'chrome-159 only': [...cs].filter((x) => !fs.has(x) && !as.has(x)).length,
  'firefox-162 only': [...fs].filter((x) => !cs.has(x) && !as.has(x)).length,
  'apple only': [...as].filter((x) => !cs.has(x) && !fs.has(x)).length,
};
const diff = (a, b) => ({ added: [...b].filter((x) => !a.has(x)).length, removed: [...a].filter((x) => !b.has(x)).length });
summary.versionDiffs = {
  'chrome 159 -> 161': diff(sha.chrome['159.0.8154.112'], sha.chrome['161.0.8219.4']),
  'firefox 153esr -> 162': diff(sha.firefox.FIREFOX_153_9_0esr_RELEASE, sha.firefox.FIREFOX_162_0_1_RELEASE),
  'firefox 162 -> 163b': diff(sha.firefox.FIREFOX_162_0_1_RELEASE, sha.firefox.FIREFOX_163_0b6_RELEASE),
};

records.sort((a, b) => a.store.localeCompare(b.store) || String(a.revision).localeCompare(String(b.revision)) || a.kind.localeCompare(b.kind) || a.sha256.localeCompare(b.sha256));
const rev = [...CHROME.map((c) => c.tag), ...FIREFOX.map((f) => f.tag), `apple-${summary.apple.trustStoreVersion}`].join(',');
console.log('wrote', await writeRecords('network/root-stores.json', { collector: 'root-stores', revision: rev, generated: CHECKED }, records), records.length);
console.log('wrote', await writeRecords('network/root-stores-summary.json', {
  collector: 'root-stores', revision: rev, generated: CHECKED, summary,
  sources: [
    ...CHROME.map((c) => ({ kind: 'source', repo: 'chromium/src', path: CRS_PATH, revision: c.tag, checked: CHECKED })),
    ...FIREFOX.map((f) => ({ kind: 'source', repo: 'mozilla-firefox/firefox', path: CERTDATA, revision: f.tag, checked: CHECKED })),
    { kind: 'vendor-doc', url: APPLE.url, retrieved: CHECKED }, { kind: 'vendor-doc', url: APPLE.index, retrieved: CHECKED },
  ],
  review: 'draft',
}, []));
console.log(JSON.stringify({ ...summary, chrome: Object.fromEntries(Object.entries(summary.chrome).map(([k, v]) => [k, { ...v, sctNotAfter: v.sctNotAfter.length }])) }, null, 1));
