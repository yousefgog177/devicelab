// media-types collector: source file list, download, and table extraction.
// Every extracted value keeps the file and line range it came from, so records can cite it.
import { fetchCached, raw } from '../lib/fetch-cached.mjs';

export const CHECKED = '2026-12-20';
export const REV = {
  chromium: '159.0.8154.112',
  gecko: 'FIREFOX_162_0_1_RELEASE',
  webkit: 'WebKit-7625.2.8.18.3', // proxy tag, see research/notes/R10-notes.md (Safari pin unresolved)
  brave: 'v1.101.67',
};
export const REPO = {
  chromium: 'chromium/src',
  gecko: 'mozilla-firefox/firefox',
  webkit: 'WebKit/WebKit',
  brave: 'brave/brave-core',
};
const MIRROR = { chromium: 'chromium/chromium', gecko: 'mozilla-firefox/firefox', webkit: 'WebKit/WebKit', brave: 'brave/brave-core' };
const PREFIX = { chromium: 'chromium', gecko: 'gecko', webkit: 'webkit', brave: 'brave' };

// Representative subset of the media stacks (the plan names whole directories; see notes for the gap).
export const FILES = {
  chromium: [
    'media/base/supported_types.cc',
    'media/base/mime_util_internal.cc',
    'media/base/video_codec_string_parsers.cc',
    'media/base/video_codecs.h',
    'media/base/media_switches.cc',
    'media/media_options.gni',
    'media/BUILD.gn',
    'build/config/features.gni',
    'third_party/blink/renderer/core/html/media/html_media_element.cc',
    'third_party/blink/renderer/platform/network/mime/mime_type_registry.cc',
    'third_party/blink/renderer/modules/media_capabilities/media_capabilities.cc',
    'third_party/blink/renderer/modules/webaudio/audio_context.cc',
    'content/renderer/media/render_media_client.cc',
    'media/base/key_systems_impl.cc',
    'media/cdm/clear_key_cdm_common.h',
    'third_party/widevine/cdm/widevine_cdm_common.h',
    'third_party/widevine/cdm/widevine.gni',
    'chrome/browser/component_updater/widevine_cdm_component_installer.cc',
    'components/cdm/renderer/key_system_support_update.cc',
    'components/cdm/renderer/playready_key_system_info.cc',
    'components/cdm/common/playready_cdm_common.h',
    'components/cdm/common/playready.gni',
    'media/base/audio_latency.cc',
    'media/base/demuxer_memory_limit.h',
  ],
  gecko: [
    'dom/media/DecoderTraits.cpp',
    'dom/media/mp4/MP4Decoder.cpp',
    'dom/media/webm/WebMDecoder.cpp',
    'dom/media/webm/MatroskaDecoder.cpp',
    'dom/media/ogg/OggDecoder.cpp',
    'dom/media/wave/WaveDecoder.cpp',
    'dom/media/flac/FlacDecoder.cpp',
    'dom/media/mp3/MP3Decoder.cpp',
    'dom/media/ADTSDecoder.cpp',
    'dom/media/VideoUtils.cpp',
    'dom/media/platforms/PDMFactory.cpp',
    'dom/media/platforms/agnostic/AgnosticDecoderModule.cpp',
    'dom/media/platforms/ffmpeg/FFmpegDecoderModule.h',
    'dom/media/platforms/wmf/WMFDecoderModule.cpp',
    'dom/media/mediaelement/HTMLMediaElement.cpp',
    'dom/media/mediacapabilities/MediaCapabilities.cpp',
    'dom/media/eme/KeySystemConfig.cpp',
    'dom/media/eme/KeySystemNames.h',
    'dom/media/webaudio/AudioContext.cpp',
    'dom/media/CubebUtils.cpp',
    'modules/libpref/init/StaticPrefList.yaml',
    'browser/app/profile/firefox.js',
    'netwerk/mime/nsMimeTypes.h',
  ],
  webkit: [
    'Source/WebCore/platform/graphics/avfoundation/CDMFairPlayStreaming.cpp',
    'Source/WebCore/platform/encryptedmedia/clearkey/CDMClearKey.cpp',
  ],
  brave: ['build/args/brave_defaults.gni'],
};

const cacheName = (engine, p) => `${PREFIX[engine]}__${p.replaceAll('/', '__')}`;

export async function downloadAll() {
  const texts = {};
  for (const engine of Object.keys(FILES)) {
    texts[engine] = {};
    for (const p of FILES[engine]) {
      // WebKit's raw.githubusercontent.com mirror rate-limits hard; github.com/raw redirects to the same bytes.
      const url = engine === 'webkit'
        ? `https://github.com/${MIRROR[engine]}/raw/${REV[engine]}/${p}`
        : raw(MIRROR[engine], REV[engine], p);
      texts[engine][p] = await fetchCached('media-types', REV[engine], url, cacheName(engine, p));
    }
  }
  return texts;
}

// ---------- citation helpers ----------
export function src(engine, path, lines) {
  const s = { kind: 'source', repo: REPO[engine], path, revision: REV[engine], checked: CHECKED };
  if (lines) s.lines = lines;
  return s;
}

export function lineOf(text, needle, from = 0) {
  const lines = text.split('\n');
  for (let i = from; i < lines.length; i++) if (lines[i].includes(needle)) return i + 1;
  throw new Error(`needle not found: ${needle}`);
}

// Line range of a C++ function whose signature line contains `needle`: up to the next line that is exactly "}".
export function fnRange(text, needle) {
  const lines = text.split('\n');
  const start = lineOf(text, needle);
  for (let i = start; i < lines.length; i++) if (lines[i] === '}') return `${start}-${i + 1}`;
  throw new Error(`function end not found: ${needle}`);
}

// ---------- Chromium extraction ----------
export function extractStringToCodecMap(text) {
  const start = lineOf(text, 'kStringToCodecMap');
  const lines = text.split('\n');
  const map = {};
  let end = start;
  for (let i = start; i < lines.length; i++) {
    const m = lines[i].match(/\{"([^"]+)",\s*MimeUtil::(\w+)\}/);
    if (m) { map[m[1]] = m[2]; end = i + 1; }
    if (lines[i].includes('});')) { end = i + 1; break; }
  }
  return { map, lines: `${start}-${end}` };
}

// Evaluates MimeUtil::AddSupportedMediaFormats() for one set of build flags.
export function evalSupportedMediaFormats(text, flags) {
  const lines = text.split('\n');
  const startLine = lineOf(text, 'void MimeUtil::AddSupportedMediaFormats()');
  const sets = {};
  const containers = {};
  const stack = []; // each entry: { active, parentActive, taken }
  const active = () => stack.every((s) => s.active);
  const evalCond = (expr) => {
    const js = expr
      .replace(/BUILDFLAG\((\w+)\)/g, (_, f) => {
        if (!(f in flags)) throw new Error(`unknown build flag ${f}`);
        return flags[f] ? 'true' : 'false';
      })
      .replace(/\/\/.*$/, '');
    if (!/^[\s()!|&truefals]*$/.test(js)) throw new Error(`unsupported #if expression: ${expr}`);
    return Function(`return (${js});`)();
  };
  let buf = '';
  let bufLine = 0;
  let endLine = startLine;
  for (let i = startLine; i < lines.length; i++) {
    const rawLine = lines[i];
    if (rawLine === '}') { endLine = i + 1; break; }
    const t = rawLine.trim();
    const dir = t.match(/^#\s*(if|elif|else|endif)\b(.*)$/);
    if (dir) {
      const [, kw, rest] = dir;
      if (kw === 'if') { const v = evalCond(rest); stack.push({ active: v, taken: v }); }
      else if (kw === 'elif') { const top = stack.at(-1); const v = !top.taken && evalCond(rest); top.active = v; top.taken ||= v; }
      else if (kw === 'else') { const top = stack.at(-1); top.active = !top.taken; top.taken = true; }
      else stack.pop();
      continue;
    }
    if (!active()) continue;
    const code = rawLine.replace(/\/\/.*$/, '').trim();
    if (!code) continue;
    if (code.startsWith('if (') || code === '{' || code === '}') continue;
    if (!buf) bufLine = i + 1;
    buf += ' ' + code;
    if (!code.endsWith(';')) continue;
    const stmt = buf.trim();
    buf = '';
    let m;
    if ((m = stmt.match(/^(?:const )?CodecSet (\w+)\s*\{([^}]*)\};$/))) {
      sets[m[1]] = new Set(m[2].split(',').map((s) => s.trim()).filter(Boolean));
    } else if ((m = stmt.match(/^(?:const )?CodecSet (\w+)\((\w+)\);$/))) {
      sets[m[1]] = new Set(sets[m[2]]);
    } else if ((m = stmt.match(/^(?:const )?CodecSet (\w+);$/))) {
      sets[m[1]] = new Set();
    } else if ((m = stmt.match(/^(\w+)\.emplace\((\w+)\);$/))) {
      sets[m[1]].add(m[2]);
    } else if ((m = stmt.match(/^(\w+)\.insert\((\w+)\.begin\(\),\s*(\w+)\.end\(\)\);$/))) {
      for (const c of sets[m[2]]) sets[m[1]].add(c);
    } else if ((m = stmt.match(/^AddContainerWithCodecs\("([^"]+)",\s*(\w+)\);$/))) {
      containers[m[1]] = { codecs: [...sets[m[2]]].sort(), line: bufLine };
    } else if (/^(DCHECK|NOTREACHED)/.test(stmt)) {
      // assertions only
    } else {
      throw new Error(`unparsed statement at line ${bufLine}: ${stmt}`);
    }
  }
  return { containers, lines: `${startLine}-${endLine}` };
}

// GN default for a declare_args() value, as written (no evaluation), with its line.
export function gnDefault(text, name) {
  const re = new RegExp(`^\\s*${name}\\s*=\\s*([\\s\\S]*?)(?=\\n\\s*\\n|\\n\\s*#|\\n\\s*\\w+\\s*=|\\n\\})`, 'm');
  const m = text.match(re);
  if (!m) throw new Error(`gn arg not found: ${name}`);
  const line = text.slice(0, m.index).split('\n').length + (text.slice(m.index).match(/^\n*/)[0].length);
  return { expr: m[1].replace(/\s+/g, ' ').trim(), line };
}

export function constString(text, name) {
  const re = new RegExp(`${name}\\[\\]\\s*=\\s*\\n?\\s*"([^"]*)"`);
  const m = text.match(re);
  if (!m) throw new Error(`constant not found: ${name}`);
  return { value: m[1], line: text.slice(0, m.index).split('\n').length };
}

// ---------- Gecko extraction ----------
// Static pref default (first value line after "- name: <pref>"), with any preprocessor lines in between.
export function staticPref(text, name) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  if (start < 0) throw new Error(`pref not found: ${name}`);
  const values = [];
  let end = start;
  for (let i = start + 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t.startsWith('- name:')) break;
    end = i;
    if (t.startsWith('value:')) values.push(t.slice(6).trim());
    else if (/^#\s*(if|ifdef|ifndef|elif|else|endif)/.test(t)) values.push(t);
    if (t.startsWith('mirror:')) break;
  }
  return { name, value: values.length === 1 ? values[0] : values.join(' '), lines: `${start + 1}-${end + 1}` };
}

export function mimeConstants(text, names) {
  const out = {};
  for (const n of names) {
    const m = text.match(new RegExp(`#define ${n} "([^"]+)"`));
    if (!m) throw new Error(`mime constant not found ${n}`);
    out[n] = { value: m[1], line: text.slice(0, m.index).split('\n').length };
  }
  return out;
}

// All string literals passed to EqualsLiteral / MEDIAMIMETYPE inside a function body.
export function literalsIn(text, signatureNeedle, kind) {
  const range = fnRange(text, signatureNeedle);
  const [a, b] = range.split('-').map(Number);
  const body = text.split('\n').slice(a - 1, b).join('\n');
  const re = kind === 'mime' ? /MEDIAMIMETYPE\("([^"]+)"\)/g : /EqualsLiteral\(\s*"([^"]*)"\s*\)/g;
  return { values: [...new Set([...body.matchAll(re)].map((m) => m[1]))], lines: range };
}
