// devicelab OS-appearance harvest runner (plans/12 section 1, "The harvest probe"; PLAN.md M2).
//
// Launches an installed Chromium-family browser with a fresh temporary user-data directory, loads harvest.html from
// file://, and over CDP measures what a theme part and the fonts part's harvest fields need:
//   - CSS system colours (CSS Color 4 section 6.2 and the deprecated keywords) with `prefers-color-scheme` emulated
//     light and dark and the root `color-scheme` set to match, forced colours off;
//   - one forced-colours pass per scheme with `forced-colors: active` emulated (Emulation.setEmulatedMedia). That is
//     the browser's emulated forced-colours palette, not a Windows contrast theme: contrast themes need the OS user
//     switched to each theme, which this runner never does;
//   - form-control boxes (border box, margin, padding, border, baseline) per DOM-reachable state at device pixel
//     ratio 1, and the differences at 1.25, 1.5 and 2;
//   - scrollbar widths for `scrollbar-width: auto | thin | none` and `scrollbar-gutter: stable`, and from a screenshot
//     whether arrow buttons are drawn and whether the thumb shows without hover;
//   - focus ring style (computed outline of a focused text input) and pixel samples of the accent-coloured fills
//     (progress, range, checked checkbox) and the active selection;
//   - the font each generic family resolves to and the fonts used for a sample string of each Unicode script
//     (CSS.getPlatformFontsForNode). Fonts that do not ship with Windows (os-fonts.mjs) are never written, only counted.
// Host appearance settings that change those values (app light/dark mode, accent colour, high-contrast flag) are read
// from the registry, read only. Nothing on the system is changed.
//
// Output: research/os/harvest/<os>/<browser>-<major>/harvest.json, a research record file (research/conventions.md):
// collector header, one record with provenance "measured", the browser version, the OS build and the date, `sources`
// (the probe run) and `review: draft`. Re-running on the same host and browser version writes the same bytes, except
// `generated` and `date` on another day.
//
// Privacy: no computer name, user name, path, command line or user-data directory is written. Font names are limited
// to the families that ship with Windows; the rest are counted.
//
// Usage:
//   node research/os/harvest/run.mjs --exe "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --browser edge
//        [--headed] [--host-label dev-win11-local] [--out <file>] [--os-fonts <file>]
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const RUNNER_VERSION = '0.1.0';
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const flag = (k) => args.includes(k);
const exe = opt('--exe');
const browserName = opt('--browser', 'edge');
const hostLabel = opt('--host-label', 'dev-win11-local');
const headed = flag('--headed');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const rel = (p) => path.relative(repo, p).split(path.sep).join('/');
if (!exe) { console.error('missing --exe'); process.exit(2); }

// ---------------------------------------------------------------------------------------------------------------
// Host facts (read only)
// ---------------------------------------------------------------------------------------------------------------
function regValue(key, name) {
  try {
    const out = execFileSync('reg', ['query', key, '/v', name], { encoding: 'utf8', windowsHide: true });
    const m = new RegExp(`${name}\\s+(REG_\\w+)\\s+(.*)`).exec(out);
    if (!m) return undefined;
    return m[1] === 'REG_DWORD' ? Number.parseInt(m[2].trim(), 16) : m[2].trim();
  } catch { return undefined; }
}
const NT = 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion';
const build = regValue(NT, 'CurrentBuild');
const ubr = regValue(NT, 'UBR');
const displayVersion = regValue(NT, 'DisplayVersion');
const osId = `windows-11-${build}`;
/** DWM AccentColor is 0xAABBGGRR. */
const abgrToHex = (v) => (v === undefined ? undefined : `#${[v & 255, (v >>> 8) & 255, (v >>> 16) & 255].map((x) => x.toString(16).padStart(2, '0')).join('')}`);
/** Windows 11 default accent ("Default blue", #0078D4). */
const WINDOWS_DEFAULT_ACCENT = '#0078d4';
const accentHex = abgrToHex(regValue('HKCU\\Software\\Microsoft\\Windows\\DWM', 'AccentColor'));
const hcFlags = Number(regValue('HKCU\\Control Panel\\Accessibility\\HighContrast', 'Flags') ?? 0);
const hostAppearance = {
  appsUseLightTheme: regValue('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', 'AppsUseLightTheme') === 1,
  highContrast: (hcFlags & 1) === 1,
  accentColor: accentHex ?? null,
  accentIsWindowsDefault: accentHex === WINDOWS_DEFAULT_ACCENT,
  note: 'read from the current user\'s registry (read only): Personalize AppsUseLightTheme, DWM AccentColor, Accessibility HighContrast Flags bit 0',
};

const osFontsFile = path.resolve(repo, opt('--os-fonts', `research/os/harvest/${osId}/os-font-families.json`));
if (!existsSync(osFontsFile)) { console.error(`run os-fonts.mjs first (${rel(osFontsFile)} missing)`); process.exit(2); }
const osFonts = JSON.parse(readFileSync(osFontsFile, 'utf8'));
const shippedFamilies = new Set(osFonts.families);
/** PostScript name -> legacy (name ID 1) family of every face in a shipped file, from the font inventory. */
const shippedByPostScript = new Map();
{
  const inventory = JSON.parse(readFileSync(path.resolve(repo, osFonts.inventory), 'utf8'));
  const shippedFiles = new Set(osFonts.files.map((f) => f.file.toLowerCase()));
  for (const r of inventory.records) {
    if (!shippedFiles.has(r.file.toLowerCase())) continue;
    for (const f of r.faces) if (f.postscriptName && f.family) shippedByPostScript.set(f.postscriptName, f.family);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Browser
// ---------------------------------------------------------------------------------------------------------------
const switches = [
  ...(headed ? [] : ['--headless=new']),
  '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--hide-crash-restore-bubble',
  '--window-size=1280,1000', '--force-device-scale-factor=1',
];
async function launch() {
  const port = 9800 + Math.floor(Math.random() * 150);
  const udd = mkdtempSync(path.join(os.tmpdir(), 'devicelab-harvest-'));
  const proc = spawn(exe, [...switches, `--remote-debugging-port=${port}`, `--user-data-dir=${udd}`, 'about:blank'], { stdio: 'ignore' });
  let ws;
  const close = async () => {
    try { ws?.close(); } catch { /* closed */ }
    proc.kill();
    for (let i = 0; i < 20 && proc.exitCode === null; i++) await sleep(250);
    await sleep(1000);
    for (let i = 0; i < 5; i++) { try { rmSync(udd, { recursive: true, force: true }); break; } catch { await sleep(1000); } }
  };
  let ver;
  for (let i = 0; i < 80 && !ver; i++) { await sleep(250); try { ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch { /* not up yet */ } }
  if (!ver) { await close(); throw new Error('browser did not expose CDP'); }
  ws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let n = 0; const pending = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const i = ++n;
    pending.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id: i, method, params, sessionId }));
  });
  return { send, close };
}

// ---------------------------------------------------------------------------------------------------------------
// PNG decoding (8-bit RGB/RGBA, non-interlaced: Chromium screenshots)
// ---------------------------------------------------------------------------------------------------------------
function decodePng(buf) {
  let off = 8, w = 0, h = 0, ctype = 0; const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off); const type = buf.toString('latin1', off + 4, off + 8); const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); if (data[8] !== 8 || data[12] !== 0) throw new Error('unsupported PNG'); ctype = data[9]; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const ch = { 2: 3, 6: 4 }[ctype]; if (!ch) throw new Error(`unsupported PNG colour type ${ctype}`);
  const raw = inflateSync(Buffer.concat(idat)); const stride = w * ch; const px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)]; const src = y * (stride + 1) + 1; const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? px[dst + x - ch] : 0; const b = y ? px[dst - stride + x] : 0; const c = y && x >= ch ? px[dst - stride + x - ch] : 0; const v = raw[src + x];
      let p;
      if (f === 0) p = v; else if (f === 1) p = v + a; else if (f === 2) p = v + b; else if (f === 3) p = v + ((a + b) >> 1);
      else { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); p = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      px[dst + x] = p & 255;
    }
  }
  return { width: w, height: h, at: (x, y) => { const i = (y * w + x) * ch; return [px[i], px[i + 1], px[i + 2]]; } };
}
const hex = ([r, g, b]) => `#${[r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;

// ---------------------------------------------------------------------------------------------------------------
// Font samples: every generic of plans/12 section 1, and one sample string per script (ISO 15924 key; Han per
// language as browsers pick Han fonts by language).
// ---------------------------------------------------------------------------------------------------------------
const LATIN_SAMPLE = 'Hamburgefonstiv';
const GENERICS = ['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong'];
const SCRIPTS = [
  ['Adlm', '𞤀𞤣𞤤𞤢𞤥'], ['Arab', 'العربية'], ['Armn', 'Հայերեն'], ['Bali', 'ᬅᬓ᭄ᬱᬭ'], ['Beng', 'বাংলা'], ['Bopo', 'ㄅㄆㄇㄈ'],
  ['Brai', '⠃⠗⠁⠊⠇⠇⠑'], ['Bugi', 'ᨅᨔ ᨕᨘᨁᨗ'], ['Cans', 'ᐃᓄᒃᑎᑐᑦ'], ['Cher', 'ᏣᎳᎩ'], ['Copt', 'ⲙⲉⲧⲣⲉⲙ'], ['Cyrl', 'Русский'],
  ['Deva', 'हिन्दी'], ['Ethi', 'አማርኛ'], ['Geor', 'ქართული'], ['Glag', 'ⰳⰾⰰⰳⱁⰾⰹⱌⰰ'], ['Goth', '𐌲𐌿𐍄𐌹𐍃𐌺'], ['Grek', 'Ελληνικά'],
  ['Gujr', 'ગુજરાતી'], ['Guru', 'ਪੰਜਾਬੀ'], ['Hang', '한국어'], ['Hani-ja', '漢字'], ['Hani-ko', '漢字'], ['Hani-zh-Hans', '汉字'],
  ['Hani-zh-Hant', '漢字'], ['Hebr', 'עברית'], ['Hira', 'ひらがな'], ['Java', 'ꦗꦮ'], ['Kana', 'カタカナ'], ['Khmr', 'ខ្មែរ'],
  ['Knda', 'ಕನ್ನಡ'], ['Laoo', 'ພາສາລາວ'], ['Latn', LATIN_SAMPLE], ['Lisu', 'ꓡꓲ ꓢꓴ'], ['Mlym', 'മലയാളം'], ['Mong', 'ᠮᠣᠩᠭᠣᠯ'],
  ['Mymr', 'မြန်မာ'], ['Nkoo', 'ߒߞߏ'], ['Ogam', '᚛ᚑᚌᚐᚋ᚜'], ['Olck', 'ᱚᱞ ᱪᱤᱠᱤ'], ['Orya', 'ଓଡ଼ିଆ'], ['Osge', '𐓏𐓘𐓻𐓘𐓻𐓟'],
  ['Runr', 'ᚱᚢᚾᛟ'], ['Sinh', 'සිංහල'], ['Sund', 'ᮞᮥᮔ᮪ᮓ'], ['Syrc', 'ܣܘܪܝܝܐ'], ['Tale', 'ᥖᥭᥰ ᥖᥬᥲ'], ['Talu', 'ᦟᦲᧉᦖᦶ'],
  ['Taml', 'தமிழ்'], ['Telu', 'తెలుగు'], ['Tfng', 'ⵜⵉⴼⵉⵏⴰⵖ'], ['Tglg', 'ᜆᜄᜎᜓᜄ᜔'], ['Thaa', 'ދިވެހި'], ['Thai', 'ภาษาไทย'],
  ['Tibt', 'བོད་ཡིག'], ['Vaii', 'ꕙꔤ'], ['Yiii', 'ꆈꌠꁱꂷ'], ['Zmth', '∑∫√∞'], ['Zsye', '😀🎉'], ['Zsym', '★☂♞'],
];
const LANG = { 'Hani-ja': 'ja', 'Hani-ko': 'ko', 'Hani-zh-Hans': 'zh-CN', 'Hani-zh-Hant': 'zh-TW' };
const fontSamples = [
  { id: 'g-standard', text: LATIN_SAMPLE },
  ...GENERICS.map((g) => ({ id: `g-${g}`, family: g, text: LATIN_SAMPLE })),
  { id: 'g-emoji-text', family: 'emoji', text: '😀🎉' },
  { id: 'g-math-text', family: 'math', text: '∑∫√∞' },
  ...SCRIPTS.map(([k, t]) => ({ id: `s-${k}`, text: t, ...(LANG[k] ? { lang: LANG[k] } : {}) })),
];

// ---------------------------------------------------------------------------------------------------------------
// Harvest
// ---------------------------------------------------------------------------------------------------------------
const b = await launch();
const launchedAt = Date.now();
let record;
try {
  const ver = await b.send('Browser.getVersion');
  const fullVersion = /\/([\d.]+)/.exec(ver.product)?.[1] ?? null;
  const t = await b.send('Target.createTarget', { url: 'about:blank' });
  const sid = (await b.send('Target.attachToTarget', { targetId: t.targetId, flatten: true })).sessionId;
  const s = (m, p) => b.send(m, p, sid);
  await s('Page.enable'); await s('DOM.enable'); await s('CSS.enable');
  const metrics = (dpr) => s('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1000, deviceScaleFactor: dpr, mobile: false });
  await metrics(1);
  await s('Emulation.setFocusEmulationEnabled', { enabled: true });
  await s('Page.navigate', { url: pathToFileURL(path.join(here, 'harvest.html')).href });
  for (let i = 0; i < 40; i++) { await sleep(250); const r = await s('Runtime.evaluate', { expression: 'typeof window.harvest', returnByValue: true }); if (r.result.value === 'function') break; }
  const ev = async (expression) => {
    const r = await s('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`${expression}: ${JSON.stringify(r.exceptionDetails).slice(0, 400)}`);
    return r.result.value;
  };
  const media = (scheme, forced) => s('Emulation.setEmulatedMedia', { features: [
    { name: 'prefers-color-scheme', value: scheme }, { name: 'forced-colors', value: forced ? 'active' : 'none' },
    { name: 'prefers-contrast', value: 'no-preference' }, { name: 'prefers-reduced-motion', value: 'no-preference' },
  ] });
  const frames = () => ev('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
  // Edge headless repaints native-theme parts once a few seconds after launch (research/gpu-dataset capture kit,
  // SCENE_WARMUP_MS); pixel samples wait for it and then for two identical screenshots.
  const warm = async () => { const since = Date.now() - launchedAt; if (since < 5000) await sleep(5000 - since); };
  const shot = async (clip) => {
    let prev = null;
    for (let i = 0; i < 10; i++) {
      await frames();
      const r = await s('Page.captureScreenshot', { format: 'png', fromSurface: true, clip: { ...clip, scale: 1 } });
      if (r.data === prev) return decodePng(Buffer.from(r.data, 'base64'));
      prev = r.data; await sleep(250);
    }
    throw new Error('screenshot did not settle');
  };

  async function pixels() {
    await warm();
    const boxes = await ev('harvestHelpers.layoutPixelTargets()');
    const whole = { x: 0, y: 0, width: 400, height: 400 };
    const img = await shot(whole);
    const at = (x, y) => hex(img.at(Math.round(x), Math.round(y)));
    const { progress, range, checkbox, scroll } = boxes;
    const out = {
      progressFill: at(progress.x + progress.width / 2, progress.y + progress.height / 2),
      rangeTrackFill: at(range.x + range.width * 0.25, range.y + range.height / 2),
      checkboxCheckedFill: at(checkbox.x + 6, checkbox.y + 6),
    };
    // scrollbar: arrow square at the top of the vertical bar vs plain track lower down
    const t = await ev('harvestHelpers.scrollbars().auto.vertical');
    const bx = Math.round(scroll.x + scroll.width - t); const by = Math.round(scroll.y);
    const square = (y0) => { const cols = new Map(); for (let y = y0; y < y0 + t; y++) for (let x = bx; x < bx + t; x++) { const c = at(x, y); cols.set(c, (cols.get(c) ?? 0) + 1); } return [...cols.entries()].sort((a, b2) => b2[1] - a[1] || cmp(a[0], b2[0])); };
    const top = square(by);
    const trackY = Math.round(scroll.y + (scroll.height - t) * 0.75 - t / 2);
    const track = square(trackY);
    const glyph = top.filter(([c]) => c !== top[0][0]).reduce((n, [, k]) => n + k, 0);
    // centre column of the vertical bar, top to bottom (corner excluded), as colour runs: arrow glyph, thumb, track
    const cx = bx + Math.floor(t / 2);
    const runs = [];
    for (let y = by; y < Math.round(scroll.y + scroll.height - t); y++) {
      const c = at(cx, y);
      if (runs.length && runs[runs.length - 1].color === c) runs[runs.length - 1].length++;
      else runs.push({ color: c, length: 1 });
    }
    const trackColor = track[0][0];
    const belowArrow = runs.slice(1).find((r, i) => i > 0 && r.color !== trackColor && r.length >= 4);
    out.scrollbar = {
      thickness: t,
      trackColor,
      trackUniform: track.length === 1,
      arrowSquareBackground: top[0][0],
      arrowGlyphPixels: glyph,
      arrows: glyph > 0 && track.length === 1,
      centreColumn: runs,
      thumbColor: belowArrow?.color ?? null,
      thumbLength: belowArrow?.length ?? null,
      thumbVisibleWithoutHover: belowArrow !== undefined,
    };
    // active selection (focus emulation on)
    const sel = await ev('harvestHelpers.selectPixelText()');
    const img2 = await shot(whole);
    out.activeSelectionBackground = hex(img2.at(Math.round(sel.x + sel.width / 2), Math.round(sel.y + sel.height / 2)));
    await ev('harvestHelpers.clearPixelTargets()');
    return out;
  }

  async function fonts() {
    await ev(`harvestHelpers.layoutFontSamples(${JSON.stringify(fontSamples)})`);
    await ev('document.fonts.ready.then(() => true)');
    await frames();
    const doc = await s('DOM.getDocument', { depth: 0 });
    let excludedFaces = 0;
    const read = async (id) => {
      const { nodeId } = await s('DOM.querySelector', { nodeId: doc.root.nodeId, selector: `#${CSS_ESCAPE(id)}` });
      let used = [];
      // the first query of a node can come back empty before its text has been shaped; ask again
      for (let i = 0; i < 5 && used.length === 0; i++) {
        if (i > 0) { await frames(); await sleep(100); }
        used = (await s('CSS.getPlatformFontsForNode', { nodeId })).fonts;
      }
      const kept = [];
      for (const f of used) {
        // DirectWrite reports a localised family name when the element's language has one (lang=zh-TW gives
        // 微軟正黑體 for Microsoft JhengHei), so the PostScript name of a shipped face decides first
        const family = shippedByPostScript.get(f.postScriptName) ?? (shippedFamilies.has(f.familyName) ? f.familyName : undefined);
        if (f.isCustomFont || family === undefined) { excludedFaces++; continue; }
        kept.push({ family, glyphs: f.glyphCount });
      }
      return kept.sort((a, c) => c.glyphs - a.glyphs || cmp(a.family, c.family));
    };
    const generics = {};
    for (const smp of fontSamples.filter((x) => x.id.startsWith('g-'))) generics[smp.id.slice(2)] = await read(smp.id);
    const scripts = {};
    for (const [k, text] of SCRIPTS) scripts[k] = { text, ...(LANG[k] ? { lang: LANG[k] } : {}), fonts: await read(`s-${k}`) };
    await ev('harvestHelpers.layoutFontSamples([])');
    return { sample: LATIN_SAMPLE, generics, scripts, excludedFaces };
  }

  // graphics backend of the session, as a token only (the renderer string names the GPU and is not written)
  const backend = await ev(`(() => {
    const gl = document.createElement('canvas').getContext('webgl');
    const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
    const r = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
    if (/SwiftShader/i.test(r)) return 'swiftshader';
    if (/Direct3D11|D3D11/.test(r)) return 'd3d11';
    if (/Direct3D9|D3D9/.test(r)) return 'd3d9';
    if (/Vulkan/i.test(r)) return 'vulkan';
    if (/OpenGL/i.test(r)) return 'opengl';
    return null;
  })()`);
  const schemes = {};
  const pix = {};
  for (const scheme of ['light', 'dark']) {
    await media(scheme, false);
    await frames();
    schemes[scheme] = await ev(`harvest(${JSON.stringify(scheme)})`);
    pix[scheme] = await pixels();
  }
  const forced = {};
  for (const scheme of ['light', 'dark']) {
    await media(scheme, true);
    await frames();
    const r = await ev(`harvest(${JSON.stringify(scheme)})`);
    forced[scheme] = { media: r.media, systemColors: r.systemColors, deprecatedSystemColors: r.deprecatedSystemColors, focusRing: r.focusRing };
  }
  await media('light', false);
  const fontResult = await fonts();
  // control metrics at other device pixel ratios: only the values that differ from DPR 1
  const dprDiff = {};
  for (const dpr of [1.25, 1.5, 2]) {
    await metrics(dpr); await frames();
    const r = await ev('harvest("light")');
    const d = {};
    for (const [sel, states] of Object.entries(r.controls)) {
      for (const [st, m] of Object.entries(states)) {
        const base = schemes.light.controls[sel][st];
        for (const [k, v] of Object.entries(m)) {
          if (JSON.stringify(v) !== JSON.stringify(base[k])) { d[sel] ??= {}; d[sel][st] ??= {}; d[sel][st][k] = v; }
        }
      }
    }
    dprDiff[String(dpr)] = d;
  }
  await metrics(1);
  // dark-scheme control metrics: only differences from light
  const darkDiff = {};
  for (const [sel, states] of Object.entries(schemes.dark.controls)) {
    for (const [st, m] of Object.entries(states)) {
      for (const [k, v] of Object.entries(m)) {
        if (JSON.stringify(v) !== JSON.stringify(schemes.light.controls[sel][st][k])) { darkDiff[sel] ??= {}; darkDiff[sel][st] ??= {}; darkDiff[sel][st][k] = v; }
      }
    }
  }

  const date = new Date().toISOString().slice(0, 10);
  const major = fullVersion?.split('.')[0];
  const outFile = path.resolve(repo, opt('--out', `research/os/harvest/${osId}/${browserName}-${major}${headed ? '-headed' : ''}/harvest.json`));
  const strip = (r) => ({ usedColorScheme: r.usedColorScheme, media: r.media, systemColors: r.systemColors, deprecatedSystemColors: r.deprecatedSystemColors, focusRing: r.focusRing });
  record = {
    run: `harvest/${date}/${osId}-${browserName}-${major}`,
    provenance: 'measured',
    date,
    host: { id: hostLabel, referenceHost: false, os: osId, osBuild: `${build}.${ubr}`, displayVersion: displayVersion ?? null },
    browser: { name: browserName, version: fullVersion, engine: 'chromium', mode: headed ? 'headed' : 'headless=new', graphicsBackend: backend, language: schemes.light.language },
    conditions: {
      userDataDir: 'fresh temporary directory, removed after the run',
      viewport: { width: 1280, height: 1000 },
      deviceScaleFactor: 1,
      focusEmulation: true,
      emulatedMedia: 'prefers-color-scheme light | dark, forced-colors none (forced-colors active in forcedColorsEmulated), prefers-contrast no-preference, prefers-reduced-motion no-preference',
      rootColorScheme: 'the root element\'s color-scheme is set to the emulated scheme, so system colours resolve for that scheme',
      page: 'research/os/harvest/harvest.html',
    },
    hostAppearance,
    schemes: { light: strip(schemes.light), dark: strip(schemes.dark) },
    forcedColorsEmulated: forced,
    controls: schemes.light.controls,
    controlsDarkDiff: darkDiff,
    controlsDprDiff: dprDiff,
    scrollbars: schemes.light.scrollbars,
    pixels: pix,
    fonts: fontResult,
    osFonts: { file: rel(osFontsFile), method: osFonts.method, shippedFamilies: osFonts.families.length },
    notHarvested: {
      contrastThemes: 'the Windows contrast themes (Aquatic, Desert, Dusk, Night sky) need the OS user switched to each theme; this run never changes system settings. forcedColorsEmulated is the browser\'s emulated palette, not a contrast theme',
      'controls.hover, controls.active': 'need pointer input over the control; layout metrics do not change with them in Chromium, not harvested here',
      'controls zoom steps': 'browser zoom levels are not harvested here; device pixel ratios 1, 1.25, 1.5 and 2 are',
      inactiveSelection: 'needs the window to lose focus; the run keeps focus emulation on',
      caretWidth: 'the caret blinks and is not in computed style; not harvested here',
      renders: 'control screenshots for the lite painters are not part of this run',
      'textMetrics, media, speech, keyboard, automation': 'other harvest pages of plans/12 section 1, not part of this run',
    },
    sources: [{ kind: 'probe', run: rel(outFile), host: hostLabel }],
    review: 'draft',
  };
  const doc = { collector: 'os-harvest', revision: RUNNER_VERSION, generated: date, records: [record] };
  mkdirSync(path.dirname(outFile), { recursive: true });
  writeFileSync(outFile, `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`wrote ${rel(outFile)} (${browserName} ${fullVersion}, ${osId}.${ubr}, ${headed ? 'headed' : 'headless'})`);
} finally {
  await b.close();
}

function CSS_ESCAPE(id) { return id.replace(/[^A-Za-z0-9_-]/g, (c) => `\\${c}`); }
