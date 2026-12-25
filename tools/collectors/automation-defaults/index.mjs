// automation-defaults: default launch switches, features, environment variables and Firefox prefs
// that Playwright, Puppeteer and ChromeDriver apply, per release, each classified by effect.
// Usage: node tools/collectors/automation-defaults/index.mjs [--list-unclassified]
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fetchCached, raw, writeRecords, RESEARCH } from '../lib/fetch-cached.mjs';
import { block, switchLiterals, featureLiterals, cppSwitchArray, cfgPrefs, objectPrefs, envVars, cppSwitchDefs } from './parse.mjs';
import { SWITCHES, FEATURES, FIREFOX_ARGS, ENV, WEBKIT_ARGS, PREF_RULES, PREF_OVERRIDES } from './classification.mjs';

const C = 'automation-defaults';
const CHECKED = '2026-12-20';
const CHROMIUM = '159.0.8154.112';
const PLAYWRIGHT = { repo: 'microsoft/playwright', tags: ['v1.66.1', 'v1.65.2', 'v1.64.1', 'v1.60.0', 'v1.59.0'] };
const PUPPETEER = { repo: 'puppeteer/puppeteer', tags: ['puppeteer-v26.3.0', 'puppeteer-v26.2.0', 'puppeteer-v26.1.0', 'puppeteer-v25.19.0'] };
const PW = 'packages/playwright-core/src/server/';
const PP = 'packages/puppeteer-core/src/node/';
// Chromium switch headers not covered by research/emulation/chromium-switches.json (R5); read for definitions.
const EXTRA_CHROMIUM_SWITCH_FILES = [
  'components/os_crypt/common/os_crypt_switches.h',
  'components/component_updater/component_updater_switches.h',
  'components/metrics/metrics_switches.h',
  'components/search_engines/search_engines_switches.h',
  'components/sync/base/command_line_switches.h',
  'sandbox/policy/switches.h',
  'headless/public/switches.h',
  'third_party/blink/public/common/switches.h',
  'third_party/blink/common/switches.cc',
  'sandbox/policy/switches.cc',
  'components/search_engines/search_engines_switches.cc',
  'components/component_updater/component_updater_switches.cc',
  'components/metrics/metrics_switches.cc',
  'extensions/common/switches.h',
];

const get = (repo, rev, p) => fetchCached(C, rev, raw(repo, rev, p), p);
const src = (repo, revision, p, lines) => ({ kind: 'source', repo, path: p, revision, ...(lines ? { lines: String(lines) } : {}), checked: CHECKED });

async function chromiumDefinitions() {
  const defs = {};
  const r5 = JSON.parse(await readFile(path.join(RESEARCH, 'emulation', 'chromium-switches.json'), 'utf8'));
  const constants = {};
  for (const r of r5.records) {
    if (r.kind !== 'switch') continue;
    constants[r.constant] = r.switch;
    defs['--' + r.switch] ??= { file: r.file, line: r.line, description: r.description, via: 'research/emulation/chromium-switches.json' };
  }
  for (const f of EXTRA_CHROMIUM_SWITCH_FILES) {
    let text;
    try { text = await fetchCached(C, CHROMIUM, raw('chromium/chromium', CHROMIUM, f), f); } catch (e) { console.warn('skip', f, e.message); continue; }
    for (const [sw, d] of Object.entries(cppSwitchDefs(text))) {
      constants[d.constant] ??= sw;
      defs['--' + sw] ??= { file: f, line: d.line, description: d.description, via: 'collector' };
    }
  }
  const feats = {};
  const r2 = JSON.parse(await readFile(path.join(RESEARCH, 'browsers', 'chromium-features.json'), 'utf8'));
  for (const r of r2.records) feats[r.name] ??= { file: r.file, line: r.sources?.[0]?.lines, defaultByPlatform: r.defaultByPlatform };
  return { defs, constants, feats };
}

function effectFor(entry, cls, def, frameworkComment) {
  if (cls?.effect) return { effect: cls.effect, effectSource: 'classification-note' };
  if (def?.description) return { effect: def.description, effectSource: 'chromium-definition' };
  if (frameworkComment) return { effect: frameworkComment, effectSource: 'framework-comment' };
  return { effect: null, effectSource: 'none' };
}

const unclassified = new Set();

function switchRecord({ framework, version, browser, repo, file, entry, defs, table, kind = 'switch' }) {
  const cls = table[entry.name];
  if (!cls) unclassified.add(`${browser}:${entry.name}`);
  const def = defs?.[entry.name];
  const sources = [src(repo, version, file, entry.line)];
  if (def) sources.push(src('chromium/src', CHROMIUM, def.file, def.line));
  for (const s of cls?.sources || []) sources.push(s);
  const { effect, effectSource } = effectFor(entry, cls, def, entry.comment);
  return {
    framework, version, browser, kind, switch: entry.name,
    ...(entry.value != null ? { value: entry.value } : {}),
    condition: entry.condition,
    class: cls?.class ?? 'unclassified',
    ...(cls?.alsoAffects ? { alsoAffects: cls.alsoAffects } : {}),
    effect, effectSource,
    frameworkComment: entry.comment,
    chromiumDefinition: browser === 'chromium' && kind === 'switch'
      ? (def ? { file: def.file, line: def.line, description: def.description } : (cls?.notInChromium ? 'not-in-chromium' : 'not-found'))
      : undefined,
    sources, review: 'draft',
  };
}

function featureRecord({ framework, version, repo, file, entry, list, feats }) {
  const cls = FEATURES[entry.name];
  if (!cls) unclassified.add(`feature:${entry.name}`);
  const f = feats[entry.name];
  const sources = [src(repo, version, file, entry.line)];
  if (f) sources.push(src('chromium/src', CHROMIUM, f.file, f.line));
  return {
    framework, version, browser: 'chromium', kind: 'feature', switch: list, feature: entry.name,
    condition: entry.condition,
    class: cls?.class ?? 'unclassified',
    effect: cls?.effect ?? entry.comment ?? null,
    effectSource: cls?.effect ? 'classification-note' : entry.comment ? 'framework-comment' : 'none',
    frameworkComment: entry.comment,
    chromiumDefault: f ? f.defaultByPlatform : (cls?.notInChromium ? 'not-in-chromium' : 'not-found'),
    sources, review: 'draft',
  };
}

function prefClass(name) {
  if (PREF_OVERRIDES[name]) return PREF_OVERRIDES[name];
  for (const [re, cls] of PREF_RULES) if (re.test(name)) return { class: cls, by: `rule ${re}` };
  unclassified.add(`pref:${name}`);
  return { class: 'unclassified' };
}

function prefRecord({ framework, version, repo, file, entry, setBy }) {
  const c = prefClass(entry.name);
  return {
    framework, version, browser: 'firefox', kind: 'pref', pref: entry.name, value: entry.value, setBy,
    class: c.class, classifiedBy: c.by ?? 'override',
    effect: c.effect ?? entry.comment ?? null,
    effectSource: c.effect ? 'classification-note' : entry.comment ? 'framework-comment' : 'none',
    sources: [src(repo, version, file, entry.line)], review: 'draft',
  };
}

async function playwright(defs, feats) {
  const out = [];
  for (const v of PLAYWRIGHT.tags) {
    const R = PLAYWRIGHT.repo;
    const swFile = PW + 'chromium/chromiumSwitches.ts';
    const sw = await get(R, v, swFile);
    const crFile = PW + 'chromium/chromium.ts';
    const cr = await get(R, v, crFile);
    const base = { framework: 'playwright', version: v.replace(/^v/, ''), repo: R };
    const mk = (file, entry, browser, table, kind) => ({ ...switchRecord({ ...base, version: v, browser, file, entry, defs: browser === 'chromium' ? defs : null, table, kind }), version: base.version });
    for (const e of switchLiterals(block(sw, /export const chromiumSwitches = .*=> \[/))) out.push(mk(swFile, { ...e, condition: e.condition }, 'chromium', SWITCHES));
    for (const e of switchLiterals(block(cr, /private _innerDefaultArgs\(.*\): string\[\] \{/))) out.push(mk(crFile, e, 'chromium', SWITCHES));
    for (const e of switchLiterals(block(cr, /override async defaultArgs\(.*\) \{/))) out.push(mk(crFile, e, 'chromium', SWITCHES));
    for (const [list, re] of [['--disable-features', /const disabledFeatures = [^[]*\[/], ['--enable-features', /const enabledFeatures = [^[]*\[/]]) {
      for (const e of featureLiterals(block(sw, re))) out.push({ ...featureRecord({ ...base, version: v, file: swFile, entry: e, list, feats }), version: base.version });
    }
    // Older releases inline --enable-features=CDPScreenshotNewSurface as a switch literal; record its feature too.
    for (const r of out.filter((r) => r.version === base.version && r.switch === '--enable-features' && r.kind === 'switch' && r.value && !r.value.startsWith('<'))) {
      for (const name of r.value.split(',')) out.push({ ...featureRecord({ ...base, version: v, file: swFile, entry: { name, line: Number(r.sources[0].lines), comment: r.frameworkComment, condition: r.condition }, list: '--enable-features', feats }), version: base.version });
    }
    const ffFile = PW + 'firefox/firefox.ts';
    const ff = await get(R, v, ffFile);
    for (const e of switchLiterals(block(ff, /override async defaultArgs\(.*\) \{/))) out.push(mk(ffFile, e, 'firefox', FIREFOX_ARGS, 'arg'));
    for (const e of envVars(block(ff, /override amendEnvironment\(.*\{/))) out.push(mk(ffFile, e, 'firefox', ENV, 'env'));
    const cfgFile = 'browser_patches/firefox/preferences/playwright.cfg';
    const cfg = await get(R, v, cfgFile);
    for (const e of cfgPrefs(cfg)) out.push(prefRecord({ ...base, file: cfgFile, entry: e, setBy: `${e.fn}() in playwright.cfg (bundled in Playwright's Firefox build)`, version: base.version, repo: R }));
    out.filter((r) => r.kind === 'pref' && r.version === base.version).forEach((r) => { r.sources[0].revision = v; });
    const wkFile = PW + 'webkit/webkit.ts';
    const wk = await get(R, v, wkFile);
    for (const e of switchLiterals(block(wk, /override async defaultArgs\(.*\)[^{\n]*\{/), { exclude: ['-d', '-u', '--cd'] })) out.push(mk(wkFile, e, 'webkit', WEBKIT_ARGS, 'arg'));
  }
  return out;
}

async function puppeteer(defs, feats) {
  const out = [];
  for (const v of PUPPETEER.tags) {
    const R = PUPPETEER.repo;
    const version = v.replace(/^puppeteer-v/, '');
    const base = { framework: 'puppeteer', repo: R };
    const mk = (file, entry, browser, table, kind) => ({ ...switchRecord({ ...base, version: v, browser, file, entry, defs: browser === 'chromium' ? defs : null, table, kind }), version });
    const chFile = PP + 'ChromeLauncher.ts';
    const ch = await get(R, v, chFile);
    for (const e of switchLiterals(block(ch, /override defaultArgs\(.*\): string\[\] \{/))) out.push(mk(chFile, e, 'chromium', SWITCHES));
    for (const e of switchLiterals(block(ch, /computeLaunchArguments\([\s\S]*?\): Promise<[^>]*> \{/))) out.push(mk(chFile, e, 'chromium', SWITCHES));
    for (const [list, re] of [['--disable-features', /const disabledFeatures = \[/], ['--enable-features', /const enabledFeatures = \[/]]) {
      for (const e of featureLiterals(block(ch, re))) out.push({ ...featureRecord({ ...base, version: v, file: chFile, entry: e, list, feats }), version });
    }
    const flFile = PP + 'FirefoxLauncher.ts';
    const fl = await get(R, v, flFile);
    for (const e of switchLiterals(block(fl, /override defaultArgs\(.*\): string\[\] \{/))) out.push(mk(flFile, e, 'firefox', FIREFOX_ARGS, 'arg'));
    for (const e of switchLiterals(block(fl, /computeLaunchArguments\([\s\S]*?\): Promise<[^>]*> \{/))) out.push(mk(flFile, e, 'firefox', FIREFOX_ARGS, 'arg'));
    const bf = 'packages/browsers/src/browser-data/firefox.ts';
    const b = await get(R, v, bf);
    for (const e of objectPrefs(block(b, /const defaultPrefs = \{/))) out.push({ ...prefRecord({ framework: 'puppeteer', version: v, repo: R, file: bf, entry: e, setBy: 'user.js written by @puppeteer/browsers createProfile()' }), version });
    for (const e of objectPrefs(block(fl, /static getPreferences\([\s\S]*?\): Record<string, unknown> \{\s*return \{/))) out.push({ ...prefRecord({ framework: 'puppeteer', version: v, repo: R, file: flFile, entry: e, setBy: 'FirefoxLauncher.getPreferences()' }), version });
  }
  return out;
}

async function chromedriver(defs, constants, feats) {
  const f = 'chrome/test/chromedriver/chrome_launcher.cc';
  const text = await fetchCached(C, CHROMIUM, raw('chromium/chromium', CHROMIUM, f), f);
  const out = [];
  for (const [arr, cond] of [['kCommonSwitches', null], ['kDesktopSwitches', 'desktop (non-Android) launch']]) {
    for (const e of cppSwitchArray(text, arr, constants)) {
      out.push(switchRecord({ framework: 'chromedriver', version: CHROMIUM, browser: 'chromium', repo: 'chromium/src', file: f, entry: { ...e, condition: cond ?? 'all launches' }, defs, table: SWITCHES }));
      if (e.name === '--disable-features' && e.value) {
        out.push(featureRecord({ framework: 'chromedriver', version: CHROMIUM, repo: 'chromium/src', file: f, entry: { name: e.value, line: e.line, comment: e.comment, condition: cond ?? 'all launches' }, list: '--disable-features', feats }));
      }
    }
  }
  const lines = text.split('\n');
  const portLine = lines.findIndex((l) => l.includes('switches.SetSwitch("remote-debugging-port", "0")')) + 1;
  if (portLine) out.push(switchRecord({ framework: 'chromedriver', version: CHROMIUM, browser: 'chromium', repo: 'chromium/src', file: f, entry: { name: '--remote-debugging-port', value: '0', line: portLine, comment: 'set when neither remote-debugging-port nor remote-debugging-pipe is given', condition: 'no --remote-debugging-port/--remote-debugging-pipe in capabilities' }, defs, table: SWITCHES }));
  return out;
}

function summarise(records) {
  const by = {};
  for (const r of records) {
    const k = `${r.framework}@${r.version}`;
    by[k] ??= { switches: new Set(), features: new Set(), prefs: 0, classes: {} };
    if (r.kind === 'feature') by[k].features.add(`${r.switch}:${r.feature}`);
    else if (r.kind === 'pref') by[k].prefs++;
    else by[k].switches.add(`${r.browser}:${r.switch}${r.value && !r.value.startsWith('<') ? '=' + r.value : ''}`);
    by[k].classes[r.class] = (by[k].classes[r.class] || 0) + 1;
  }
  const order = [...PLAYWRIGHT.tags.map((t) => 'playwright@' + t.slice(1)), ...PUPPETEER.tags.map((t) => 'puppeteer@' + t.replace('puppeteer-v', ''))];
  const changes = [];
  for (let i = 0; i + 1 < order.length; i++) {
    const [a, b] = [order[i], order[i + 1]];
    if (a.split('@')[0] !== b.split('@')[0] || !by[a] || !by[b]) continue;
    const diff = (x, y) => [...x].filter((s) => !y.has(s)).sort();
    changes.push({ from: b, to: a, addedSwitches: diff(by[a].switches, by[b].switches), removedSwitches: diff(by[b].switches, by[a].switches), addedFeatures: diff(by[a].features, by[b].features), removedFeatures: diff(by[b].features, by[a].features) });
  }
  const counts = Object.fromEntries(Object.entries(by).sort().map(([k, v]) => [k, { switchesAndArgs: v.switches.size, features: v.features.size, prefs: v.prefs, byClass: v.classes }]));
  return { counts, changes };
}

const { defs, constants, feats } = await chromiumDefinitions();
const records = [...(await playwright(defs, feats)), ...(await puppeteer(defs, feats)), ...(await chromedriver(defs, constants, feats))];
for (const r of records) if (r.chromiumDefinition === undefined) delete r.chromiumDefinition;
records.sort((a, b) => (a.framework + a.version + a.browser + a.kind + (a.switch || '') + (a.feature || a.pref || '') + (a.value || '') + (a.condition || '')).localeCompare(b.framework + b.version + b.browser + b.kind + (b.switch || '') + (b.feature || b.pref || '') + (b.value || '') + (b.condition || '')));

if (process.argv.includes('--list-unclassified')) {
  console.log([...unclassified].sort().join('\n'));
  process.exit(0);
}
const header = {
  collector: C,
  revision: { playwright: PLAYWRIGHT.tags, puppeteer: PUPPETEER.tags, chromium: CHROMIUM },
  generated: CHECKED,
  classes: {
    'page-behaviour': 'Changes what a page can observe or how it runs (timers, throttling, dialogs, popups, colour, input, feature state, headless rendering).',
    'automation-indicator': 'Marks the session as automated to the page or the user (navigator.webdriver, infobars, remote-control transport).',
    'profile-hygiene': 'Profile, first-run, updater, sync, background-network and process-environment settings with no intended page-visible effect.',
    diagnostics: 'Crash reporting, hang monitors, logging, metrics and developer-tool behaviour.',
  },
  unclassified: [...unclassified].sort(),
  ...summarise(records),
};
const out = await writeRecords('automation/framework-defaults.json', header, records);
console.log(`wrote ${records.length} records to ${out}; unclassified: ${unclassified.size}`);
