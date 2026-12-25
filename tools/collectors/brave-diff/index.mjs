// brave-diff collector: how Brave (brave-core at a pinned tag) differs from upstream Chromium.
//  - feature-override: Chromium/Blink base::Features whose default Brave flips, from Brave's own
//    app/feature_defaults_unittest.cc (the test that pins every override).
//  - brave-feature: Brave-added base::Features in the Shields and chromium_src feature files.
//  - shields-default: Shields content-setting registrations and their default ContentSetting.
//  - farbling / user-agent / shields-logic: facts about the farbling algorithm and UA handling, each
//    located in the source at run time by a literal needle (the collector fails if a needle is missing).
//
// Usage: node tools/collectors/brave-diff/index.mjs [vX.Y.Z]
// Output: research/browsers/brave-diff.json
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fetchCached, raw, writeRecords, ROOT } from '../lib/fetch-cached.mjs';

const CHECKED = '2026-12-20';
const REPO = 'brave/brave-core';
const pins = JSON.parse(await readFile(path.join(ROOT, 'research', 'pins.json'), 'utf8'));
const TAG = process.argv[2] ?? pins.browsers.brave.sourceTag;

const F = {
  defaultsTest: 'app/feature_defaults_unittest.cc',
  registry: 'chromium_src/components/content_settings/core/browser/content_settings_registry.cc',
  shieldsFeatures: 'components/brave_shields/core/common/features.cc',
  blinkFeatures: 'chromium_src/third_party/blink/common/features.cc',
  netFeatures: 'chromium_src/net/base/features.cc',
  contentFeatures: 'chromium_src/content/public/common/content_features.cc',
  utils: 'components/brave_shields/core/browser/brave_shields_utils.cc',
  settingsService: 'components/brave_shields/core/browser/brave_shields_settings_service.cc',
  sessionCache: 'third_party/blink/renderer/core/farbling/brave_session_cache.cc',
  prng: 'components/brave_shields/core/common/farbling_prng.h',
  audio: 'third_party/blink/renderer/platform/brave_audio_farbling_helper.cc',
  navBase: 'chromium_src/third_party/blink/renderer/core/execution_context/navigator_base.cc',
  devMem: 'chromium_src/third_party/blink/renderer/core/frame/navigator_device_memory.cc',
  lang: 'chromium_src/third_party/blink/renderer/core/frame/navigator_language.cc',
  uaUtils: 'chromium_src/components/embedder_support/user_agent_utils.cc',
  uaExceptions: 'components/brave_user_agent/browser/brave_user_agent_exceptions.cc',
  uaHeader: 'browser/net/brave_user_agent_network_delegate_helper.cc',
  contentClient: 'browser/brave_content_browser_client.cc',
};
const text = {};
for (const [k, p] of Object.entries(F)) text[k] = await fetchCached('brave-diff', TAG, raw(REPO, TAG, p), p);

const src = (k, lines) => ({ kind: 'source', repo: REPO, path: F[k], revision: TAG, ...(lines ? { lines: String(lines) } : {}), checked: CHECKED });
const lineAt = (t, idx) => t.slice(0, idx).split('\n').length;
function locate(k, needle, span = 0) {
  const idx = text[k].indexOf(needle);
  if (idx < 0) throw new Error(`needle not found in ${F[k]}: ${needle}`);
  const a = lineAt(text[k], idx);
  return span ? `${a}-${a + span}` : String(a);
}

const records = [];
const add = (r) => records.push({ ...r, review: 'draft' });

// ---- feature overrides (Brave's unit test that asserts every flipped default) ----
{
  const t = text.defaultsTest;
  for (const m of t.matchAll(/TEST\(FeatureDefaultsTest, (\w+)\)\s*\{[\s\S]*?\[\] = \{([\s\S]*?)\n\s*\};/g)) {
    const state = /Disabled/.test(m[1]) ? 'disabled' : 'enabled';
    const scope = /Blink/.test(m[1]) ? 'blink-runtime-feature' : 'base-feature';
    const bodyStart = m.index + m[0].indexOf(m[2]);
    const cond = [];
    let offset = 0;
    for (const line of m[2].split('\n')) {
      const here = bodyStart + offset; offset += line.length + 1;
      const pp = /^\s*#\s*(if|ifdef|ifndef|elif|else|endif)\b(.*)$/.exec(line);
      if (pp) {
        if (pp[1].startsWith('if')) cond.push(pp[2].trim());
        else if (pp[1] === 'else' || pp[1] === 'elif') cond[cond.length - 1] = `!(${cond.at(-1)})${pp[1] === 'elif' ? ` && ${pp[2].trim()}` : ''}`;
        else cond.pop();
        continue;
      }
      const f = /&([\w:]+::)?(k\w+)\s*,/.exec(line);
      if (!f) continue;
      add({
        id: `brave-override-${(f[1] ?? '').replace(/::/g, '.')}${f[2]}`,
        area: 'feature-override', name: `${f[1] ?? ''}${f[2]}`, value: state,
        description: `Brave ${state === 'disabled' ? 'disables' : 'enables'} this ${scope} by default (asserted by FeatureDefaultsTest.${m[1]}).`,
        ...(cond.length ? { conditions: [...cond] } : {}),
        sources: [src('defaultsTest', lineAt(t, here))],
      });
    }
  }
}

// ---- Brave-added features ----
for (const k of ['shieldsFeatures', 'blinkFeatures', 'netFeatures', 'contentFeatures']) {
  const t = text[k];
  for (const m of t.matchAll(/BASE_FEATURE\((k\w+),([\s\S]*?)\);/g)) {
    const alts = [...m[2].matchAll(/FEATURE_(ENABLED|DISABLED)_BY_DEFAULT/g)].map((x) => x[1].toLowerCase());
    const conditional = /#if/.test(m[2]);
    add({
      id: `brave-feature-${m[1]}`,
      area: 'brave-feature', name: m[1],
      value: conditional ? `conditional: ${m[2].replace(/\s+/g, ' ').trim()}` : alts[0],
      description: k === 'contentFeatures' || k === 'blinkFeatures' || k === 'netFeatures' ? `Declared in Brave's chromium_src override of ${F[k].replace('chromium_src/', '')}.` : 'Brave Shields feature.',
      sources: [src(k, `${lineAt(t, m.index)}-${lineAt(t, m.index + m[0].length)}`)],
    });
  }
}

// ---- Shields content-setting defaults ----
{
  const t = text.registry;
  for (const m of t.matchAll(/Register\(\s*ContentSettingsType::(BRAVE_\w+|AUTOPLAY),\s*([^,]+),\s*(CONTENT_SETTING_\w+)/g)) {
    add({
      id: `brave-shields-default-${m[1]}`,
      area: 'shields-default', name: m[1], value: m[3],
      description: `Default ContentSetting registered for ${m[1]} (preference key ${m[2].trim()}).`,
      sources: [src('registry', lineAt(t, m.index))],
    });
  }
}

// ---- curated facts, each located by needle ----
const facts = [
  ['farbling', 'farbling-level-mapping', 'Shields fingerprinting control -> farbling level: ALLOW -> OFF, BLOCK (strict) -> MAXIMUM, DEFAULT -> BALANCED. Shields down or the BraveFarbling feature disabled -> OFF.', 'standard (BRAVE_FINGERPRINTING_V2 registered CONTENT_SETTING_ASK -> ControlType::DEFAULT -> BALANCED)', [['utils', 'mojom::FarblingLevel GetFarblingLevel(HostContentSettingsMap* map,', 22], ['utils', 'ControlType GetFingerprintingControlType(HostContentSettingsMap* map,', 17]]],
  ['farbling', 'strict-mode-hidden', 'A BLOCK (strict) fingerprinting setting is treated as DEFAULT unless the kBraveShowStrictFingerprintingMode feature is enabled.', 'strict only when kBraveShowStrictFingerprintingMode is on', [['utils', '(!IsShowStrictFingerprintingModeEnabled() &&', 3]]],
  ['farbling', 'farbling-token-per-site', 'The farbling token is a random 128-bit base::Token created per site (host pattern via content_settings::CreateHostPattern) on first use and persisted in Shields metadata ("farbling_token"); only http(s) URLs get one.', 'random per host, persisted', [['settingsService', 'base::Token BraveShieldsSettingsService::GetFarblingToken(', 30], ['settingsService', 'base::Token CreateFarblingToken(const GURL& url) {', 10], ['utils', 'ContentSettingsPattern GetPatternFromURL(const GURL& url) {', 2]]],
  ['farbling', 'farbling-token-session-reset', 'With kBraveFarblingTokenReset (enabled by default) the per-site token is XORed with a random profile-level token created once per browser session, so farbled values change across browser restarts. Container storage partitions add a further XOR with a hash of the container id.', 'changes per browser session', [['settingsService', 'kBraveFarblingTokenReset)) {', 8], ['settingsService', 'Apply additional entropy for containers if needed.', 6]]],
  ['farbling', 'farbling-token-storage-key-nonce', 'In the renderer, when the frame StorageKey has a nonce (first-party ephemeral storage, anonymous iframes), both halves of the token are XORed with base::FastHash(nonce).', 'XOR with FastHash(nonce)', [['sessionCache', 'storage_key && storage_key->GetNonce() &&', 11]]],
  ['farbling', 'prng', 'FarblingPRNG is absl::random_internal::randen_engine<uint64_t>, seeded with token.high ^ token.low ^ FarbleKey.', 'randen_engine<uint64_t>(high ^ low ^ key)', [['prng', 'using FarblingPRNG = absl::random_internal::randen_engine<uint64_t>;'], ['sessionCache', 'brave_shields::FarblingPRNG BraveSessionCache::MakePseudoRandomGenerator(', 6]]],
  ['farbling', 'canvas', 'Canvas readback (when the CANVAS webcompat level is not OFF): HMAC-SHA256(key = farbling token bytes, message = pixel data) gives 32 bytes; v = first 8 bytes; for each of the 32 bytes, 16 iterations flip the low bit of channel (v % 3) of pixel (v % pixelCount) with successive key bits, advancing v with a 64-bit LFSR (v >> 1 | ((v << 62) ^ (v << 61)) & top-two-bits mask). 512 single-bit flips, deterministic per token and canvas content.', '512 LSB flips per readback', [['sessionCache', 'void BraveSessionCache::PerturbPixelsInternal(base::span<uint8_t> data) {', 34], ['sessionCache', 'inline uint64_t lfsr_next(uint64_t v) {', 2]]],
  ['farbling', 'audio', 'Web Audio (AUDIO webcompat level not OFF): BALANCED multiplies every sample by fudge = 0.999 + (token.high / 2^64) / 1000; MAXIMUM replaces samples with LFSR noise (v / 2^64) / 10 seeded by token.low. Applies to channel data and AnalyserNode time-domain data.', 'BALANCED: x * fudge, fudge in [0.999, 1.0); MAXIMUM: noise', [['sessionCache', 'const double fudge_factor = 0.999 + ((fudge / maxUInt64AsDouble) / 1000);', 4], ['audio', 'void BraveAudioFarblingHelper::FarbleAudioChannel(base::span<float> dst) const {', 12]]],
  ['farbling', 'hardware-concurrency', 'navigator.hardwareConcurrency: true value kept if below 4. BALANCED: 4 + prng() % (true + 1 - 4). MAXIMUM: same with the true value replaced by 8.', 'BALANCED: [4, true]; MAXIMUM: [4, 8]', [['navBase', 'void ApplyBraveHardwareConcurrencyOverride(blink::ExecutionContext* context,', 34]]],
  ['farbling', 'device-memory', 'navigator.deviceMemory over {2, 4, 8, 16, 32}: BALANCED picks uniformly from index 1 (4 GB) to the true value\'s index (returns 4 if the true value is 2 or 4); MAXIMUM picks any of the five.', 'BALANCED: [4, true]; MAXIMUM: any of 2..32', [['devMem', 'float FarbleDeviceMemory(blink::ExecutionContext* context) {', 47]]],
  ['farbling', 'languages', 'navigator.languages: BALANCED keeps only the first language; MAXIMUM replaces the list with ["en-US", "en"].', 'BALANCED: first only; MAXIMUM: en-US, en', [['lang', 'if (farbling_level == BraveFarblingLevel::MAXIMUM) {', 15]]],
  ['farbling', 'user-agent-strict', 'navigator.userAgent under MAXIMUM (USER_AGENT webcompat): the real UA with 0-4 trailing spaces (prng() % 5). The HTTP header is not changed by this.', 'MAXIMUM only: + 0..4 spaces', [['navBase', 'String NavigatorBase::userAgent() const {', 11], ['sessionCache', 'blink::String BraveSessionCache::FarbledUserAgent(', 10]]],
  ['farbling', 'fonts', 'Font enumeration (FONT webcompat not OFF and Reduce Language enabled): fonts allowed for the default language pass; other farbling-eligible fonts pass with probability 1/20 per family per token (prng discards hash % 16 values first); the rest are hidden.', '~5% of non-default fonts visible', [['sessionCache', 'bool BraveSessionCache::AllowFontFamily(', 29]]],
  ['farbling', 'pointer-screen-coordinates', 'With kBraveBlockScreenFingerprinting (enabled on desktop) and SCREEN webcompat not OFF, pointer screenX/screenY are client coordinates times zoom plus a per-key offset in [0, 8].', 'client * zoom + [0, 8]', [['sessionCache', 'int FarbledPointerScreenCoordinate(const DOMWindow* view,', 19]]],
  ['farbling', 'excluded-schemes', 'No farbling for file:, chrome-extension:, chrome-untrusted: or display-isolated schemes (no content-settings client is returned).', 'excluded', [['sessionCache', 'static constexpr const char* kExcludedProtocols[] = {', 4]]],
  ['user-agent', 'brand', 'UA-CH brand is hard-coded "Brave" (not the channel product name); full-version list carries <major>.0.0.0 for every non-GREASE brand.', 'Brave; full versions <major>.0.0.0', [['uaUtils', 'constexpr char kBraveBrandNameForCHUA[] = "Brave";'], ['uaUtils', '#define BRAVE_BRAND_VERSION_OVERRIDE_FOR_FULL_BRAND_VERSION_TYPE', 1]]],
  ['user-agent', 'hide-brand-exceptions', 'For sites on the component-updated brave-checks.txt list (kUseBraveUserAgent), the "Brave" brand is replaced by "Google Chrome" in navigator.userAgentData and in the Sec-CH-UA and Sec-CH-UA-Full-Version-List headers.', 'Brave -> Google Chrome on listed sites', [['uaExceptions', 'constexpr char kBraveUserAgentExceptionsFile[] = "brave-checks.txt";'], ['uaExceptions', 'bool ShouldHideBraveBrand(const GURL& url) {'], ['uaHeader', 'constexpr char kHeaderSecCHUA[] = "Sec-CH-UA";', 3], ['sessionCache', 'blink::UserAgentMetadata MaybeHideBraveBrand(', 14]]],
  ['user-agent', 'model-empty', 'BuildModelInfo() returns "" (no device model in UA-CH or the Android UA).', '""', [['uaUtils', 'std::string BuildModelInfo() {', 2]]],
  ['shields-logic', 'https-upgrade-control', 'BRAVE_HTTPS_UPGRADE ContentSetting -> control: ALLOW = disabled (allow http), BLOCK = HTTPS-only (require https), ASK = ControlType::BLOCK_THIRD_PARTY, DEFAULT = upgrade when available. The registered default is CONTENT_SETTING_ASK.', 'registered default ASK', [['utils', 'ControlType GetHttpsUpgradeControlType(HostContentSettingsMap* map,', 22]]],
];
for (const [area, name, description, value, locs] of facts) {
  add({ id: `brave-${area}-${name}`, area, name, value, description, sources: locs.map(([k, needle, span]) => src(k, locate(k, needle, span ?? 0))) });
}

records.sort((a, b) => a.id.localeCompare(b.id));
const dupes = records.filter((r, i) => i && records[i - 1].id === r.id).map((r) => r.id);
if (dupes.length) throw new Error(`duplicate ids: ${dupes.join(', ')}`);
const byArea = {};
for (const r of records) byArea[r.area] = (byArea[r.area] ?? 0) + 1;
const header = { collector: 'brave-diff', revision: TAG, chromiumMajor: Number(pins.browsers.chrome.sourceTag.split('.')[0]), generated: CHECKED, files: Object.values(F), summary: byArea };
const out = await writeRecords('browsers/brave-diff.json', header, records);
console.error(`wrote ${out}: ${records.length} records ${JSON.stringify(byArea)}`);
