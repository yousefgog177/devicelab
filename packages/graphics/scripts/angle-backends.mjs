// angle-backends: extracts the feature conditions of ANGLE's Vulkan (vk_renderer.cpp Renderer::initFeatures) and GL
// (renderergl_utils.cpp InitializeFeatures) backends from a local ANGLE checkout at the pinned revision, as a list of
// statements (local bool definitions and ANGLE_FEATURE_CONDITION calls, with the enclosing if/else guards and the
// source line). src/angle-backends.ts evaluates them for a profile GPU. Read only; nothing in the checkout is written.
//
// Checkout path: $ANGLE_CHECKOUT, default C:/src/chromium/src/third_party/angle. When it is missing, the committed
// src/generated/angle-backends.ts is kept (builds work without the checkout).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const ANGLE_CHECKOUT = process.env.ANGLE_CHECKOUT ?? 'C:/src/chromium/src/third_party/angle';

const FILES = {
  vkRenderer: 'src/libANGLE/renderer/vulkan/vk_renderer.cpp',
  vkFeatures: 'include/platform/autogen/FeaturesVk_autogen.h',
  glUtils: 'src/libANGLE/renderer/gl/renderergl_utils.cpp',
  glFeatures: 'include/platform/autogen/FeaturesGL_autogen.h',
};

export const angleCheckoutAvailable = () => Object.values(FILES).every((f) => existsSync(path.join(ANGLE_CHECKOUT, f)));

const readFile = (rel) => readFileSync(path.join(ANGLE_CHECKOUT, rel), 'utf8').replace(/\r\n/g, '\n');
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** Replaces comments and string literals' contents with spaces, keeping newlines (so offsets map to lines). */
function stripComments(src) {
  let out = '';
  for (let i = 0; i < src.length; ) {
    if (src.startsWith('//', i)) {
      while (i < src.length && src[i] !== '\n') {
        out += ' ';
        i++;
      }
    } else if (src.startsWith('/*', i)) {
      const end = src.indexOf('*/', i + 2) + 2;
      for (; i < end; i++) out += src[i] === '\n' ? '\n' : ' ';
    } else if (src[i] === '"') {
      out += '"';
      i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\') {
          out += '  ';
          i += 2;
          continue;
        }
        out += src[i] === '\n' ? '\n' : ' ';
        i++;
      }
      out += '"';
      i++;
    } else out += src[i++];
  }
  return out;
}

const norm = (s) => s.replace(/\s+/g, ' ').trim();

/** Balanced (...) starting at text[i] === '('; returns [inner, indexAfter]. */
function parens(text, i) {
  let depth = 0;
  for (let j = i; j < text.length; j++) {
    if (text[j] === '(') depth++;
    else if (text[j] === ')' && --depth === 0) return [text.slice(i + 1, j), j + 1];
  }
  throw new Error('angle-backends: unbalanced parentheses');
}

/**
 * Statements of the function whose signature starts with `signature`. `macroTarget` is the first argument of
 * ANGLE_FEATURE_CONDITION (`&mFeatures` / `features`).
 */
/**
 * Blanks preprocessor lines and returns, per 1-based line, the enclosing #if / #ifdef / #else conditions (as guard
 * texts `#defined(X) || ...`, `#!(...)` for #else).
 */
function preprocessorGuards(clean) {
  const lines = clean.split('\n');
  const stack = [];
  const at = [[]];
  const out = lines.map((l) => {
    const m = l.match(/^\s*#\s*(if|ifdef|ifndef|else|elif|endif)\b(.*)$/);
    if (m) {
      const c = norm(m[2]);
      if (m[1] === 'if') stack.push(`#${c}`);
      else if (m[1] === 'ifdef') stack.push(`#defined(${c})`);
      else if (m[1] === 'ifndef') stack.push(`#!defined(${c})`);
      else if (m[1] === 'else') stack.push(`#!(${(stack.pop() ?? '#?').slice(1)})`);
      else if (m[1] === 'elif') stack.push(`#!(${(stack.pop() ?? '#?').slice(1)}) && (${c})`);
      else stack.pop();
      at.push([...stack]);
      return ' '.repeat(l.length);
    }
    at.push([...stack]);
    return l;
  });
  return { text: out.join('\n'), at };
}

function extract(src, signature, macroTarget) {
  const pp = preprocessorGuards(stripComments(src));
  const clean = pp.text;
  const start = clean.indexOf(signature);
  if (start < 0) throw new Error(`angle-backends: ${signature} not found; re-port src/angle-backends.ts`);
  const open = clean.indexOf('{', start);
  const lineAt = (off) => clean.slice(0, off).split('\n').length;
  const statements = [];
  const guards = []; // stack of guard texts ('' for opaque blocks)
  let lastPopped = null;
  let i = open + 1;
  let depth = 1;
  const ws = () => {
    while (i < clean.length && /\s/.test(clean[i])) i++;
  };
  while (depth > 0) {
    ws();
    if (clean[i] === '}') {
      lastPopped = guards.pop() ?? null;
      depth--;
      i++;
      continue;
    }
    const rest = clean.slice(i, i + 12);
    if (/^if\s*\(/.test(rest) || /^else\b/.test(rest)) {
      let guard;
      if (/^else\b/.test(rest)) {
        i += 4;
        ws();
        const prev = lastPopped ?? '?';
        if (/^if\s*\(/.test(clean.slice(i, i + 6))) {
          i = clean.indexOf('(', i);
          const [c, after] = parens(clean, i);
          i = after;
          guard = `!(${prev}) && (${norm(c)})`;
        } else guard = `!(${prev})`;
      } else {
        i = clean.indexOf('(', i);
        const [c, after] = parens(clean, i);
        i = after;
        guard = norm(c);
      }
      ws();
      if (clean[i] !== '{') throw new Error(`angle-backends: braceless if at line ${lineAt(i)}`);
      guards.push(guard);
      depth++;
      i++;
      continue;
    }
    // A plain statement up to ';' at paren / brace depth 0, or an opaque block (for / while / switch / lambda body).
    const s0 = i;
    let p = 0;
    let b = 0;
    for (; i < clean.length; i++) {
      const ch = clean[i];
      if (ch === '(') p++;
      else if (ch === ')') p--;
      else if (ch === '{') {
        if (p === 0 && b === 0 && /^(for|while|switch|do)\b/.test(clean.slice(s0, i).trim())) break;
        b++;
      } else if (ch === '}') b--;
      else if (ch === ';' && p === 0 && b === 0) break;
    }
    if (clean[i] === '{') {
      guards.push(`<${norm(clean.slice(s0, i))}>`);
      depth++;
      i++;
      continue;
    }
    const text = norm(clean.slice(s0, i));
    i++;
    const line = lineAt(s0);
    const all = [...(pp.at[line] ?? []), ...guards];
    const g = all.length ? { guards: all } : {};
    const fc = text.match(/^ANGLE_FEATURE_CONDITION\s*\(\s*([^,]+),\s*(\w+)\s*,\s*([\s\S]*)\)$/);
    if (fc) {
      if (fc[1].trim() !== macroTarget) continue;
      statements.push({ kind: 'feature', name: fc[2], expr: norm(fc[3]), line, ...g });
      continue;
    }
    const def = text.match(/^(?:const\s+)?bool\s+(\w+)\s*=\s*([\s\S]*)$/);
    if (def) {
      statements.push({ kind: 'def', name: def[1], expr: norm(def[2]), line, ...g });
      continue;
    }
    const assign = text.match(/^(\w+)\s*=\s*([\s\S]*)$/);
    if (assign && statements.some((s) => s.kind === 'def' && s.name === assign[1]))
      statements.push({ kind: 'def', name: assign[1], expr: norm(assign[2]), line, ...g });
  }
  return { functionLine: lineAt(start), statements };
}

const featureNames = (h) => [...h.matchAll(/FeatureInfo (\w+) = \{\s*"(\w+)"/g)].map((m) => m[2]).sort();

export function angleBackends(revision) {
  const vk = readFile(FILES.vkRenderer);
  const gl = readFile(FILES.glUtils);
  const vkH = readFile(FILES.vkFeatures);
  const glH = readFile(FILES.glFeatures);
  const vulkan = extract(vk, 'void Renderer::initFeatures(', '&mFeatures');
  const opengl = extract(
    gl,
    'void InitializeFeatures(const FunctionsGL *functions, angle::FeaturesGL *features)',
    'features',
  );
  if (vulkan.statements.filter((s) => s.kind === 'feature').length < 100)
    throw new Error('angle-backends: too few Vulkan feature conditions; re-port');
  if (opengl.statements.filter((s) => s.kind === 'feature').length < 50)
    throw new Error('angle-backends: too few GL feature conditions; re-port');
  return {
    revision,
    vulkan: { file: FILES.vkRenderer, sha256: sha256(vk), ...vulkan, featureNames: featureNames(vkH) },
    gl: { file: FILES.glUtils, sha256: sha256(gl), ...opengl, featureNames: featureNames(glH) },
  };
}
