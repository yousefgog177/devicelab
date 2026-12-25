// Static extractors for automation-framework launcher sources (TypeScript, C++ and Firefox pref files).
// They read source text only; nothing is executed.

const lineStarts = (src) => {
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
  return starts;
};
const lineOf = (starts, idx) => {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= idx) lo = mid; else hi = mid - 1;
  }
  return lo + 1;
};

// Returns the index just after the bracket that closes the one at `open`.
function matchBracket(src, open) {
  const pairs = { '{': '}', '[': ']', '(': ')' };
  const stack = [];
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2) + 1; continue; }
    if (c === "'" || c === '"' || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
      continue;
    }
    if (pairs[c]) stack.push(pairs[c]);
    else if (c === '}' || c === ']' || c === ')') {
      stack.pop();
      if (stack.length === 0) return i + 1;
    }
  }
  throw new Error('unbalanced block');
}

// Finds the block opened by the last character of the first match of `re`.
export function block(src, re) {
  const m = re.exec(src);
  if (!m) return null;
  const open = m.index + m[0].length - 1;
  const end = matchBracket(src, open);
  const starts = lineStarts(src);
  const first = lineOf(starts, m.index);
  const text = src.slice(m.index, end);
  return { first, lines: text.split('\n') };
}

const indent = (l) => l.match(/^\s*/)[0].length;
const isComment = (l) => /^\s*\/\//.test(l);

function precedingComment(lines, i) {
  const out = [];
  for (let j = i - 1; j >= 0 && isComment(lines[j]); j--) out.unshift(lines[j].replace(/^\s*\/\/\s?/, '').trim());
  const trailing = lines[i].match(/\/\/\s?(.*)$/);
  if (trailing && !/['"`][^'"`]*\/\/[^'"`]*['"`]/.test(lines[i])) out.push(trailing[1].trim());
  return out.join(' ').trim() || null;
}

function conditionOf(lines, i) {
  const conds = [];
  const line = lines[i];
  if (/\?\s*['"`[]/.test(line) && / : /.test(line)) conds.push(line.trim().replace(/,$/, ''));
  let ind = indent(line);
  let allowEqual = false;
  for (let j = i - 1; j > 0; j--) {
    const l = lines[j];
    if (!l.trim() || isComment(l)) continue;
    const t = l.trim();
    // A multi-line condition closes with `) {` at the opener's indentation: look for that opener.
    if (indent(l) < ind && /^\)\s*\{?$/.test(t)) { ind = indent(l); allowEqual = true; continue; }
    if (indent(l) < ind || (allowEqual && indent(l) === ind)) {
      allowEqual = false;
      if (/^(\}\s*)?(else\b|if\s*\(|case\b|switch\s*\()/.test(t) || /\?\s*\[\]\s*:\s*\[/.test(t)) {
        // an `else` branch: record the matching `if` line too
        if (/^\}?\s*else\b/.test(t) && !/else if/.test(t)) {
          for (let k = j - 1; k > 0; k--) {
            if (indent(lines[k]) === indent(l) && /^\s*if\s*\(/.test(lines[k])) { conds.push('else of: ' + lines[k].trim()); break; }
          }
        } else if (/\($/.test(t)) {
          // multi-line condition: join the lines up to the closing `) {`
          const parts = [t];
          for (let k = j + 1; k < lines.length && !/^\s*\)\s*\{?$/.test(lines[k]); k++) parts.push(lines[k].trim());
          conds.push(parts.join(' ') + ')');
        } else conds.push(t);
      }
      ind = indent(l);
    }
  }
  return conds.length ? conds.reverse().join(' && ') : null;
}

const SKIP = /startsWith|\.find\(|includes\(|throw |getFeatures|removeMatchingFlags|\.some\(|\.every\(|findIndex|indexOf|assert\(|=== '-|Error\(/;

// Extracts command-line switch literals ('--x', '-x', `--x=${y}`) from a block.
export function switchLiterals(blk, { exclude = [] } = {}) {
  if (!blk) return [];
  const out = [];
  blk.lines.forEach((line, i) => {
    if (isComment(line) || SKIP.test(line)) return;
    const re = /(?:'(-{1,2}[A-Za-z][^']*)'|`(-{1,2}[A-Za-z][^`]*)`)(\s*\+\s*(\w+))?/g;
    let m;
    while ((m = re.exec(line))) {
      const lit = m[1] ?? m[2];
      const eq = lit.indexOf('=');
      const name = eq === -1 ? lit : lit.slice(0, eq);
      if (exclude.includes(name)) continue;
      let value = eq === -1 ? null : lit.slice(eq + 1);
      if (m[4]) value = `<${m[4]}>`;
      if (value !== null) value = value.replace(/\$\{([^}]*)\}/g, '<$1>');
      if (value === '') value = null;
      out.push({ name, value, line: blk.first + i, comment: precedingComment(blk.lines, i), condition: conditionOf(blk.lines, i) });
    }
  });
  return out;
}

// Extracts feature-name literals from an array block (e.g. disabledFeatures).
export function featureLiterals(blk) {
  if (!blk) return [];
  const out = [];
  blk.lines.forEach((line, i) => {
    if (i === 0 || isComment(line)) return;
    const re = /'([A-Za-z][A-Za-z0-9_]+)'/g;
    let m;
    while ((m = re.exec(line))) out.push({ name: m[1], line: blk.first + i, comment: precedingComment(blk.lines, i), condition: conditionOf(blk.lines, i) });
  });
  return out;
}

// C++ array of switch strings (chromedriver), resolving `ns::kConst` through a constant map.
export function cppSwitchArray(src, arrayName, constants) {
  const blk = block(src, new RegExp(`${arrayName}\\[\\] = \\{`));
  if (!blk) return [];
  const out = [];
  blk.lines.forEach((line, i) => {
    if (i === 0 || isComment(line)) return;
    for (const m of line.matchAll(/"([a-z0-9-]+)(?:=([^"]*))?"|\b\w+::(k\w+)/g)) {
      let name, value = null;
      if (m[1]) { name = '--' + m[1]; value = m[2] ?? null; }
      else { const s = constants[m[3]]; if (!s) continue; name = '--' + s; }
      out.push({ name, value, line: blk.first + i, comment: precedingComment(blk.lines, i), condition: null });
    }
  });
  return out;
}

// Firefox prefs from a .cfg/.js file: pref("name", value);
export function cfgPrefs(src) {
  const out = [];
  let comment = [];
  let lastWasComment = false;
  src.split('\n').forEach((line, i) => {
    const t = line.trim();
    if (!t) { comment = []; lastWasComment = false; return; }
    if (t.startsWith('//')) {
      if (!lastWasComment) comment = [];
      comment.push(t.replace(/^\/\/\s?/, ''));
      lastWasComment = true;
      return;
    }
    lastWasComment = false;
    const m = t.match(/^(pref|lockPref|defaultPref|user_pref)\(\s*"([^"]+)"\s*,\s*(.+?)\s*\);/);
    if (m) out.push({ name: m[2], value: m[3], fn: m[1], line: i + 1, comment: comment.join(' ').trim() || null });
  });
  return out;
}

// Prefs from a TS object literal block: 'name': value,
export function objectPrefs(blk) {
  if (!blk) return [];
  const out = [];
  let comment = [];
  let lastWasComment = false;
  for (let i = 1; i < blk.lines.length; i++) {
    const t = blk.lines[i].trim();
    if (!t) { comment = []; lastWasComment = false; continue; }
    if (t.startsWith('//')) {
      if (!lastWasComment) comment = [];
      comment.push(t.replace(/^\/\/\s?/, ''));
      lastWasComment = true;
      continue;
    }
    lastWasComment = false;
    const m = t.match(/^'([^']+)':\s*(.*)$/);
    if (!m) continue;
    let value = m[2];
    if (!value) value = (blk.lines[++i] || '').trim();
    value = value.replace(/,$/, '');
    out.push({ name: m[1], value, line: blk.first + (m[2] ? i : i - 1), comment: comment.join(' ').trim() || null });
  }
  return out;
}

// Environment variables set in an object literal: 'NAME': 'value',
export function envVars(blk) {
  if (!blk) return [];
  const out = [];
  blk.lines.forEach((line, i) => {
    const m = line.match(/^\s*'([A-Z][A-Z0-9_]+)':\s*'([^']*)'/);
    if (m) out.push({ name: m[1], value: m[2], line: blk.first + i, comment: precedingComment(blk.lines, i), condition: null });
  });
  return out;
}

// `const kFoo[] = "foo";` / `inline constexpr char kFoo[] = "foo";` with the comment block above.
export function cppSwitchDefs(src) {
  const lines = src.split('\n');
  const out = {};
  lines.forEach((line, i) => {
    const m = line.match(/char\s+(k\w+)\[\]\s*=\s*(?:"([^"]*)")?/);
    if (!m) return;
    let value = m[2];
    let j = i;
    if (value === undefined) { const n = (lines[i + 1] || '').match(/^\s*"([^"]*)"/); if (!n) return; value = n[1]; j = i + 1; }
    const comment = [];
    for (let k = i - 1; k >= 0 && isComment(lines[k]); k--) comment.unshift(lines[k].replace(/^\s*\/\/\s?/, '').trim());
    out[value] = { constant: m[1], line: i + 1, description: comment.join(' ').trim() || null, endLine: j + 1 };
  });
  return out;
}
