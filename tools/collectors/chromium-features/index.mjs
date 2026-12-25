// chromium-features collector: BASE_FEATURE declarations and their default state in a documented subset of
// high-value Chromium files (the full tree has thousands of feature files; see research/notes/R2-notes.md).
// For each feature: C++ identifier, feature name, default expression, the #if conditions around it and inside
// it, and the resolved default for desktop Windows, Linux and macOS where the conditions use only BUILDFLAG(IS_*).
//
// Usage: node tools/collectors/chromium-features/index.mjs [tag]
// Output: research/browsers/chromium-features.json
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fetchCached, raw, writeRecords, ROOT } from '../lib/fetch-cached.mjs';

const CHECKED = '2026-12-20';
const pins = JSON.parse(await readFile(path.join(ROOT, 'research', 'pins.json'), 'utf8'));
const tag = process.argv[2] ?? pins.browsers.chrome.sourceTag;

// The documented subset: features that shape web-visible behaviour, networking, privacy and UI.
export const FILES = [
  'content/public/common/content_features.cc',
  'third_party/blink/common/features.cc',
  'net/base/features.cc',
  'services/network/public/cpp/features.cc',
  'chrome/browser/browser_features.cc',
  'chrome/common/chrome_features.cc',
  'ui/base/ui_base_features.cc',
  'components/content_settings/core/common/features.cc',
  'components/privacy_sandbox/privacy_sandbox_features.cc',
  'components/permissions/features.cc',
  'media/base/media_switches.cc',
  'gpu/config/gpu_finch_features.cc',
];

// Targets are Google Chrome-branded desktop x64 builds (not Cronet). Other build flags (ENABLE_*, USE_*) stay
// unresolved (null) rather than guessed.
const COMMON = { GOOGLE_CHROME_BRANDING: true, CHROMIUM_BRANDING: false, CRONET_BUILD: false };
const TARGETS = {
  win: { ...COMMON, IS_WIN: true, IS_POSIX: false, IS_APPLE: false },
  linux: { ...COMMON, IS_LINUX: true, IS_POSIX: true, IS_APPLE: false, IS_OZONE: true },
  mac: { ...COMMON, IS_MAC: true, IS_APPLE: true, IS_POSIX: true },
};
const ARCH = { ARCH_CPU_X86_FAMILY: true, ARCH_CPU_X86_64: true, ARCH_CPU_64_BITS: true, ARCH_CPU_ARM64: false, ARCH_CPU_ARM_FAMILY: false };
const ALL_OS = ['IS_WIN', 'IS_LINUX', 'IS_MAC', 'IS_ANDROID', 'IS_CHROMEOS', 'IS_IOS', 'IS_FUCHSIA', 'IS_APPLE', 'IS_POSIX', 'IS_OZONE', 'IS_DESKTOP_ANDROID', 'IS_CHROMEOS_ASH', 'IS_CHROMEOS_LACROS'];

// Evaluate a preprocessor condition for a target; null when it depends on anything but BUILDFLAG(IS_*).
function evalCond(cond, target) {
  const flags = TARGETS[target];
  let e = cond.replace(/BUILDFLAG\((\w+)\)/g, (m, f) => {
    if (f in flags) return String(flags[f]);
    if (ALL_OS.includes(f)) return 'false';
    return m;
  });
  e = e.replace(/defined\(\s*OS_\w+\s*\)/g, 'false');
  e = e.replace(/defined\(\s*(ARCH_\w+)\s*\)/g, (m, a) => (a in ARCH ? String(ARCH[a]) : m));
  if (!/^[\s()!&|truefals]*$/.test(e)) return null;
  try { return Function(`"use strict"; return (${e});`)(); } catch { return null; }
}

function parseFile(text, file) {
  const lines = text.split('\n');
  const stack = []; // { cond, branches: [conds so far] }
  const current = () => stack.map((s) => s.active);
  const records = [];
  const constants = new Map(); // identifier -> [{ conditions, value }]
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i];
    const pp = /^\s*#\s*(if|ifdef|ifndef|elif|else|endif)\b(.*)$/.exec(L);
    if (pp) {
      let rest = pp[2].replace(/\/\/.*$/, '').trim();
      while (rest.endsWith('\\')) { rest = rest.slice(0, -1) + ' ' + lines[++i].replace(/\/\/.*$/, '').trim(); }
      if (pp[1] === 'if') stack.push({ seen: [rest], active: rest });
      else if (pp[1] === 'ifdef') stack.push({ seen: [`defined(${rest})`], active: `defined(${rest})` });
      else if (pp[1] === 'ifndef') stack.push({ seen: [`!defined(${rest})`], active: `!defined(${rest})` });
      else if (pp[1] === 'elif') { const s = stack.at(-1); s.active = `${s.seen.map((c) => `!(${c})`).join(' && ')} && (${rest})`; s.seen.push(rest); }
      else if (pp[1] === 'else') { const s = stack.at(-1); if (!s) throw new Error(`unbalanced #else at ${file}:${i + 1}`); s.active = s.seen.map((c) => `!(${c})`).join(' && '); }
      else if (pp[1] === 'endif') stack.pop();
      continue;
    }
    const constDef = /(?:constexpr|const)\s+base::FeatureState\s+(k\w+)\s*=\s*(.*)$/.exec(L);
    if (constDef) {
      let body = constDef[2]; let j = i;
      while (!body.includes(';') && j < lines.length - 1) body += '\n' + lines[++j];
      const vals = [...body.matchAll(/base::(?:FeatureState::)?FEATURE_(ENABLED|DISABLED)_BY_DEFAULT/g)].map((m) => m[1] === 'ENABLED');
      const list = constants.get(constDef[1]) ?? [];
      list.push({ conditions: current(), value: vals.length === 1 ? vals[0] : null, raw: body.trim(), line: i + 1 });
      constants.set(constDef[1], list);
    }
    if (/^\s*BASE_FEATURE\(/.test(L)) {
      // Collect the macro text up to the matching ')', keeping inner preprocessor lines.
      // The closing ')' may sit inside an #if branch (`#if X\n FEATURE_ENABLED);\n#else ...);\n#endif`), so stop
      // only once the parentheses are closed and every #if opened inside the macro is closed again.
      const start = i; let depth = 0; let ifDepth = 0; let closed = false; let body = ''; let j = i;
      for (; j < lines.length; j++) {
        const s = lines[j];
        body += s + '\n';
        const ipp = /^\s*#\s*(if|ifdef|ifndef|endif)\b/.exec(s);
        if (ipp) { ifDepth += ipp[1] === 'endif' ? -1 : 1; if (closed && ifDepth === 0) break; continue; }
        if (/^\s*#/.test(s)) continue;
        for (const ch of s.replace(/"[^"]*"/g, '""').replace(/\/\/.*$/, '')) {
          if (ch === '(') depth++;
          if (ch === ')' && --depth <= 0) { closed = true; depth = 0; }
        }
        if (closed && ifDepth === 0) break;
      }
      i = j;
      const inner = body.slice(body.indexOf('(') + 1);
      const ident = /^\s*(k\w+)/.exec(inner)?.[1];
      const strName = /^\s*k\w+\s*,\s*"([^"]+)"/.exec(inner)?.[1];
      // Default alternatives: either one token, or several under inner #if branches.
      const alts = [];
      const innerLines = inner.replace(/\\\s*\n/g, ' ').split('\n');
      const istack = [];
      for (const il of innerLines) {
        const ipp = /^\s*#\s*(if|ifdef|ifndef|elif|else|endif)\b(.*)$/.exec(il);
        if (ipp) {
          const rest = ipp[2].replace(/\/\/.*$/, '').replace(/\\$/, '').trim();
          if (ipp[1] === 'if') istack.push({ seen: [rest], active: rest });
          else if (ipp[1] === 'ifdef' || ipp[1] === 'ifndef') { const c = `${ipp[1] === 'ifndef' ? '!' : ''}defined(${rest})`; istack.push({ seen: [c], active: c }); }
          else if (ipp[1] === 'elif') { const s = istack.at(-1); s.active = `${s.seen.map((c) => `!(${c})`).join(' && ')} && (${rest})`; s.seen.push(rest); }
          else if (ipp[1] === 'else') { const s = istack.at(-1); s.active = s.seen.map((c) => `!(${c})`).join(' && '); }
          else istack.pop();
          continue;
        }
        for (const m of il.matchAll(/base::(?:FeatureState::)?FEATURE_(ENABLED|DISABLED)_BY_DEFAULT/g)) alts.push({ conditions: istack.map((s) => s.active), enabled: m[1] === 'ENABLED' });
      }
      let defaultExpr = null;
      if (!alts.length) {
        const args = inner.replace(/\/\/.*$/gm, '').split(',').map((s) => s.trim()).filter(Boolean);
        defaultExpr = args.at(-1).replace(/[);\s]+$/, '');
        for (const c of constants.get(defaultExpr) ?? []) if (c.value !== null) alts.push({ conditions: c.conditions, enabled: c.value, via: `${defaultExpr} (line ${c.line})` });
      }
      records.push({ file, ident, name: strName ?? ident?.replace(/^k/, ''), outerConditions: current(), alternatives: alts, defaultExpr, startLine: start + 1, endLine: j + 1 });
    }
  }
  return records;
}

function resolve(rec, target) {
  for (const c of rec.outerConditions) {
    const v = evalCond(c, target);
    if (v === false) return 'not-built';
    if (v === null) return null;
  }
  const hits = [];
  for (const a of rec.alternatives) {
    const vs = a.conditions.map((c) => evalCond(c, target));
    if (vs.some((v) => v === null)) return null;
    if (vs.every(Boolean)) hits.push(a.enabled);
  }
  if (hits.length !== 1) return null;
  return hits[0] ? 'enabled' : 'disabled';
}

const records = [];
for (const file of FILES) {
  const text = await fetchCached('chromium-features', tag, raw('chromium/chromium', tag, file), file);
  for (const r of parseFile(text, file)) {
    records.push({
      name: r.name,
      ident: r.ident,
      file: r.file,
      defaultByPlatform: { win: resolve(r, 'win'), linux: resolve(r, 'linux'), mac: resolve(r, 'mac') },
      alternatives: r.alternatives,
      ...(r.defaultExpr && !r.defaultExpr.startsWith('base::FEATURE_') ? { defaultExpr: r.defaultExpr } : {}),
      conditions: r.outerConditions,
      sources: [{ kind: 'source', repo: 'chromium/src', path: file, revision: tag, lines: r.startLine === r.endLine ? String(r.startLine) : `${r.startLine}-${r.endLine}`, checked: CHECKED }],
      review: 'draft',
    });
  }
}
records.sort((a, b) => a.name.localeCompare(b.name) || a.file.localeCompare(b.file));

const tally = (p) => records.reduce((acc, r) => { const k = String(r.defaultByPlatform[p]); acc[k] = (acc[k] ?? 0) + 1; return acc; }, {});
const header = {
  collector: 'chromium-features',
  revision: tag,
  generated: CHECKED,
  files: FILES,
  note: 'Compile-time defaults for Google Chrome-branded desktop x64 builds only. Field-trial (Finch/variations) configurations, policy and command-line overrides are not applied; R14 covers the variations seed. null = the default depends on a build flag other than BUILDFLAG(IS_*) or could not be resolved statically.',
  summary: { features: records.length, win: tally('win'), linux: tally('linux'), mac: tally('mac') },
};
const out = await writeRecords('browsers/chromium-features.json', header, records);
console.error(`wrote ${out}: ${records.length} features; win ${JSON.stringify(tally('win'))}`);
