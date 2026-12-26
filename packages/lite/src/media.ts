/**
 * Media query evaluation against a profile (Media Queries Level 4 syntax, the features Chromium, Firefox and Safari
 * expose to `matchMedia()`). Pure: no DOM.
 *
 * Evaluation uses three-valued logic as the spec requires: an unknown feature or value is `unknown`, `not unknown` is
 * still `unknown`, and a query whose result is `unknown` does not match. A query that does not parse is `not all`; the
 * other queries of the list still count.
 *
 * Not covered (L2, with the style engine): `@media` rules in style sheets, `calc()` in values, `ex`/`ch`/`cap` units
 * (they need font metrics), and the exact serialisation of `MediaQueryList.media` (it is normalised, not re-serialised
 * from a parsed tree as CSSOM specifies).
 */
import type { ColorGamut } from '@devicelab/schema';

export interface MediaEnvironment {
  /** Browser engine family; decides which features exist (Chromium does not expose `inverted-colors`). */
  family: 'chromium' | 'gecko' | 'webkit';
  /** Layout viewport in CSS px (`width`, `height`, `orientation`, `aspect-ratio`). */
  viewport: { width: number; height: number };
  /** Screen in CSS px (`device-width`, `device-height`, `device-aspect-ratio`). */
  screen: { width: number; height: number };
  /** `resolution` and `-webkit-device-pixel-ratio`. */
  devicePixelRatio: number;
  /** Bits per pixel; `color` is bits per component (colorDepth / 3, rounded down). */
  colorDepth: number;
  gamut: ColorGamut;
  hdr: boolean;
  /** Initial font size in px, for `em` and `rem`. */
  fontSize: number;
  colorScheme: 'light' | 'dark';
  reducedMotion: boolean;
  reducedTransparency: boolean;
  contrast: 'no-preference' | 'more' | 'less' | 'custom';
  forcedColors: 'none' | 'active';
  invertedColors: boolean;
  /** Primary pointing device. */
  pointer: 'fine' | 'coarse' | 'none';
  hover: boolean;
  /** Touch points (0 without touch); a touch screen adds `coarse` / `none` to `any-pointer` / `any-hover`. */
  touchPoints: number;
}

type Tri = boolean | undefined;

const and3 = (a: Tri, b: Tri): Tri =>
  a === false || b === false ? false : a === undefined || b === undefined ? undefined : true;
const or3 = (a: Tri, b: Tri): Tri =>
  a === true || b === true ? true : a === undefined || b === undefined ? undefined : false;
const not3 = (a: Tri): Tri => (a === undefined ? undefined : !a);

// ---------------------------------------------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------------------------------------------

type Token =
  | { t: 'ident'; v: string }
  | { t: 'num'; v: number; unit: string }
  | { t: '(' }
  | { t: ')' }
  | { t: ':' }
  | { t: ',' }
  | { t: '/' }
  | { t: 'op'; v: '<' | '<=' | '>' | '>=' | '=' }
  | { t: 'other'; v: string };

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i] as string;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? src.length : end + 2;
      continue;
    }
    if (c === '(' || c === ')' || c === ':' || c === ',' || c === '/') {
      out.push({ t: c });
      i++;
      continue;
    }
    if (c === '<' || c === '>') {
      if (src[i + 1] === '=') {
        out.push({ t: 'op', v: `${c}=` as '<=' | '>=' });
        i += 2;
      } else {
        out.push({ t: 'op', v: c });
        i++;
      }
      continue;
    }
    if (c === '=') {
      out.push({ t: 'op', v: '=' });
      i++;
      continue;
    }
    const num = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(src.slice(i));
    if (num) {
      i += num[0].length;
      const unit = /^(%|[a-z_-][a-z0-9_-]*)/i.exec(src.slice(i));
      if (unit) i += unit[0].length;
      out.push({ t: 'num', v: Number(num[0]), unit: unit ? unit[0].toLowerCase() : '' });
      continue;
    }
    const id = /^-?[a-z_][a-z0-9_-]*|^--[a-z0-9_-]*/i.exec(src.slice(i));
    if (id) {
      i += id[0].length;
      out.push({ t: 'ident', v: id[0].toLowerCase() });
      continue;
    }
    out.push({ t: 'other', v: c });
    i++;
  }
  return out;
}

/** Splits a media query list at top-level commas. */
function splitList(tokens: Token[]): Token[][] {
  const parts: Token[][] = [[]];
  let depth = 0;
  for (const tok of tokens) {
    if (tok.t === '(') depth++;
    if (tok.t === ')') depth--;
    if (tok.t === ',' && depth === 0) parts.push([]);
    else (parts[parts.length - 1] as Token[]).push(tok);
  }
  return parts;
}

// ---------------------------------------------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------------------------------------------

type Value = { kind: 'number'; v: number } | { kind: 'ident'; v: string } | { kind: 'ratio'; v: number };

class ParseError extends Error {}

const RANGE_FEATURES = new Set([
  'width',
  'height',
  'device-width',
  'device-height',
  'aspect-ratio',
  'device-aspect-ratio',
  'resolution',
  'color',
  'color-index',
  'monochrome',
  '-webkit-device-pixel-ratio',
]);

function lengthPx(n: number, unit: string, env: MediaEnvironment): number | undefined {
  switch (unit) {
    case 'px':
      return n;
    case '':
      return n === 0 ? 0 : undefined;
    case 'em':
    case 'rem':
      return n * env.fontSize;
    case 'in':
      return n * 96;
    case 'cm':
      return (n * 96) / 2.54;
    case 'mm':
      return (n * 96) / 25.4;
    case 'q':
      return (n * 96) / 101.6;
    case 'pt':
      return (n * 96) / 72;
    case 'pc':
      return n * 16;
    case 'vw':
      return (n * env.viewport.width) / 100;
    case 'vh':
      return (n * env.viewport.height) / 100;
    case 'vmin':
      return (n * Math.min(env.viewport.width, env.viewport.height)) / 100;
    case 'vmax':
      return (n * Math.max(env.viewport.width, env.viewport.height)) / 100;
    default:
      return undefined;
  }
}

function resolutionDppx(n: number, unit: string): number | undefined {
  switch (unit) {
    case 'dppx':
    case 'x':
      return n;
    case 'dpi':
      return n / 96;
    case 'dpcm':
      return (n * 2.54) / 96;
    default:
      return undefined;
  }
}

/** The feature's value in the environment, or undefined when the engine does not expose the feature. */
function featureValue(name: string, env: MediaEnvironment): Value | undefined {
  const num = (v: number): Value => ({ kind: 'number', v });
  const id = (v: string): Value => ({ kind: 'ident', v });
  switch (name) {
    case 'width':
      return num(env.viewport.width);
    case 'height':
      return num(env.viewport.height);
    case 'device-width':
      return num(env.screen.width);
    case 'device-height':
      return num(env.screen.height);
    case 'aspect-ratio':
      return { kind: 'ratio', v: env.viewport.width / env.viewport.height };
    case 'device-aspect-ratio':
      return { kind: 'ratio', v: env.screen.width / env.screen.height };
    case 'orientation':
      return id(env.viewport.height >= env.viewport.width ? 'portrait' : 'landscape');
    case 'resolution':
      return num(env.devicePixelRatio);
    case '-webkit-device-pixel-ratio':
      return num(env.devicePixelRatio);
    case 'color':
      return num(Math.floor(env.colorDepth / 3));
    case 'color-index':
    case 'monochrome':
    case 'grid':
      return num(0);
    case 'color-gamut':
      return id(env.gamut);
    case 'dynamic-range':
    case 'video-dynamic-range':
      return id(env.hdr ? 'high' : 'standard');
    case 'prefers-color-scheme':
      return id(env.colorScheme);
    case 'prefers-reduced-motion':
      return id(env.reducedMotion ? 'reduce' : 'no-preference');
    case 'prefers-reduced-transparency':
      return env.family === 'chromium' ? id(env.reducedTransparency ? 'reduce' : 'no-preference') : undefined;
    case 'prefers-contrast':
      return id(env.contrast);
    case 'forced-colors':
      return id(env.forcedColors);
    case 'inverted-colors':
      // Chromium does not expose inverted-colors (the full-mode plan says the same for Chromium 159).
      return env.family === 'chromium' ? undefined : id(env.invertedColors ? 'inverted' : 'none');
    case 'pointer':
      return id(env.pointer);
    case 'hover':
      return id(env.hover ? 'hover' : 'none');
    case 'any-pointer':
      return id(env.pointer);
    case 'any-hover':
      return id(env.hover ? 'hover' : 'none');
    case 'update':
      return id('fast');
    case 'overflow-block':
    case 'overflow-inline':
      return id('scroll');
    case 'display-mode':
      return id('browser');
    case 'scan':
      // Only meaningful for tv media; screen media never matches (Chromium MediaQueryEvaluator).
      return id('');
    default:
      return undefined;
  }
}

/** Values `any-pointer` / `any-hover` match: the primary device plus a touch screen when there is one. */
function anyValues(name: string, env: MediaEnvironment): string[] | undefined {
  if (name === 'any-pointer') {
    const set = new Set<string>();
    if (env.pointer !== 'none') set.add(env.pointer);
    if (env.touchPoints > 0) set.add('coarse');
    return set.size ? [...set] : ['none'];
  }
  if (name === 'any-hover') {
    const set = new Set<string>();
    if (env.hover) set.add('hover');
    if (env.touchPoints > 0 || !env.hover) set.add('none');
    return [...set];
  }
  return undefined;
}

const GAMUT_RANK: Record<string, number> = { srgb: 1, p3: 2, rec2020: 3 };

/** Boolean context: true unless the value is zero, `none` or the feature's "off" keyword. */
function booleanContext(name: string, env: MediaEnvironment): Tri {
  if (name === 'any-pointer' || name === 'any-hover') {
    const vals = anyValues(name, env) ?? [];
    return vals.some((v) => v !== 'none');
  }
  const v = featureValue(name, env);
  if (!v) return undefined;
  if (v.kind === 'number' || v.kind === 'ratio') return v.v !== 0;
  return !['none', 'no-preference', ''].includes(v.v);
}

function compare(a: number, op: '<' | '<=' | '>' | '>=' | '=', b: number): boolean {
  const eps = 1e-9;
  switch (op) {
    case '<':
      return a < b - eps;
    case '<=':
      return a <= b + eps;
    case '>':
      return a > b + eps;
    case '>=':
      return a >= b - eps;
    case '=':
      return Math.abs(a - b) <= eps;
  }
}

/** A value token sequence converted to the feature's unit (px, dppx, ratio or number). */
function numericFor(name: string, tokens: Token[], env: MediaEnvironment): number | undefined {
  const [a, b, c] = tokens;
  if (name === 'aspect-ratio' || name === 'device-aspect-ratio') {
    if (a?.t === 'num' && a.unit === '' && b?.t === '/' && c?.t === 'num' && c.unit === '' && tokens.length === 3) {
      return c.v === 0 ? Number.POSITIVE_INFINITY : a.v / c.v;
    }
    if (a?.t === 'num' && a.unit === '' && tokens.length === 1) return a.v;
    return undefined;
  }
  if (tokens.length !== 1 || !a) return undefined;
  if (name === 'resolution') {
    if (a.t === 'ident' && a.v === 'infinite') return Number.POSITIVE_INFINITY;
    return a.t === 'num' ? resolutionDppx(a.v, a.unit) : undefined;
  }
  if (a.t !== 'num') return undefined;
  if (name === 'width' || name === 'height' || name === 'device-width' || name === 'device-height') {
    return lengthPx(a.v, a.unit, env);
  }
  // color, color-index, monochrome, -webkit-device-pixel-ratio: plain numbers.
  return a.unit === '' ? a.v : undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Parser and evaluator
// ---------------------------------------------------------------------------------------------------------------

class Evaluator {
  private i = 0;
  constructor(
    private readonly tokens: Token[],
    private readonly env: MediaEnvironment,
  ) {}

  private peek(): Token | undefined {
    return this.tokens[this.i];
  }
  private next(): Token | undefined {
    return this.tokens[this.i++];
  }
  private isIdent(v: string): boolean {
    const t = this.peek();
    return t?.t === 'ident' && t.v === v;
  }
  private done(): boolean {
    return this.i >= this.tokens.length;
  }

  /** `<media-query>`; throws ParseError when malformed. */
  query(): Tri {
    if (this.done()) throw new ParseError('empty media query');
    const first = this.peek();
    // `not (…)` / `(…)`: a media condition.
    if (first?.t === '(' || (first?.t === 'ident' && first.v === 'not' && this.tokens[this.i + 1]?.t === '(')) {
      const r = this.condition(true);
      if (!this.done()) throw new ParseError('trailing tokens');
      return r;
    }
    let negate = false;
    if (this.isIdent('not')) {
      negate = true;
      this.next();
    } else if (this.isIdent('only')) {
      this.next();
    }
    const type = this.next();
    if (type?.t !== 'ident' || ['and', 'or', 'not', 'only', 'layer'].includes(type.v)) {
      throw new ParseError('expected a media type');
    }
    let r: Tri = type.v === 'all' || type.v === 'screen';
    if (!this.done()) {
      if (!this.isIdent('and')) throw new ParseError('expected and');
      this.next();
      r = and3(r, this.condition(false));
    }
    if (!this.done()) throw new ParseError('trailing tokens');
    return negate ? not3(r) : r;
  }

  /** `<media-condition>` (or `<media-condition-without-or>` when allowOr is false). */
  private condition(allowOr: boolean): Tri {
    if (this.isIdent('not')) {
      this.next();
      return not3(this.inParens());
    }
    let r = this.inParens();
    let joiner: 'and' | 'or' | undefined;
    while (this.isIdent('and') || this.isIdent('or')) {
      const op = (this.next() as { v: 'and' | 'or' }).v;
      if (op === 'or' && !allowOr) throw new ParseError('or is not allowed here');
      if (joiner && joiner !== op) throw new ParseError('and and or cannot be mixed without parentheses');
      joiner = op;
      const rhs = this.inParens();
      r = op === 'and' ? and3(r, rhs) : or3(r, rhs);
    }
    return r;
  }

  /** `( <media-condition> )`, `( <media-feature> )` or general-enclosed (unknown). */
  private inParens(): Tri {
    const open = this.next();
    if (open?.t !== '(') throw new ParseError('expected (');
    // Find the matching close paren.
    let depth = 1;
    let j = this.i;
    for (; j < this.tokens.length; j++) {
      const t = this.tokens[j] as Token;
      if (t.t === '(') depth++;
      if (t.t === ')' && --depth === 0) break;
    }
    if (depth !== 0) throw new ParseError('unbalanced parentheses');
    const inner = this.tokens.slice(this.i, j);
    this.i = j + 1;
    const head = inner[0];
    if (head?.t === '(' || (head?.t === 'ident' && head.v === 'not' && inner[1]?.t === '(')) {
      const sub = new Evaluator(inner, this.env);
      try {
        const r = sub.condition(true);
        return sub.done() ? r : undefined;
      } catch {
        return undefined; // general-enclosed
      }
    }
    return this.feature(inner);
  }

  /** A media feature in any of its forms; anything else is general-enclosed (unknown). */
  private feature(inner: Token[]): Tri {
    const env = this.env;
    // Plain or prefixed: (name) / (name: value)
    const [first, second] = inner;
    if (first?.t === 'ident' && (inner.length === 1 || second?.t === ':')) {
      let name = first.v;
      if (inner.length === 1) {
        if (name.startsWith('min-') || name.startsWith('max-')) return undefined;
        return booleanContext(name, env);
      }
      const valueTokens = inner.slice(2);
      if (valueTokens.length === 0) return undefined;
      let op: '>=' | '<=' | '=' = '=';
      const webkitRange = /^-webkit-(min|max)-device-pixel-ratio$/.exec(name);
      if (webkitRange) {
        op = webkitRange[1] === 'min' ? '>=' : '<=';
        name = '-webkit-device-pixel-ratio';
      } else if (name.startsWith('min-') || name.startsWith('max-')) {
        const base = name.slice(4);
        if (!RANGE_FEATURES.has(base)) return undefined;
        op = name.startsWith('min-') ? '>=' : '<=';
        name = base;
      }
      if (RANGE_FEATURES.has(name)) {
        const actual = featureValue(name, env);
        const wanted = numericFor(name, valueTokens, env);
        if (!actual || actual.kind === 'ident' || wanted === undefined) return undefined;
        return compare(actual.v, op, wanted);
      }
      if (op !== '=') return undefined;
      const [vt] = valueTokens;
      if (valueTokens.length !== 1 || !vt) return undefined;
      if (name === 'grid') return vt.t === 'num' && vt.unit === '' ? vt.v === 0 : undefined;
      if (vt.t !== 'ident') return undefined;
      const any = anyValues(name, env);
      if (any) return KNOWN_KEYWORDS[name]?.includes(vt.v) ? any.includes(vt.v) : undefined;
      const actual = featureValue(name, env);
      if (actual?.kind !== 'ident') return undefined;
      if (!KNOWN_KEYWORDS[name]?.includes(vt.v)) return undefined;
      if (name === 'color-gamut') return (GAMUT_RANK[actual.v] ?? 0) >= (GAMUT_RANK[vt.v] ?? 99);
      return actual.v === vt.v;
    }
    // Range syntax: (name op value), (value op name), (value op name op value)
    const opIdx = inner.map((t, k) => (t.t === 'op' ? k : -1)).filter((k) => k >= 0);
    if (opIdx.length === 1 || opIdx.length === 2) {
      const segs: Token[][] = [];
      let start = 0;
      for (const k of opIdx) {
        segs.push(inner.slice(start, k));
        start = k + 1;
      }
      segs.push(inner.slice(start));
      const ops = opIdx.map((k) => (inner[k] as { v: '<' | '<=' | '>' | '>=' | '=' }).v);
      const nameAt = segs.findIndex((s) => s.length === 1 && s[0]?.t === 'ident' && RANGE_FEATURES.has(s[0].v));
      if (nameAt < 0) return undefined;
      const name = (segs[nameAt]?.[0] as { v: string } | undefined)?.v;
      if (!name) return undefined;
      const actual = featureValue(name, env);
      if (!actual || actual.kind === 'ident') return undefined;
      if (segs.length === 2) {
        const op = ops[0] as '<' | '<=' | '>' | '>=' | '=';
        const other = numericFor(name, segs[1 - nameAt] as Token[], env);
        if (other === undefined) return undefined;
        return nameAt === 0 ? compare(actual.v, op, other) : compare(other, op, actual.v);
      }
      if (nameAt !== 1) return undefined;
      const [op1, op2] = ops as ['<' | '<=' | '>' | '>=' | '=', '<' | '<=' | '>' | '>=' | '='];
      const lowDir = op1.startsWith('<');
      if (op1 === '=' || op2 === '=' || lowDir !== op2.startsWith('<')) return undefined;
      const lo = numericFor(name, segs[0] as Token[], env);
      const hi = numericFor(name, segs[2] as Token[], env);
      if (lo === undefined || hi === undefined) return undefined;
      return compare(lo, op1, actual.v) && compare(actual.v, op2, hi);
    }
    return undefined;
  }
}

const KNOWN_KEYWORDS: Record<string, string[]> = {
  orientation: ['portrait', 'landscape'],
  'color-gamut': ['srgb', 'p3', 'rec2020'],
  'dynamic-range': ['standard', 'high'],
  'video-dynamic-range': ['standard', 'high'],
  'prefers-color-scheme': ['light', 'dark'],
  'prefers-reduced-motion': ['no-preference', 'reduce'],
  'prefers-reduced-transparency': ['no-preference', 'reduce'],
  'prefers-contrast': ['no-preference', 'more', 'less', 'custom'],
  'forced-colors': ['none', 'active'],
  'inverted-colors': ['none', 'inverted'],
  pointer: ['none', 'coarse', 'fine'],
  'any-pointer': ['none', 'coarse', 'fine'],
  hover: ['none', 'hover'],
  'any-hover': ['none', 'hover'],
  update: ['none', 'slow', 'fast'],
  'overflow-block': ['none', 'scroll', 'paged', 'optional-paged'],
  'overflow-inline': ['none', 'scroll'],
  'display-mode': [
    'browser',
    'fullscreen',
    'standalone',
    'minimal-ui',
    'window-controls-overlay',
    'picture-in-picture',
  ],
  scan: ['interlace', 'progressive'],
};

/** Whether a media query list matches the environment (`matchMedia(q).matches`). An empty list matches. */
export function evaluateMediaQuery(query: string, env: MediaEnvironment): boolean {
  const tokens = tokenize(query);
  if (tokens.length === 0) return true;
  for (const part of splitList(tokens)) {
    try {
      if (new Evaluator(part, env).query() === true) return true;
    } catch (e) {
      if (!(e instanceof ParseError)) throw e;
      // Malformed: this query is `not all`.
    }
  }
  return false;
}

/** A normalised form of the query list for `MediaQueryList.media` (lower-case keywords, single spaces). */
export function normalizeMediaQuery(query: string): string {
  return query
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\(\s*/g, '(')
    .replace(/\s*\)/g, ')')
    .replace(/\s*:\s*/g, ': ')
    .replace(/\s*,\s*/g, ', ')
    .replace(/\b(AND|OR|NOT|ONLY|SCREEN|ALL|PRINT)\b/gi, (m) => m.toLowerCase());
}
