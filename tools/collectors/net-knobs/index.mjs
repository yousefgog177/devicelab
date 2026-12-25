// net-knobs: the network-knob table (TLS, protocol, DNS, proxy, trust and secure-context settings)
// computed directly from pinned source files (the R5 collectors chromium-switches / chromium-policies /
// gecko-prefs are built in parallel; this collector does not read their output).
//   Chromium 159.0.8154.112: policy YAMLs (supported_on gives first/last version), network switch files,
//     net/base/features.cc (feature flags usable with --enable-features / --disable-features).
//   Firefox FIREFOX_162_0_1_RELEASE: StaticPrefList.yaml, all.js, firefox.js, policies-schema.json.
// Each record follows the plan's sample: { knob, family, mechanism: {...}, observed? , sources, review }.
// Usage: node tools/collectors/net-knobs/index.mjs
// Output: research/network/net-knobs.json
import * as yaml from 'js-yaml';
import { fetchCached, raw, writeRecords } from '../lib/fetch-cached.mjs';

const CHECKED = '2026-12-20';
const C = '159.0.8154.112';
const F = 'FIREFOX_162_0_1_RELEASE';
const POLICY_DIR = 'components/policy/resources/templates/policy_definitions';

// Network policies at the tag (selected from the policy_definitions tree listing, see notes).
const POLICIES = {
  CertificateManagement: ['CACertificateManagementAllowed', 'CACertificates', 'CACertificatesWithConstraints', 'CADistrustedCertificates', 'CAHintCertificates', 'CAPlatformIntegrationEnabled'],
  ContentSettings: ['AutoSelectCertificateForUrls'],
  CryptographyCompliance: ['PreferSlowCiphers'],
  HTTPAuthentication: ['BasicAuthOverHttpEnabled'],
  LocalNetworkAccessSettings: ['LocalNetworkAccessAllowedForUrls', 'LocalNetworkAccessBlockedForUrls', 'LocalNetworkAccessIpAddressSpaceOverrides', 'LocalNetworkAccessRestrictionsEnabled', 'LocalNetworkAccessRestrictionsTemporaryOptOut'],
  Miscellaneous: ['AdditionalDnsQueryTypesEnabled', 'BuiltInDnsClientEnabled', 'BuiltinCertificateVerifierEnabled', 'CertificateTransparencyEnforcementDisabledForCas',
    'CertificateTransparencyEnforcementDisabledForLegacyCas', 'CertificateTransparencyEnforcementDisabledForUrls', 'ChromeRootStoreEnabled', 'ClientCertificateManagementAllowed',
    'CoalesceH2ConnectionsWithClientCertificatesForHosts', 'DNSInterceptionChecksEnabled', 'DisableSSLRecordSplitting', 'DnsOverHttpsMode', 'DnsOverHttpsTemplates', 'DnsPrefetchingEnabled',
    'EnableOnlineRevocationChecks', 'EnableSha1ForLocalAnchors', 'EncryptedClientHelloEnabled', 'HSTSPolicyBypassList', 'Http09OnNonDefaultPortsEnabled', 'HttpAllowlist', 'HttpsOnlyMode',
    'HttpsUpgradesEnabled', 'InsecureHashesInTLSHandshakesEnabled', 'IntranetRedirectBehavior', 'MaxConnectionsPerProxy', 'MixedContentAutoupgradeEnabled', 'OverrideSecurityRestrictionsOnInsecureOrigin',
    'PacHttpsUrlStrippingEnabled', 'PostQuantumKeyAgreementEnabled', 'PromptOnMultipleMatchingCertificates', 'ProxySettings', 'QuicAllowed', 'RSAKeyUsageForLocalAnchorsEnabled',
    'RequireOnlineRevocationChecksForLocalAnchors', 'SSLErrorOverrideAllowed', 'SSLErrorOverrideAllowedForOrigins', 'SSLVersionFallbackMin', 'SSLVersionMax', 'SSLVersionMin',
    'TLS13EarlyDataEnabled', 'TLS13HardeningForLocalAnchorsEnabled', 'UnsafelyTreatInsecureOriginAsSecure', 'WPADQuickCheckEnabled', 'WebRtcAllowLegacyTLSProtocols'],
  Network: ['CompressionDictionaryTransportEnabled', 'DnsOverHttpsExcludedDomains', 'DnsOverHttpsIncludedDomains', 'DnsOverHttpsSalt', 'DnsOverHttpsTemplatesWithIdentifiers', 'HappyEyeballsV3Enabled',
    'IPv6ReachabilityOverrideEnabled', 'OutOfProcessSystemDnsResolutionEnabled', 'ZstdContentEncodingEnabled'],
  PrivateNetworkRequestSettings: ['InsecurePrivateNetworkRequestsAllowed', 'InsecurePrivateNetworkRequestsAllowedForUrls', 'PrivateNetworkAccessRestrictionsEnabled'],
  Proxy: ['ProxyBypassList', 'ProxyMode', 'ProxyPacUrl', 'ProxyServer', 'ProxyServerMode', 'ProxyOverrideRules'],
  WebRtc: ['WebRtcPostQuantumKeyAgreement'],
};
const SWITCH_FILES = [
  { path: 'components/network_session_configurator/common/network_switch_list.h', all: true },
  { path: 'services/network/public/cpp/network_switches.cc', all: true },
  { path: 'chrome/common/chrome_switches.h', filter: /proxy|ssl|cert|quic|dns|http|tls|insecure|host-rules|winhttp/i },
];
const FEATURES = 'net/base/features.cc';
const FF_FILES = {
  spl: 'modules/libpref/init/StaticPrefList.yaml',
  all: 'modules/libpref/init/all.js',
  ffjs: 'browser/app/profile/firefox.js',
  pol: 'browser/components/enterprisepolicies/schemas/policies-schema.json',
};
const FF_PREFIXES = ['network.http.http2.', 'network.http.http3.', 'network.http.max-', 'network.http.altsvc.', 'network.http.speculative', 'network.http.tls-handshake-timeout',
  'network.http.connection-timeout', 'network.http.network-changed', 'network.http.spdy.', 'network.http.happy_eyeballs', 'network.ssl_tokens_cache', 'network.process.',
  'security.tls.', 'security.ssl.', 'security.ssl3.', 'network.dns.', 'network.trr.', 'security.pki.', 'security.OCSP.', 'security.cert_pinning.',
  'security.remote_settings.crlite', 'network.proxy.', 'dom.securecontext.', 'security.enterprise_roots.', 'security.default_personal_cert', 'security.osclientcerts.',
  'network.lna.', 'dom.security.https_only', 'dom.security.https_first', 'network.stricttransportsecurity.', 'security.certerrors.', 'security.mixed_content.upgrade'];
const FF_POLICY_RX = /SSL|TLS|DNS|Proxy|Certificate|Https|Http|PostQuantum|EncryptedClientHello|SecurityDevices|NetworkPrediction|LocalNetwork|CaptivePortal/;

// devicelab knob ids (plans/03-profiles-and-data.md section 1.11, plus trust/secure-context extras) -> mechanisms
const KNOBS = {
  'protocols.http2': { chromium: [['switch', 'disable-http2']], firefox: [['pref', 'network.http.http2.enabled']] },
  'protocols.http3': { chromium: [['policy', 'QuicAllowed'], ['switch', 'enable-quic'], ['switch', 'disable-quic']], firefox: [['pref', 'network.http.http3.enable']] },
  'protocols.forceQuicOn': { chromium: [['switch', 'origin-to-force-quic-on']], firefox: [['pref', 'network.http.http3.alt-svc-mapping-for-testing']] },
  'tls.minVersion': { chromium: [['policy', 'SSLVersionMin']], firefox: [['pref', 'security.tls.version.min'], ['firefox-policy', 'SSLVersionMin']] },
  'tls.maxVersion': { chromium: [['policy', 'SSLVersionMax']], firefox: [['pref', 'security.tls.version.max'], ['firefox-policy', 'SSLVersionMax']] },
  'tls.postQuantumKeyAgreement': { chromium: [['policy', 'PostQuantumKeyAgreementEnabled']], firefox: [['pref', 'security.tls.enable_kyber'], ['pref', 'network.http.http3.enable_kyber'], ['firefox-policy', 'PostQuantumKeyAgreementEnabled']] },
  'tls.encryptedClientHello': { chromium: [['policy', 'EncryptedClientHelloEnabled']], firefox: [['pref', 'network.dns.echconfig.enabled'], ['firefox-policy', 'DisableEncryptedClientHello']] },
  'tls.cipherSuites': { chromium: [], firefox: [['pref-prefix', 'security.ssl3.']] },
  'tls.earlyData': { chromium: [['policy', 'TLS13EarlyDataEnabled']], firefox: [['pref', 'security.tls.enable_0rtt_data']] },
  'dns.map': { chromium: [['switch', 'host-resolver-rules']], firefox: [['pref', 'network.dns.forceResolve'], ['pref', 'network.dns.localDomains']] },
  'dns.dnsOverHttps': { chromium: [['policy', 'DnsOverHttpsMode'], ['policy', 'DnsOverHttpsTemplates']], firefox: [['pref', 'network.trr.mode'], ['pref', 'network.trr.uri'], ['firefox-policy', 'DNSOverHTTPS']] },
  'dns.httpsRecords': { chromium: [['policy', 'AdditionalDnsQueryTypesEnabled']], firefox: [['pref', 'network.dns.native_https_query']] },
  'dns.builtInClient': { chromium: [['policy', 'BuiltInDnsClientEnabled']], firefox: [] },
  proxy: { chromium: [['switch', 'proxy-server'], ['switch', 'proxy-bypass-list'], ['switch', 'proxy-pac-url'], ['policy', 'ProxySettings'], ['policy', 'ProxyMode']], firefox: [['pref', 'network.proxy.type'], ['firefox-policy', 'Proxy']] },
  'trust.extraRoots': { chromium: [['policy', 'CACertificates'], ['policy', 'CACertificatesWithConstraints'], ['policy', 'CAPlatformIntegrationEnabled']], firefox: [['pref', 'security.enterprise_roots.enabled'], ['firefox-policy', 'Certificates']] },
  'trust.distrustedCertificates': { chromium: [['policy', 'CADistrustedCertificates']], firefox: [] },
  'trust.clientCertificates': { chromium: [['policy', 'AutoSelectCertificateForUrls']], firefox: [['pref', 'security.default_personal_cert'], ['firefox-policy', 'SecurityDevices']] },
  'trust.treatAsSecure': { chromium: [['switch', 'unsafely-treat-insecure-origin-as-secure'], ['policy', 'OverrideSecurityRestrictionsOnInsecureOrigin']], firefox: [['pref', 'dom.securecontext.allowlist']] },
  'trust.ctEnforcement': { chromium: [['policy', 'CertificateTransparencyEnforcementDisabledForUrls'], ['policy', 'CertificateTransparencyEnforcementDisabledForCas']], firefox: [['pref', 'security.pki.certificate_transparency.mode']] },
  'trust.revocation': { chromium: [['policy', 'EnableOnlineRevocationChecks'], ['policy', 'RequireOnlineRevocationChecksForLocalAnchors']], firefox: [['pref', 'security.OCSP.enabled'], ['pref', 'security.pki.crlite_mode']] },
  'trust.ignoreCertificateErrors': { chromium: [['switch', 'ignore-certificate-errors-spki-list'], ['switch', 'ignore-certificate-errors']], firefox: [] },
  'trust.hstsBypass': { chromium: [['policy', 'HSTSPolicyBypassList']], firefox: [] },
  'https.upgrades': { chromium: [['policy', 'HttpsUpgradesEnabled'], ['policy', 'HttpsOnlyMode']], firefox: [['pref', 'dom.security.https_first'], ['pref', 'dom.security.https_only_mode'], ['firefox-policy', 'HttpsOnlyMode']] },
  'localNetworkAccess': { chromium: [['policy', 'LocalNetworkAccessRestrictionsEnabled'], ['switch', 'ip-address-space-overrides']], firefox: [['firefox-policy', 'LocalNetworkAccess']] },
  'connections.maxPerProxy': { chromium: [['policy', 'MaxConnectionsPerProxy']], firefox: [['pref', 'network.http.max-persistent-connections-per-proxy']] },
  'connections.maxPerServer': { chromium: [], firefox: [['pref', 'network.http.max-persistent-connections-per-server']] },
  'tls.keyLogFile': { chromium: [['switch', 'ssl-key-log-file']], firefox: [] },
};

const srcC = (path, lines) => ({ kind: 'source', repo: 'chromium/src', path, revision: C, ...(lines ? { lines } : {}), checked: CHECKED });
const srcF = (path, lines) => ({ kind: 'source', repo: 'mozilla-firefox/firefox', path, revision: F, ...(lines ? { lines } : {}), checked: CHECKED });
const get = (rev, repo, p) => fetchCached('net-knobs', rev, raw(repo, rev, p), p.replace(/\//g, '__'));

function parseSupportedOn(list = []) {
  const out = {};
  for (const s of list) {
    const m = s.match(/^([\w.*]+):(\d+)-(\d+)?$/);
    if (m) out[m[1]] = { since: m[2], until: m[3] || null };
  }
  return out;
}

const mechanisms = []; // flat list of every mechanism found
// ---- Chromium policies ----
for (const [cat, names] of Object.entries(POLICIES)) {
  for (const name of names) {
    const p = `${POLICY_DIR}/${cat}/${name}.yaml`;
    let doc;
    try { doc = yaml.load(await get(C, 'chromium/chromium', p)); } catch (e) { console.warn('skip', p, e.message); continue; }
    const sup = parseSupportedOn(doc.supported_on);
    const desktop = sup['chrome.*'] || sup['chrome.win'] || sup.chrome_os || sup.android || Object.values(sup)[0] || {};
    const values = doc.items ? doc.items.map((i) => ({ value: i.value, ...(i.supported_on ? { supportedOn: parseSupportedOn(i.supported_on) } : {}) }))
      : doc.schema?.enum || null;
    mechanisms.push({
      family: 'chromium', kind: 'policy', name, category: cat, type: doc.type, values,
      schemaType: doc.schema?.type, since: desktop.since || null, until: desktop.until || null, supportedOn: sup,
      scope: ['machine', 'user'].filter((s) => !(doc.features?.cloud_only) && !(s === 'user' && doc.features?.platform_only)),
      dynamicRefresh: doc.features?.dynamic_refresh ?? null, perProfile: doc.features?.per_profile ?? null,
      deprecated: !!doc.deprecated, caption: doc.caption,
      sources: [srcC(p)],
    });
  }
}
// ---- Chromium switches ----
for (const f of SWITCH_FILES) {
  const t = await get(C, 'chromium/chromium', f.path);
  const lines = t.split(/\r?\n/);
  let comment = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const m = l.match(/(?:NETWORK_SWITCH\(\s*(k\w+),\s*|(?:inline constexpr |const )char (k\w+)\[\]\s*=\s*)"?([\w-]*)"?/);
    let name = m && m[3];
    if (m && !name) { const n = lines[i + 1]?.match(/"([\w-]+)"/); name = n && n[1]; }
    if (m && name) {
      if (!f.filter || f.filter.test(name)) {
        mechanisms.push({ family: 'chromium', kind: 'switch', name, constant: m[1] || m[2], description: comment.join(' ').trim(), since: null, until: null,
          scope: ['process'], sources: [srcC(f.path, String(i + 1))] });
      }
      comment = [];
    } else if (/^\s*\/\//.test(l)) comment.push(l.replace(/^\s*\/\/\s?/, ''));
    else if (l.trim() === '') comment = [];
  }
}
// ---- net/base/features.cc ----
{
  const t = await get(C, 'chromium/chromium', FEATURES);
  const re = /BASE_FEATURE\(\s*(k\w+)\s*,\s*(?:"(\w+)"\s*,\s*)?([\s\S]*?)\);/g;
  let m;
  while ((m = re.exec(t))) {
    const line = t.slice(0, m.index).split('\n').length;
    const body = m[3];
    const def = /FEATURE_ENABLED_BY_DEFAULT/.test(body) && /FEATURE_DISABLED_BY_DEFAULT/.test(body) ? 'platform-dependent'
      : /ENABLED_BY_DEFAULT/.test(body) ? 'enabled' : /DISABLED_BY_DEFAULT/.test(body) ? 'disabled' : 'unknown';
    mechanisms.push({ family: 'chromium', kind: 'feature', name: m[2] || m[1].slice(1), constant: m[1], default: def, since: null, until: null,
      scope: ['process'], usage: `--enable-features=${m[2] || m[1].slice(1)} / --disable-features=...`, sources: [srcC(FEATURES, `${line}-${line + m[0].split('\n').length - 1}`)] });
  }
}
// ---- Firefox prefs ----
{
  const spl = await get(F, 'mozilla-firefox/firefox', FF_FILES.spl);
  const want = (n) => FF_PREFIXES.some((p) => n.startsWith(p)) || n === 'dom.securecontext.allowlist';
  const lines = spl.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^- name: ([\w.-]+)/);
    if (!m || !want(m[1])) continue;
    const ent = { name: m[1] };
    let j = i + 1;
    for (; j < lines.length && /^\s{2}\w/.test(lines[j]); j++) {
      const kv = lines[j].match(/^\s{2}(\w+):\s*(.*)$/);
      if (kv) ent[kv[1]] = kv[2];
    }
    // multi-line #ifdef values: keep the raw block
    if (!ent.value) {
      const block = []; let k = j;
      while (k < lines.length && !/^- name:/.test(lines[k]) && k < j + 12) { block.push(lines[k]); k++; }
      const v = block.filter((b) => /^\s*value:/.test(b)).map((b) => b.trim().replace(/^value:\s*/, ''));
      if (v.length) ent.value = v.length === 1 ? v[0] : `platform-dependent: ${v.join(' | ')}`;
    }
    mechanisms.push({ family: 'firefox', kind: 'pref', name: ent.name, type: ent.type || null, default: ent.value ?? null,
      live: ent.mirror === 'never' ? 'read via Preferences API (live unless code caches it)' : ent.mirror === 'once' ? 'startup (mirror: once)' : 'live (mirror: always)',
      since: null, until: null, scope: ['profile (prefs.js / user.js)', 'policy: Preferences'], sources: [srcF(FF_FILES.spl, `${i + 1}-${j}`)] });
  }
  for (const key of ['all', 'ffjs']) {
    const t = await get(F, 'mozilla-firefox/firefox', FF_FILES[key]);
    t.split(/\r?\n/).forEach((l, i) => {
      const m = l.match(/^\s*pref\("([\w.-]+)",\s*(.+?)\);/);
      if (!m || !want(m[1]) || mechanisms.some((x) => x.family === 'firefox' && x.kind === 'pref' && x.name === m[1])) return;
      mechanisms.push({ family: 'firefox', kind: 'pref', name: m[1], type: null, default: m[2].replace(/^"(.*)"$/, '$1'), live: 'depends on reader (not a static pref)',
        since: null, until: null, scope: ['profile (prefs.js / user.js)', 'policy: Preferences'], sources: [srcF(FF_FILES[key], String(i + 1))] });
    });
  }
}
// ---- Firefox enterprise policies ----
{
  const t = await get(F, 'mozilla-firefox/firefox', FF_FILES.pol);
  const d = JSON.parse(t);
  const lines = t.split(/\r?\n/);
  for (const [name, schema] of Object.entries(d.properties)) {
    if (!FF_POLICY_RX.test(name) || name === 'EncryptedMediaExtensions') continue;
    const line = lines.findIndex((l) => l.includes(`"${name}": {`)) + 1;
    mechanisms.push({ family: 'firefox', kind: 'firefox-policy', name, schemaType: schema.type, values: schema.enum || (schema.properties ? Object.keys(schema.properties) : null),
      since: null, until: null, scope: ['policies.json', 'Windows GPO (HKLM/HKCU)', 'macOS profile'], sources: [srcF(FF_FILES.pol, line ? String(line) : undefined)] });
  }
}

// ---- assemble records ----
const records = [];
const used = new Set();
const find = (family, kind, name) => mechanisms.filter((m) => m.family === family && (kind === 'pref-prefix' ? m.kind === 'pref' && m.name.startsWith(name) : m.kind === kind && m.name === name));
const toRecord = (knob, m, mapped) => {
  const { sources, family, ...mech } = m;
  used.add(m);
  const rec = {
    knob, family, mapped, mechanism: mech,
    sinceStatus: mech.since ? 'from-source' : 'needs-history (first version not derivable from a single pinned tag; see notes)',
    sources, review: 'draft',
  };
  if (mapped) rec.observed = { status: 'needs-probe', probe: `netlab sweep: apply ${mech.kind} ${mech.name} and record the negotiated result for ${knob}` };
  return rec;
};
const missing = [];
for (const [knob, fams] of Object.entries(KNOBS)) {
  for (const [family, list] of Object.entries(fams)) {
    if (!list.length) {
      records.push({ knob, family, mapped: true, mechanism: { kind: 'none', name: null, note: 'no browser setting found at the pinned tag; devicelab must use the lite stack or lab-side configuration' },
        sinceStatus: 'n/a', status: 'unverified', sources: [family === 'chromium' ? srcC(`${POLICY_DIR}/`) : srcF(FF_FILES.spl)], review: 'draft' });
      continue;
    }
    for (const [kind, name] of list) {
      const found = find(family, kind, name);
      if (!found.length) {
        missing.push(`${family} ${kind} ${name} (${knob})`);
        records.push({ knob, family, mapped: true, mechanism: { kind, name, note: 'not found at the pinned tag in the files this collector reads' }, sinceStatus: 'n/a', status: 'unverified',
          sources: [family === 'chromium' ? srcC(kind === 'policy' ? POLICY_DIR : SWITCH_FILES[0].path) : srcF(kind === 'firefox-policy' ? FF_FILES.pol : FF_FILES.spl)], review: 'draft' });
      }
      for (const m of found) records.push(toRecord(knob, m, true));
    }
  }
}
for (const m of mechanisms) if (!used.has(m)) records.push(toRecord(`${m.family}.${m.kind}.${m.name}`, m, false));
records.sort((a, b) => Number(b.mapped) - Number(a.mapped) || a.knob.localeCompare(b.knob) || a.family.localeCompare(b.family) || String(a.mechanism.name).localeCompare(String(b.mechanism.name)));
const counts = {};
for (const m of mechanisms) counts[`${m.family}.${m.kind}`] = (counts[`${m.family}.${m.kind}`] || 0) + 1;
const out = await writeRecords('network/net-knobs.json', { collector: 'net-knobs', revision: `${C},${F}`, generated: CHECKED, counts, missing }, records);
console.log('wrote', out, records.length, counts, missing);
