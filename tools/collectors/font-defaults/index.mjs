// font-defaults collector (R9): default generic font families per browser engine per OS, from source.
// Chromium: chrome/app/resources/locale_settings_{win,mac,linux}.grd (IDS_*_FONT_FAMILY*) + the Windows
//           Consolas rule in chrome/browser/ui/prefs/prefs_tab_helper.cc.
// Gecko: modules/libpref/init/all.js font.name-list.* / font.name.* / font.default.* / font.size.* per #if block.
// WebKit: Source/WebCore/page/cocoa/SettingsBaseCocoa.mm (setXxxFontFamily calls).
// Usage: node tools/collectors/font-defaults/index.mjs
import { readFile } from 'node:fs/promises';
import * as yaml from 'js-yaml';
import { fetchCached, raw, writeRecords } from '../lib/fetch-cached.mjs';

const C = 'font-defaults';
const DATE = '2026-12-20';
const PINS = JSON.parse(await readFile(new URL('../../../research/pins.json', import.meta.url), 'utf8'));
const CHROME_TAG = PINS.browsers.chrome.sourceTag;
const FX_TAG = PINS.browsers.firefox.sourceTag;
const WEBKIT_TAG = 'WebKit-7625.2.8.18.3';
const records = [];

// ---- Chromium
const IDS = /^IDS_(STANDARD|FIXED|SERIF|SANS_SERIF|CURSIVE|FANTASY|MATH|NTP)_FONT_FAMILY(?:_(ALT_WIN|[A-Z_]+))?$/;
const generic = { STANDARD: 'standard', FIXED: 'monospace', SERIF: 'serif', SANS_SERIF: 'sans-serif', CURSIVE: 'cursive', FANTASY: 'fantasy', MATH: 'math', NTP: 'ntp (new tab page UI)' };
for (const [os, file] of [['windows', 'locale_settings_win.grd'], ['macos', 'locale_settings_mac.grd'], ['linux', 'locale_settings_linux.grd']]) {
  const p = `chrome/app/resources/${file}`;
  const t = await fetchCached(C, CHROME_TAG, raw('chromium/chromium', CHROME_TAG, p), file);
  const lines = t.split('\n');
  const common = {}, scripts = {}, extra = {}, size = {};
  for (const m of t.matchAll(/<message name="(IDS_[A-Z_]+)"[^>]*>\s*([^<]*?)\s*<\/message>/g)) {
    const line = lines.findIndex((l) => l.includes(`name="${m[1]}"`)) + 1;
    const g = m[1].match(IDS);
    if (g) {
      if (!g[2]) common[generic[g[1]]] = m[2];
      else if (g[2] === 'ALT_WIN') extra[`${generic[g[1]]} (ClearType on)`] = m[2];
      else (scripts[g[2].toLowerCase()] ??= {})[generic[g[1]]] = m[2];
    } else if (/FONT_SIZE/.test(m[1])) size[m[1]] = m[2];
    void line;
  }
  records.push({
    engine: 'blink', browsers: ['chrome-159', 'edge-159 (unverified: Edge may override)', 'brave-1.101'], os, defaults: common, perScript: scripts, alternates: extra, sizes: size,
    rule: os === 'windows' ? 'If the default fixed font starts with "Courier" and SPI_GETFONTSMOOTHINGTYPE is FE_FONTSMOOTHINGCLEARTYPE, Chromium uses IDS_FIXED_FONT_FAMILY_ALT_WIN (prefs_tab_helper.cc ShouldUseAlternateDefaultFixedFont). Per-UI-locale overrides live in the .xtb files under chrome/app/resources/platform_locale_settings/ (not collected).' : 'Per-UI-locale overrides live in .xtb files under chrome/app/resources/platform_locale_settings/ (not collected).',
    sources: [
      { kind: 'source', repo: 'chromium/src', path: p, revision: CHROME_TAG, checked: DATE },
      ...(os === 'windows' ? [{ kind: 'source', repo: 'chromium/src', path: 'chrome/browser/ui/prefs/prefs_tab_helper.cc', revision: CHROME_TAG, checked: DATE }] : []),
    ],
    review: 'draft',
  });
}
await fetchCached(C, CHROME_TAG, raw('chromium/chromium', CHROME_TAG, 'chrome/browser/ui/prefs/prefs_tab_helper.cc'), 'prefs_tab_helper.cc');

// ---- Gecko
const allJs = await fetchCached(C, FX_TAG, raw('mozilla-firefox/firefox', FX_TAG, 'modules/libpref/init/all.js'), 'all.js');
const stack = [];
const byPlatform = {};
const lines = allJs.split('\n');
lines.forEach((line, i) => {
  const t = line.trim();
  let m;
  if ((m = t.match(/^#(ifdef|ifndef|if)\s+(.*)$/))) stack.push({ cond: (m[1] === 'ifndef' ? `!${m[2]}` : m[2]).replace(/\s*\/\/.*$/, ''), neg: false });
  else if ((m = t.match(/^#elif\s+(.*)$/))) { const top = stack.at(-1); if (top) { top.cond = m[1]; top.neg = false; } }
  else if (/^#else\b/.test(t)) { const top = stack.at(-1); if (top) top.neg = !top.neg; }
  else if (/^#endif\b/.test(t)) stack.pop();
  else if ((m = t.match(/^pref\("(font\.(?:name-list|name|default|size\.variable|size\.monospace|minimum-size)\.[^"]+)",\s*("([^"]*)"|-?\d+)\s*\)/))) {
    const conds = stack.map((s) => (s.neg ? `!(${s.cond})` : s.cond)).join(' && ') || 'all';
    let platform = 'all';
    if (/XP_WIN/.test(conds) && !/!\(XP_WIN\)/.test(conds)) platform = 'windows';
    else if (/XP_MACOSX/.test(conds) && !/!defined\(XP_MACOSX\)/.test(conds)) platform = 'macos';
    else if (/XP_IOS/.test(conds)) platform = 'ios';
    else if (/!defined\(ANDROID\) && !defined\(XP_MACOSX\) && defined\(XP_UNIX\)/.test(conds)) platform = 'linux';
    else if (/ANDROID/.test(conds)) platform = 'android';
    else if (conds !== 'all') platform = `other: ${conds}`;
    const val = m[3] !== undefined ? m[3] : Number(m[2]);
    (byPlatform[platform] ??= {})[m[1]] = { value: val, line: i + 1 };
  }
});
for (const [platform, prefs] of Object.entries(byPlatform).sort()) {
  const get = (k) => prefs[k]?.value ?? byPlatform.all?.[k]?.value ?? null;
  const western = platform === 'all' ? null : {
    serif: get('font.name-list.serif.x-western') || get('font.name.serif.x-western') || null,
    'sans-serif': get('font.name-list.sans-serif.x-western') || get('font.name.sans-serif.x-western') || null,
    monospace: get('font.name-list.monospace.x-western') || get('font.name.monospace.x-western') || null,
    cursive: get('font.name-list.cursive.x-western') || get('font.name.cursive.x-western') || null,
    emoji: get('font.name-list.emoji'),
    defaultGeneric: get('font.default.x-western'),
  };
  const ls = Object.values(prefs).map((p) => p.line);
  records.push({
    engine: 'gecko', browsers: ['firefox-162'], os: platform, defaults: western,
    prefs: Object.fromEntries(Object.entries(prefs).sort().map(([k, v]) => [k, v.value])),
    note: 'font.name.* for x-western is empty in all.js; Firefox resolves western generics from font.name-list.* where set, otherwise from platform font-list code (gfxPlatformFontList / fontconfig on Linux). A null western default means the platform code decides: needs-probe.',
    sources: [{ kind: 'source', repo: 'mozilla-firefox/firefox', path: 'modules/libpref/init/all.js', revision: FX_TAG, lines: `${Math.min(...ls)}-${Math.max(...ls)}`, checked: DATE }],
    review: 'draft',
  });
}

// ---- WebKit (Cocoa)
const sbc = await fetchCached(C, WEBKIT_TAG, raw('WebKit/WebKit', WEBKIT_TAG, 'Source/WebCore/page/cocoa/SettingsBaseCocoa.mm'), 'SettingsBaseCocoa.mm');
{
  const blocks = { macos: {}, ios: {} };
  let mode = null; const st = [];
  for (const line of sbc.split('\n')) {
    const t = line.trim(); let m;
    if ((m = t.match(/^#if\s+(.*)$/))) { st.push(m[1]); if (/PLATFORM\(MAC\)/.test(m[1])) mode = 'macos'; continue; }
    if (/^#else/.test(t)) { if (/PLATFORM\(MAC\)/.test(st.at(-1) ?? '')) mode = 'ios'; continue; }
    if (/^#endif/.test(t)) { const c = st.pop(); if (/PLATFORM\(MAC\)/.test(c ?? '')) mode = null; continue; }
    if ((m = t.match(/set(Standard|Fixed|Serif|SansSerif|Cursive|Fantasy|Pictograph|Math)FontFamily\("([^"]+)"_s,\s*(USCRIPT_\w+)\)/))) {
      const fam = { Standard: 'standard', Fixed: 'monospace', Serif: 'serif', SansSerif: 'sans-serif', Cursive: 'cursive', Fantasy: 'fantasy', Pictograph: 'pictograph', Math: 'math' }[m[1]];
      for (const k of mode ? [mode] : ['macos', 'ios']) (blocks[k][m[3]] ??= {})[fam] = m[2];
    }
  }
  // Common-script defaults for the WebKit (modern) API come from UnifiedWebPreferences.yaml
  const UWP = 'Source/WTF/Scripts/Preferences/UnifiedWebPreferences.yaml';
  const prefs = yaml.load(await fetchCached(C, WEBKIT_TAG, raw('WebKit/WebKit', WEBKIT_TAG, UWP), 'UnifiedWebPreferences.yaml'));
  const pick = (dv, os) => {
    if (!dv) return null;
    const keys = Object.keys(dv);
    const want = os === 'ios' ? [/^PLATFORM\(COCOA\) && PLATFORM\(IOS_FAMILY\)$/, /^PLATFORM\(IOS_FAMILY\)$/, /^PLATFORM\(COCOA\)$/] : [/^PLATFORM\(COCOA\) && !PLATFORM\(IOS_FAMILY\)$/, /^PLATFORM\(MAC\)$/, /^PLATFORM\(COCOA\)$/];
    for (const w of want) { const k = keys.find((x) => w.test(x)); if (k) return dv[k]; }
    return dv.default ?? null;
  };
  const famKeys = { StandardFontFamily: 'standard', FixedFontFamily: 'monospace', SerifFontFamily: 'serif', SansSerifFontFamily: 'sans-serif', CursiveFontFamily: 'cursive', FantasyFontFamily: 'fantasy', PictographFontFamily: 'pictograph', MathFontFamily: 'math' };
  for (const os of ['macos', 'ios']) {
    for (const [k, fam] of Object.entries(famKeys)) {
      const v = pick(prefs[k]?.defaultValue?.WebKit, os);
      if (v) (blocks[os].USCRIPT_COMMON_PREFS ??= {})[fam] = String(v).replace(/^"|"_str$|_s$/g, '').replace(/"$/, '');
    }
  }
  for (const [os, scripts] of Object.entries(blocks)) {
    records.push({ engine: 'webkit', browsers: ['safari (tag mapping unconfirmed)'], os, defaults: scripts.USCRIPT_COMMON_PREFS ?? scripts.USCRIPT_COMMON ?? null,
      note: 'Common-script defaults from UnifiedWebPreferences.yaml defaultValue.WebKit (the modern WebKit API Safari uses); per-script defaults from SettingsBaseCocoa.mm initializeDefaultFontFamilies.', perScript: Object.fromEntries(Object.entries(scripts).filter(([k]) => !k.startsWith('USCRIPT_COMMON'))), sources: [{ kind: 'source', repo: 'WebKit/WebKit', path: 'Source/WebCore/page/cocoa/SettingsBaseCocoa.mm', revision: WEBKIT_TAG, checked: DATE }, { kind: 'source', repo: 'WebKit/WebKit', path: UWP, revision: WEBKIT_TAG, checked: DATE }], review: 'draft' });
  }
}

records.sort((a, b) => (a.engine + a.os).localeCompare(b.engine + b.os));
await writeRecords('os/font-defaults.json', { collector: C, revision: { blink: CHROME_TAG, gecko: FX_TAG, webkit: WEBKIT_TAG }, generated: DATE }, records);
for (const r of records) console.log(r.engine, r.os, JSON.stringify(r.defaults));
