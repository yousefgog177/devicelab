// chromium-switches collector (plans/01-research.md, R5).
// Extracts command-line switch constants (name, constant, file, line, #if
// condition, preceding comment) from the switch files the plan names, plus two
// extra switch files devicelab's mechanisms use (media/base/media_switches.cc for
// --autoplay-policy, ui/base/ui_base_switches.cc for --lang), and base::Feature
// declarations (name, default state) from three feature files. Recent Chromium
// keeps some switch lists header-only (inline constexpr), so both .h and .cc
// are read when present.
// Output: research/emulation/chromium-switches.json
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fetchCached, raw, writeRecords, RESEARCH } from '../lib/fetch-cached.mjs';

const COLLECTOR = 'chromium-switches';
const CHECKED = '2026-12-20';
const pins = JSON.parse(await readFile(path.join(RESEARCH, 'pins.json'), 'utf8'));
const TAG = process.argv[2] || pins.browsers.chrome.sourceTag;
const REPO = 'chromium/chromium';
const SWITCH_FILES = [
  'chrome/common/chrome_switches', 'content/public/common/content_switches', 'ui/gl/gl_switches',
  'gpu/config/gpu_switches', 'services/network/public/cpp/network_switches',
  // extras (documented in research/notes/R5-notes.md)
  'media/base/media_switches', 'ui/base/ui_base_switches', 'base/base_switches',
  'ui/display/display_switches', 'components/variations/variations_switches',
  'components/embedder_support/switches',
];
// NETWORK_SWITCH(kName, "name") list included by network_session_configurator.
const MACRO_FILES = ['components/network_session_configurator/common/network_switch_list.h'];
// Switches the plans name; the output records whether each exists at TAG.
const PLAN_SWITCHES = [
  'gpu-testing-vendor-id', 'gpu-testing-device-id', 'gpu-testing-secondary-vendor-ids', 'gpu-testing-secondary-device-ids',
  'gpu-testing-driver-date', 'gpu-testing-gl-vendor', 'gpu-testing-gl-renderer', 'gpu-testing-gl-version',
  'use-angle', 'autoplay-policy', 'disable-http2', 'origin-to-force-quic-on', 'host-resolver-rules',
  'proxy-server', 'proxy-bypass-list', 'proxy-pac-url', 'unsafely-treat-insecure-origin-as-secure',
  'remote-debugging-port', 'remote-debugging-pipe', 'user-data-dir', 'lang', 'accept-lang', 'enable-automation',
  'disable-background-timer-throttling', 'disable-renderer-backgrounding', 'disable-backgrounding-occluded-windows',
  'disable-back-forward-cache', 'disable-popup-blocking', 'disable-component-update', 'disable-field-trial-config',
  'force-color-profile', 'variations-test-seed-path', 'variations-seed-path', 'force-fieldtrials', 'enable-features', 'disable-features',
  'force-device-scale-factor', 'window-size', 'force-dark-mode', 'force-high-contrast', 'ignore-gpu-blocklist', 'use-gl', 'headless',
];
// Where the GPU testing switches were last seen (bisected by hand on 2026-12-20, re-verified here).
const HISTORY = [{ tag: '64.0.3282.186', path: 'gpu/config/gpu_switches.cc' }, { tag: '65.0.3325.181', path: 'gpu/config/gpu_switches.cc' }];
const FEATURE_FILES = ['content/public/common/content_features.cc', 'gpu/config/gpu_finch_features.cc', 'services/network/public/cpp/features.cc'];

async function tryFetch(p) {
  try { return await fetchCached(COLLECTOR, TAG, raw(REPO, TAG, p), p.replaceAll('/', '_')); }
  catch (e) { if (/^404/.test(e.message)) return null; throw e; }
}

// Walk lines keeping a stack of preprocessor conditions and the last comment block.
function scan(text, onDecl) {
  const lines = text.split(/\r?\n/);
  const stack = [];
  let comment = [];
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (/^#\s*if/.test(t)) { stack.push(t.replace(/^#\s*/, '')); comment = []; continue; }
    if (/^#\s*elif/.test(t)) { stack[stack.length - 1] = t.replace(/^#\s*/, ''); continue; }
    if (/^#\s*else/.test(t)) { if (stack.length) stack[stack.length - 1] = `!(${stack[stack.length - 1]})`; continue; }
    if (/^#\s*endif/.test(t)) { stack.pop(); continue; }
    if (t.startsWith('//')) { comment.push(t.replace(/^\/\/\s?/, '')); continue; }
    if (!t) { comment = []; continue; }
    // join continuation lines until ';'
    let stmt = t, j = i;
    while (!stmt.includes(';') && !/\)\s*$/.test(stmt) && j + 1 < lines.length && j - i < 6) stmt += ' ' + lines[++j].trim();
    if (onDecl(stmt, i + 1, stack.filter((s) => !/_H_$/.test(s) && !/^ifndef/.test(s)), comment.join(' '))) i = j;
    comment = [];
  }
}

const switches = new Map();
const features = [];
const filesRead = [];
for (const base of SWITCH_FILES) {
  for (const ext of ['.h', '.cc']) {
    const p = base + ext;
    const text = await tryFetch(p);
    if (text === null) continue;
    filesRead.push(p);
    scan(text, (stmt, line, cond, comment) => {
      const m = stmt.match(/^(?:extern\s+|inline\s+|COMPONENT_EXPORT\([^)]*\)\s+|[A-Z_]+_EXPORT\s+)*(?:constexpr\s+|const\s+)+char\s+(k\w+)\s*\[\]\s*=\s*((?:"[^"]*"\s*)+);/);
      if (!m) return false;
      const name = [...m[2].matchAll(/"([^"]*)"/g)].map((x) => x[1]).join('');
      const key = `${base}:${m[1]}`;
      // prefer the definition with a value; keep the header comment if the .cc has none
      const prev = switches.get(key);
      switches.set(key, {
        switch: name, constant: m[1], file: p, line,
        ...(cond.length ? { condition: cond.join(' && ') } : {}),
        ...(comment || prev?.description ? { description: comment || prev.description } : {}),
      });
      return true;
    });
  }
}
for (const p of MACRO_FILES) {
  const text = await tryFetch(p);
  if (text === null) continue;
  filesRead.push(p);
  scan(text, (stmt, line, cond, comment) => {
    const m = stmt.match(/^NETWORK_SWITCH\(\s*(k\w+)\s*,\s*"([^"]+)"\s*\)/);
    if (!m) return false;
    switches.set(`${p}:${m[1]}`, { switch: m[2], constant: m[1], file: p, line, ...(comment ? { description: comment } : {}) });
    return true;
  });
}
for (const p of FEATURE_FILES) {
  const text = await tryFetch(p);
  if (text === null) continue;
  filesRead.push(p);
  scan(text, (stmt, line, cond, comment) => {
    const m = stmt.match(/BASE_FEATURE\(\s*(k\w+)\s*,\s*(?:"([^"]+)"\s*,\s*)?(?:base::)?(FEATURE_(?:ENABLED|DISABLED)_BY_DEFAULT|[\w:]+)\s*\)/);
    if (!m) return false;
    features.push({
      feature: m[2] || m[1].replace(/^k/, ''), constant: m[1], file: p, line,
      defaultState: /ENABLED/.test(m[3]) ? 'enabled' : /DISABLED/.test(m[3]) ? 'disabled' : `expression: ${m[3]}`,
      ...(cond.length ? { condition: cond.join(' && ') } : {}),
      ...(comment ? { description: comment } : {}),
    });
    return true;
  });
}

const byName = new Set([...switches.values()].map((r) => r.switch));
const planSwitchCheck = Object.fromEntries(PLAN_SWITCHES.map((n) => [n, byName.has(n)]));
const gpuTestingHistory = [];
for (const h of HISTORY) {
  const text = await fetchCached(COLLECTOR, h.tag, raw(REPO, h.tag, h.path), h.path.replaceAll('/', '_'));
  const found = [...text.matchAll(/"(gpu-testing-[\w-]+)"/g)].map((m) => m[1]);
  gpuTestingHistory.push({ tag: h.tag, path: h.path, gpuTestingSwitches: found });
}
const cite = (r) => [{ kind: 'source', repo: 'chromium/src', path: r.file, revision: TAG, lines: String(r.line), checked: CHECKED }];
const records = [
  ...[...switches.values()].map((r) => ({ kind: 'switch', id: `--${r.switch}`, ...r, sources: cite(r), review: 'draft' })),
  ...features.map((r) => ({ kind: 'feature', id: r.feature, ...r, sources: cite(r), review: 'draft' })),
].sort((a, b) => (a.kind + a.id + a.file).localeCompare(b.kind + b.id + b.file));

await writeRecords('emulation/chromium-switches.json', {
  collector: COLLECTOR, revision: TAG, generated: CHECKED, filesRead: filesRead.sort(), planSwitchCheck, gpuTestingHistory,
  note: 'Readers of each switch (the code paths that call HasSwitch/GetSwitchValue*) are not extracted in this pass: that needs a code search over the full tree. Feature records cover three feature files only.',
}, records);
console.log(`chromium-switches: ${switches.size} switches, ${features.length} features from ${filesRead.length} files at ${TAG}`);
