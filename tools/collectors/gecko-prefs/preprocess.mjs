// Line-level model of Mozilla's preprocessor.py as used by StaticPrefList.yaml, all.js and firefox.js.
// For every source line it gives the stack of conditions in force (as written in the source) and, for a
// set of assumed build configurations ("targets"), whether the line is active and which #define values hold.

const DIRECTIVE = /^#(ifdef|ifndef|if|elif|else|endif|define|undef|filter|unfilter|include|includesubst|expand|literal|error)\b\s*(.*)$/;

// ---- #if expression evaluation: defined(X), !, &&, ||, parentheses, X, X == Y, X != Y ----
function tokenizeExpr(s) {
  const toks = [];
  const re = /\s*(defined|\(|\)|!=|==|&&|\|\||!|[A-Za-z_][A-Za-z0-9_]*|\d+)/y;
  let m;
  while ((m = re.exec(s))) toks.push(m[1]);
  if (re.lastIndex < s.replace(/\s+$/, '').length && toks.length === 0) throw new Error(`cannot parse #if expression: ${s}`);
  return toks;
}

export function evalExpr(expr, defs) {
  const toks = tokenizeExpr(expr);
  let i = 0;
  const peek = () => toks[i];
  const next = () => toks[i++];
  const value = (name) => (name in defs ? defs[name] : undefined);
  function primary() {
    const t = next();
    if (t === '!') return !primary();
    if (t === '(') { const v = or(); next(); return v; }
    if (t === 'defined') {
      const paren = peek() === '(';
      if (paren) next();
      const n = next();
      if (paren) next();
      return n in defs;
    }
    // identifier or number, possibly compared
    let left = /^\d+$/.test(t) ? t : value(t) ?? (/^[a-z]/.test(t) ? t : undefined);
    if (peek() === '==' || peek() === '!=') {
      const op = next();
      const r = next();
      const right = /^\d+$/.test(r) ? r : value(r) ?? r;
      return op === '==' ? String(left) === String(right) : String(left) !== String(right);
    }
    return left !== undefined && left !== '' && left !== '0' && left !== 0 && left !== false;
  }
  function and() { let v = primary(); while (peek() === '&&') { next(); const r = primary(); v = v && r; } return v; }
  function or() { let v = and(); while (peek() === '||') { next(); const r = and(); v = v || r; } return v; }
  return or();
}

/**
 * @param {string} text
 * @param {Record<string, Record<string,string|true>>} targets  target name -> initial defines
 * @returns {{ lines: { n: number, text: string, directive: boolean, conditions: string[], active: Record<string, boolean> }[], defines: Record<string, Record<string,string>> }}
 *   `defines` is the final #define table per target (only meaningful for top-of-file defines that are not redefined).
 */
export function preprocess(text, targets) {
  const names = Object.keys(targets);
  const defs = Object.fromEntries(names.map((t) => [t, { ...targets[t] }]));
  // stack frames: { label, taken: {t: bool}, active: {t: bool}, parentActive: {t: bool} }
  const stack = [];
  const isActive = (t) => stack.every((f) => f.active[t]);
  const out = [];
  const src = text.split(/\r?\n/);
  for (let idx = 0; idx < src.length; idx++) {
    const line = src[idx];
    const m = DIRECTIVE.exec(line);
    if (m) {
      const [, kind, rest0] = m;
      const rest = rest0.replace(/\s+$/, '');
      if (kind === 'ifdef' || kind === 'ifndef' || kind === 'if') {
        const label = kind === 'if' ? rest : kind === 'ifdef' ? `defined(${rest})` : `!defined(${rest})`;
        const frame = { labels: [label], history: [label], taken: {}, active: {} };
        for (const t of names) {
          const v = kind === 'if' ? evalExpr(rest, defs[t]) : kind === 'ifdef' ? rest in defs[t] : !(rest in defs[t]);
          frame.active[t] = v; frame.taken[t] = v;
        }
        stack.push(frame);
      } else if (kind === 'elif') {
        const f = stack.at(-1);
        f.labels = [`${f.history.map((h) => `!(${h})`).join(' && ')} && (${rest})`];
        f.history.push(rest);
        for (const t of names) { const v = !f.taken[t] && evalExpr(rest, defs[t]); f.active[t] = v; f.taken[t] = f.taken[t] || v; }
      } else if (kind === 'else') {
        const f = stack.at(-1);
        const neg = (h) => (/^!defined\(\w+\)$/.test(h) ? h.slice(1) : /^defined\(\w+\)$/.test(h) ? `!${h}` : `!(${h})`);
        f.labels = [f.history.map(neg).join(' && ')];
        for (const t of names) { f.active[t] = !f.taken[t]; f.taken[t] = true; }
      } else if (kind === 'endif') {
        stack.pop();
      } else if (kind === 'define') {
        const dm = /^(\w+)\s*(.*)$/.exec(rest);
        if (dm) for (const t of names) if (isActive(t)) defs[t][dm[1]] = dm[2] === '' ? '1' : dm[2].trim();
      } else if (kind === 'undef') {
        for (const t of names) if (isActive(t)) delete defs[t][rest];
      }
      out.push({ n: idx + 1, text: line, directive: true, conditions: stack.map((f) => f.labels[0]), active: Object.fromEntries(names.map((t) => [t, isActive(t)])) });
      continue;
    }
    out.push({ n: idx + 1, text: line, directive: false, conditions: stack.map((f) => f.labels[0]), active: Object.fromEntries(names.map((t) => [t, isActive(t)])) });
  }
  if (stack.length) throw new Error(`unbalanced #if: ${stack.length} open`);
  return { lines: out, defines: defs };
}

/** Replace @NAME@ with its define in the target (preprocessor.py substitution filter). */
export function substitute(s, defs) {
  return s.replace(/@([A-Za-z_][A-Za-z0-9_]*)@/g, (all, n) => (n in defs ? defs[n] : all));
}
