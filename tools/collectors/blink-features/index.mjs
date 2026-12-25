// blink-features collector: Blink runtime-enabled features (runtime_enabled_features.json5) at pinned tags.
// Records each feature's status (global or per platform), whether a release build enables it by default on
// each desktop platform, origin-trial names, the base::Feature it is tied to, and dependencies. When run with
// two tags (stable, beta) it also records the features whose effective status differs between them.
//
// Usage: node tools/collectors/blink-features/index.mjs [stableTag [betaTag]]
// Output: research/browsers/blink-features.json
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import JSON5 from 'json5';
import { fetchCached, raw, writeRecords, ROOT } from '../lib/fetch-cached.mjs';

const CHECKED = '2026-12-20';
const FILE = 'third_party/blink/renderer/platform/runtime_enabled_features.json5';
const PLATFORMS = ['Win', 'Mac', 'Linux', 'ChromeOS', 'Android', 'iOS', 'Fuchsia'];
const pins = JSON.parse(await readFile(path.join(ROOT, 'research', 'pins.json'), 'utf8'));
const [stableTag = pins.browsers.chrome.sourceTag, betaTag = pins.browsers.chrome.beta] = process.argv.slice(2);

function lineIndex(text) {
  const map = new Map();
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*name:\s*"([^"]+)"/.exec(lines[i]);
    if (m && !map.has(m[1])) map.set(m[1], i + 1);
  }
  return map;
}

function effectiveStatus(status, platform) {
  if (status === undefined) return '';
  if (typeof status === 'string') return status;
  return status[platform] ?? status.default ?? '';
}

async function load(tag) {
  const text = await fetchCached('blink-features', tag, raw('chromium/chromium', tag, FILE), FILE);
  const data = JSON5.parse(text).data;
  const lines = lineIndex(text);
  const byName = new Map();
  for (const f of data) {
    const perPlatform = Object.fromEntries(PLATFORMS.map((p) => [p, effectiveStatus(f.status, p)]));
    const hasBase = f.base_feature !== 'none';
    const copyIf = f.copied_from_base_feature_if ?? 'enabled_or_overridden';
    // Header comment of the same file (lines ~120-180): the generated base::Feature defaults to ENABLED when
    // status is "stable", DISABLED otherwise, unless base_feature_status overrides it. With
    // copied_from_base_feature_if = "enabled_or_overridden" (the default) an enabled base::Feature enables the
    // Blink feature; with "overridden" only an explicit override (field trial or command line) does.
    const baseDefault = (p) => (!hasBase ? null : f.base_feature_status ? f.base_feature_status === 'enabled' : perPlatform[p] === 'stable');
    byName.set(f.name, {
      name: f.name,
      status: f.status ?? '',
      statusByPlatform: perPlatform,
      // "stable": on in all Blink configurations; "experimental": behind
      // --enable-experimental-web-platform-features; "test": content_shell/web tests only; "": off unless turned on
      // by its base::Feature, an origin trial or a flag. Field-trial (Finch) overrides are not modelled here.
      enabledByDefault: Object.fromEntries(PLATFORMS.map((p) => [p, perPlatform[p] === 'stable' || (copyIf === 'enabled_or_overridden' && baseDefault(p) === true)])),
      baseFeatureEnabledByDefault: hasBase ? Object.fromEntries(PLATFORMS.map((p) => [p, baseDefault(p)])) : null,
      copiedFromBaseFeatureIf: hasBase ? copyIf : null,
      originTrial: f.origin_trial_feature_name ? {
        name: f.origin_trial_feature_name,
        os: f.origin_trial_os ?? [],
        type: f.origin_trial_type ?? '',
        allowsThirdParty: f.origin_trial_allows_third_party ?? false,
        allowsInsecure: f.origin_trial_allows_insecure ?? false,
      } : null,
      baseFeature: hasBase ? (f.base_feature || f.name) : null,
      baseFeatureStatus: f.base_feature_status ?? '',
      dependsOn: f.depends_on ?? [],
      impliedBy: f.implied_by ?? [],
      public: f.public ?? false,
      line: lines.get(f.name) ?? null,
    });
  }
  return byName;
}

const stable = await load(stableTag);
const beta = betaTag ? await load(betaTag) : null;

const records = [];
for (const f of [...stable.values()].sort((a, b) => a.name.localeCompare(b.name))) {
  records.push({
    ...f,
    sources: [{ kind: 'source', repo: 'chromium/src', path: FILE, revision: stableTag, ...(f.line ? { lines: String(f.line) } : {}), checked: CHECKED }],
    review: 'draft',
  });
}

const changes = [];
if (beta) {
  const names = new Set([...stable.keys(), ...beta.keys()]);
  for (const n of [...names].sort()) {
    const a = stable.get(n), b = beta.get(n);
    const sa = a ? a.statusByPlatform.Win : null, sb = b ? b.statusByPlatform.Win : null;
    const la = a ? a.statusByPlatform.Linux : null, lb = b ? b.statusByPlatform.Linux : null;
    if (sa !== sb || la !== lb) changes.push({ name: n, stable: a ? { Win: sa, Linux: la } : 'absent', beta: b ? { Win: sb, Linux: lb } : 'absent' });
  }
}

const count = (p) => {
  const c = {};
  for (const r of records) { const s = r.statusByPlatform[p] || '(none)'; c[s] = (c[s] ?? 0) + 1; }
  return c;
};
const header = {
  collector: 'blink-features',
  revision: stableTag,
  compareRevision: betaTag ?? null,
  generated: CHECKED,
  summary: { features: records.length, statusWin: count('Win'), statusLinux: count('Linux'), originTrials: records.filter((r) => r.originTrial).length },
  betaChanges: changes,
};
const out = await writeRecords('browsers/blink-features.json', header, records);
console.error(`wrote ${out}: ${records.length} features; ${changes.length} Win/Linux status changes ${stableTag} -> ${betaTag}`);
