// chromium-policies collector (plans/01-research.md, R5).
// - policies.yaml at the pinned tag: every policy id -> name (and atomic group ids).
// - Gitiles recursive tree listing of policy_definitions/: every policy's group.
// - Full YAML for a documented subset of policies relevant to profile fields,
//   network/TLS/proxy, privacy and automation: platforms and versions
//   (supported_on, future_on), per_profile, dynamic_refresh, other feature
//   flags, deprecated, type, schema, default.
// Output: research/emulation/chromium-policies.json
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import * as yaml from 'js-yaml';
import { fetchCached, raw, writeRecords, RESEARCH } from '../lib/fetch-cached.mjs';

const COLLECTOR = 'chromium-policies';
const CHECKED = '2026-12-20';
const pins = JSON.parse(await readFile(path.join(RESEARCH, 'pins.json'), 'utf8'));
const TAG = process.argv[2] || pins.browsers.chrome.sourceTag;
const REPO = 'chromium/chromium';
const TPL = 'components/policy/resources/templates';

// Subset fetched in full. Grouped by why R5 needs it.
const SUBSET = {
  'profile-settings': [
    'BlockThirdPartyCookies', 'DefaultCookiesSetting', 'DefaultPopupsSetting', 'AutoplayAllowed', 'ApplicationLocaleValue',
    'ForcedLanguages', 'SpellcheckEnabled', 'SpellcheckLanguage', 'HighEfficiencyModeEnabled', 'MemorySaverModeSavings',
    'BatterySaverModeAvailability', 'DefaultGeolocationSetting', 'DefaultNotificationsSetting', 'VideoCaptureAllowed',
    'AudioCaptureAllowed', 'DefaultClipboardSetting', 'DefaultWindowManagementSetting', 'DefaultLocalFontsSetting',
    'DefaultSensorsSetting', 'DefaultSerialGuardSetting', 'DefaultWebUsbGuardSetting', 'DefaultWebHidGuardSetting',
    'DefaultWebBluetoothGuardSetting', 'DefaultIdleDetectionSetting', 'HardwareAccelerationModeEnabled', 'TrackingPrevention',
  ],
  'network-tls': [
    'SSLVersionMin', 'SSLVersionMax', 'PostQuantumKeyAgreementEnabled', 'EncryptedClientHelloEnabled', 'QuicAllowed',
    'DnsOverHttpsMode', 'DnsOverHttpsTemplates', 'BuiltInDnsClientEnabled', 'AutoSelectCertificateForUrls',
    'OverrideSecurityRestrictionsOnInsecureOrigin', 'HttpsOnlyMode', 'HSTSPolicyBypassList', 'CAPlatformIntegrationEnabled',
    'ChromeRootStoreEnabled', 'CACertificates', 'DisableSpdy', 'Http2Enabled',
  ],
  proxy: ['ProxySettings', 'ProxyMode', 'ProxyServerMode', 'ProxyServer', 'ProxyPacUrl', 'ProxyBypassList'],
  privacy: [
    'MetricsReportingEnabled', 'IncognitoModeAvailability', 'BrowserSignin', 'SyncDisabled', 'PrivacySandboxPromptEnabled',
    'PrivacySandboxAdTopicsEnabled', 'PrivacySandboxSiteEnabledAdsEnabled', 'PrivacySandboxAdMeasurementEnabled',
    'DefaultBrowserSettingEnabled', 'PromotionalTabsEnabled', 'ComponentUpdatesEnabled', 'ChromeVariations',
    'BackgroundModeEnabled', 'SafeBrowsingProtectionLevel',
  ],
  automation: [
    'RemoteDebuggingAllowed', 'DeveloperToolsAvailability', 'CommandLineFlagSecurityWarningsEnabled',
    'ExtensionInstallForcelist', 'ExtensionManifestV2Availability', 'BrowserGuestModeEnabled', 'UserDataDir',
  ],
};

const tree = await fetchCached(COLLECTOR, TAG, `https://chromium.googlesource.com/chromium/src/+/${TAG}/${TPL}/policy_definitions/?format=JSON&recursive=1`, 'policy_definitions.tree.json');
const entries = JSON.parse(tree.replace(/^\)\]\}'\s*/, '')).entries.map((e) => e.name);
const groupOf = new Map();
for (const e of entries) {
  const m = e.match(/^([^/]+)\/([^/.][^/]*)\.yaml$/);
  if (m && m[2] !== 'policy_atomic_groups') groupOf.set(m[2], m[1]);
}
const idsText = await fetchCached(COLLECTOR, TAG, raw(REPO, TAG, `${TPL}/policies.yaml`), 'policies.yaml');
const ids = yaml.load(idsText);
const idOf = new Map(Object.entries(ids.policies).filter(([, n]) => n).map(([id, n]) => [n, Number(id)]));
const idLine = new Map();
idsText.split(/\r?\n/).forEach((l, i) => { const m = l.match(/^\s+(\d+):\s*(\w+)\s*$/); if (m && !idLine.has(m[2])) idLine.set(m[2], i + 1); });

const parseSupported = (list = []) => list.map((s) => {
  const m = s.match(/^([\w.*]+):(\d+)-(\d*)$/);
  return m ? { platform: m[1], since: m[2], ...(m[3] ? { until: m[3] } : {}) } : { raw: s };
});

const records = [];
const missing = [];
for (const [why, names] of Object.entries(SUBSET)) {
  for (const name of names) {
    const group = groupOf.get(name);
    if (!group) { missing.push({ name, why }); continue; }
    const p = `${TPL}/policy_definitions/${group}/${name}.yaml`;
    const doc = yaml.load(await fetchCached(COLLECTOR, TAG, raw(REPO, TAG, p), `${group}_${name}.yaml`));
    const supported = parseSupported(doc.supported_on);
    const current = supported.filter((s) => !s.until);
    records.push({
      id: name, policyId: idOf.get(name) ?? null, group, relevance: why, type: doc.type,
      caption: doc.caption,
      supportedOn: supported,
      ...(doc.future_on ? { futureOn: doc.future_on } : {}),
      supportedAtPinnedTag: current.length > 0,
      deprecated: !!doc.deprecated,
      perProfile: doc.features?.per_profile ?? null,
      dynamicRefresh: doc.features?.dynamic_refresh ?? null,
      scope: doc.features?.per_profile === true ? 'profile' : doc.features?.per_profile === false ? 'browser' : 'unknown',
      features: doc.features || {},
      ...(doc.schema ? { schema: doc.schema } : {}),
      ...(doc.default !== undefined ? { default: doc.default } : {}),
      ...(doc.items ? { items: doc.items.map((i) => ({ name: i.name, value: i.value, ...(i.supported_on ? { supportedOn: parseSupported(i.supported_on) } : {}) })) } : {}),
      sources: [
        { kind: 'source', repo: 'chromium/src', path: p, revision: TAG, checked: CHECKED },
        ...(idLine.has(name) ? [{ kind: 'source', repo: 'chromium/src', path: `${TPL}/policies.yaml`, revision: TAG, lines: String(idLine.get(name)), checked: CHECKED }] : []),
      ],
      review: 'draft',
    });
  }
}
records.sort((a, b) => a.id.localeCompare(b.id));

// Index of every policy (name, id, group) without details.
const index = [...groupOf.entries()].map(([name, group]) => ({ name, group, id: idOf.get(name) ?? null })).sort((a, b) => a.name.localeCompare(b.name));

await writeRecords('emulation/chromium-policies.json', {
  collector: COLLECTOR, revision: TAG, generated: CHECKED,
  note: 'scope is derived from features.per_profile (true: applies per profile; false: browser-wide). Platform hive / managed-preference scope (machine vs user) comes from the policy loaders, see research/emulation/policy-scoping.json. missingFromChromium lists subset names with no YAML at this tag (vendor-only policies such as Edge TrackingPrevention, or names that do not exist).',
  counts: { policiesInTree: index.length, idsInPoliciesYaml: idOf.size, detailed: records.length },
  missingFromChromium: missing,
  index,
}, records);
console.log(`chromium-policies: ${index.length} policies listed, ${records.length} detailed, ${missing.length} missing at ${TAG}`);
