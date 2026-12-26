/**
 * Feature gating for a window realm from browser compatibility data (compat.ts), per browser and version:
 *
 * - **Built-ins and interfaces.** Every `javascript.builtins.*` and `api.*` record that names a global, an interface,
 *   a namespace member or an interface member is resolved in the realm. A member the version does not have by
 *   default (`no`, behind a flag, only prefixed or renamed, removed, preview only) that jsdom or V8 provides is
 *   deleted. A member the version has that the realm lacks is not faked: it is listed as missing in the report.
 * - **Secure contexts.** A `*.secure_context_required` record the version supports removes its feature from windows
 *   that are not secure contexts.
 * - **`CSS.supports()`** answers from the `css.properties.*`, `css.types.*` and `css.selectors.*` records for the
 *   version, combined with jsdom's own grammar for the properties jsdom parses.
 *
 * Which ids are members is decided by their shape, not a list: `api.<Interface>`, `api.<Interface>.<member>` (with
 * `<member>_static` for static members), and `javascript.builtins.<Global>[.<member>...]` walked through namespace
 * objects and constructors. Behaviour subfeatures (`..._parameter`, `..._event`, `worker_support`, the constructor
 * record `X.X`, and anything below a method) are not members and are skipped. The ECMAScript intrinsics that have no
 * global binding (`%TypedArray%`, `%GeneratorFunction%`, ...) are reached through the realm's syntax.
 *
 * This is parity for testing: it makes feature detection in the page answer as the profile browser would. It does
 * not hide that the page runs in lite mode.
 */
import { available, type CompatTable, compatData, type Support } from './compat.js';

type Win = Window & typeof globalThis;
type Kind = 'api' | 'js';

interface PathRec {
  id: string;
  kind: Kind;
  segs: (string | { symbol: string })[];
  /** `api.X.member_static`. */
  static: boolean;
}

interface Parsed {
  members: PathRec[];
  /** `secure_context_required` record id -> the feature it gates. */
  secure: { id: string; feature: PathRec }[];
  /** CSS records by kind and name. */
  css: CssIndex;
}

interface CssIndex {
  /** `css.properties.<name>` ids by property name. */
  properties: Map<string, string>;
  /** `css.properties.<name>.<keyword>` ids by `name|keyword`. */
  keywords: Map<string, string>;
  /** `css.types.**.<function>` ids by function name. */
  functions: Map<string, string[]>;
  /** `css.types.<type>.<unit>` ids by unit. */
  units: Map<string, string[]>;
  /** `css.selectors.<name>` ids by name. */
  selectors: Map<string, string>;
}

const IDENT = /^[A-Za-z$][\w$]*$/;

/** A member-name segment: an identifier without lower-case underscores (constants like `MAX_SAMPLES` are members). */
function memberSegment(s: string): boolean {
  if (!IDENT.test(s)) return false;
  return !s.includes('_') || s === s.toUpperCase();
}

let parsed: Parsed | undefined;

function parseRecords(): Parsed {
  if (parsed) return parsed;
  const members: PathRec[] = [];
  const secure: Parsed['secure'] = [];
  const css: CssIndex = {
    properties: new Map(),
    keywords: new Map(),
    functions: new Map(),
    units: new Map(),
    selectors: new Map(),
  };
  const push = (m: Map<string, string[]>, k: string, id: string) => {
    const list = m.get(k);
    if (list) list.push(id);
    else m.set(k, [id]);
  };
  const toPath = (id: string): PathRec | undefined => {
    if (id.startsWith('api.')) {
      const segs = id.slice(4).split('.');
      if (segs.length > 2) return undefined;
      const [iface = '', member] = segs;
      if (!IDENT.test(iface)) return undefined;
      if (member === undefined) return { id, kind: 'api', segs: [iface], static: false };
      if (member === iface) return undefined; // the constructor record
      const isStatic = member.endsWith('_static');
      const name = isStatic ? member.slice(0, -7) : member;
      if (!memberSegment(name)) return undefined;
      return { id, kind: 'api', segs: [iface, name], static: isStatic };
    }
    if (id.startsWith('javascript.builtins.')) {
      const raw = id.slice(20).split('.');
      const segs: PathRec['segs'] = [];
      for (let i = 0; i < raw.length; i++) {
        const s = raw[i] as string;
        if (i > 0 && s === raw[i - 1]) return undefined; // the constructor record
        if (s.startsWith('@@') && IDENT.test(s.slice(2))) segs.push({ symbol: s.slice(2) });
        else if (memberSegment(s)) segs.push(s);
        else return undefined;
      }
      return { id, kind: 'js', segs, static: false };
    }
    return undefined;
  };
  for (const [id] of compatData().records) {
    if (id.startsWith('css.')) {
      const segs = id.split('.');
      if (segs[1] === 'properties') {
        if (segs.length === 3) css.properties.set(segs[2] as string, id);
        else if (segs.length === 4 && !(segs[3] as string).includes('_')) css.keywords.set(`${segs[2]}|${segs[3]}`, id);
      } else if (segs[1] === 'types') {
        const last = segs[segs.length - 1] as string;
        if (last.includes('_')) continue;
        push(css.functions, last, id);
        if (segs.length === 4) push(css.units, last, id);
      } else if (segs[1] === 'selectors' && segs.length === 3) {
        css.selectors.set(segs[2] as string, id);
      }
      continue;
    }
    if (id.endsWith('.secure_context_required')) {
      const feature = toPath(id.slice(0, -'.secure_context_required'.length));
      if (feature) secure.push({ id, feature });
      continue;
    }
    const p = toPath(id);
    if (p) members.push(p);
  }
  parsed = { members, secure, css };
  return parsed;
}

// ---------------------------------------------------------------------------------------------------------------
// Resolution in a realm
// ---------------------------------------------------------------------------------------------------------------

type Resolution =
  | { state: 'found'; owners: object[]; key: PropertyKey }
  | { state: 'absent' }
  | { state: 'parent-absent' }
  | { state: 'skip' };

interface RealmCtx {
  win: Win;
  /** Holders of the intrinsics without a global binding, by BCD name. */
  intrinsics: Map<string, object[]>;
  /** Objects on the window's prototype chain that hold window members (up to, not including, EventTarget). */
  globalChain: object[];
}

function realmCtx(win: Win): RealmCtx {
  const w = win as unknown as Record<string, unknown> & { eval(src: string): unknown };
  const intrinsics = new Map<string, object[]>();
  try {
    const getProto = Object.getPrototypeOf;
    const fnCtor = (src: string) => (w.eval(src) as { constructor: { prototype: { prototype: object } } }).constructor;
    const typedArray = getProto(w.Int8Array) as { prototype: object };
    const asyncFn = fnCtor('(async function () {})');
    const genFn = fnCtor('(function* () {})');
    const asyncGenFn = fnCtor('(async function* () {})');
    intrinsics.set('TypedArray', [typedArray, typedArray.prototype]);
    intrinsics.set('AsyncFunction', [asyncFn, asyncFn.prototype]);
    intrinsics.set('GeneratorFunction', [genFn, genFn.prototype]);
    intrinsics.set('AsyncGeneratorFunction', [asyncGenFn, asyncGenFn.prototype]);
    intrinsics.set('Generator', [genFn.prototype.prototype]);
    intrinsics.set('AsyncGenerator', [asyncGenFn.prototype.prototype]);
    intrinsics.set('AsyncIterator', [getProto(asyncGenFn.prototype.prototype) as object]);
  } catch {
    // A realm without eval (scripts disabled): the intrinsics stay unresolved.
  }
  const globalChain: object[] = [win];
  const eventTargetProto = (w.EventTarget as { prototype?: object } | undefined)?.prototype;
  for (let p = Object.getPrototypeOf(win) as object | null; p && p !== eventTargetProto; p = Object.getPrototypeOf(p)) {
    if (p === Object.prototype) break;
    globalChain.push(p);
  }
  return { win, intrinsics, globalChain };
}

const hasOwn = (o: object, k: PropertyKey) => Object.hasOwn(o, k);

function ownValue(owner: object, key: PropertyKey): unknown {
  const d = Object.getOwnPropertyDescriptor(owner, key);
  return d && 'value' in d ? d.value : undefined;
}

/** The objects whose own properties are members of `value`, or undefined when `value` has no members. */
function holdersOf(value: unknown, rec: PathRec, ctx: RealmCtx): object[] | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'object') return [value];
  if (typeof value !== 'function') return undefined;
  const proto = (value as { prototype?: unknown }).prototype;
  if (!proto || typeof proto !== 'object' || !hasOwn(value, 'prototype')) return undefined;
  if (rec.kind === 'js') return [value, proto];
  if (rec.static) return [value];
  const win = ctx.win as unknown as Record<string, unknown>;
  return value === win.Window ? [proto, ctx.win] : [proto];
}

function resolve(rec: PathRec, ctx: RealmCtx): Resolution {
  const [first, ...rest] = rec.segs;
  if (typeof first !== 'string') return { state: 'skip' };
  let holders: object[] | undefined;
  let owners: object[];
  let key: PropertyKey = first;
  const intrinsic = rec.kind === 'js' ? ctx.intrinsics.get(first) : undefined;
  if (intrinsic) {
    if (rest.length === 0) return { state: 'found', owners: [], key };
    holders = intrinsic;
    owners = [];
  } else {
    const owner = ctx.globalChain.find((o) => hasOwn(o, first));
    if (!owner) return rest.length === 0 ? { state: 'absent' } : { state: 'parent-absent' };
    owners = [owner];
    if (rest.length === 0) return { state: 'found', owners, key };
    holders = holdersOf(ownValue(owner, first), rec, ctx);
  }
  for (let i = 0; i < rest.length; i++) {
    if (!holders) return { state: 'skip' };
    const seg = rest[i] as PathRec['segs'][number];
    if (typeof seg === 'string') key = seg;
    else {
      const sym = (ctx.win as unknown as { Symbol: Record<string, unknown> }).Symbol[seg.symbol];
      if (typeof sym !== 'symbol') return { state: 'skip' };
      key = sym;
    }
    let k = key;
    owners = holders.filter((h) => hasOwn(h, k));
    if (owners.length === 0 && typeof k === 'string') {
      // BCD names the legacy accessors without their underscores (`Object.defineGetter` for `__defineGetter__`).
      const legacy = `__${k}__`;
      owners = holders.filter((h) => hasOwn(h, legacy));
      if (owners.length) k = key = legacy;
    }
    if (owners.length === 0) return i === rest.length - 1 ? { state: 'absent' } : { state: 'parent-absent' };
    if (i < rest.length - 1) holders = holdersOf(ownValue(owners[0] as object, k), rec, ctx);
  }
  return { state: 'found', owners, key };
}

function remove(res: Resolution & { state: 'found' }): boolean {
  if (res.owners.length === 0) return false;
  let ok = true;
  for (const o of res.owners) {
    const d = Object.getOwnPropertyDescriptor(o, res.key);
    if (d?.configurable) delete (o as Record<PropertyKey, unknown>)[res.key];
    else ok = false;
  }
  return ok;
}

// ---------------------------------------------------------------------------------------------------------------
// Gating and audit
// ---------------------------------------------------------------------------------------------------------------

export interface GateResult {
  /** Records whose member was deleted (the version does not have it by default). */
  removed: string[];
  /** Records the version lacks whose member could not be deleted (non-configurable or an intrinsic). */
  notRemovable: string[];
  /**
   * Records the version lacks that stay because the version has the member on an interface that inherits it in jsdom
   * (the member moved down the hierarchy, as `AbstractRange.startContainer` to `Range` and `StaticRange`), as
   * `<record> (<supported record>)`.
   */
  inherited: string[];
  /** Secure-context-only features removed because the window is not a secure context. */
  secureContextRemoved: string[];
}

interface Plan {
  /** Member records the version does not have by default. */
  unavailable: PathRec[];
  /** Secure-context records the version applies. */
  secure: { id: string; feature: PathRec }[];
  /** Interface names by member name, for the instance members the version has (`api.<Interface>.<member>`). */
  supportedMembers: Map<string, string[]>;
}

const plans = new WeakMap<CompatTable, Plan>();

function planFor(table: CompatTable): Plan {
  let plan = plans.get(table);
  if (plan) return plan;
  const p = parseRecords();
  const supportedMembers = new Map<string, string[]>();
  for (const m of p.members) {
    const [iface, member] = m.segs;
    if (m.kind !== 'api' || m.static || typeof member !== 'string' || typeof iface !== 'string') continue;
    if (!available(table.support.get(m.id) ?? 'no')) continue;
    const list = supportedMembers.get(member);
    if (list) list.push(iface);
    else supportedMembers.set(member, [iface]);
  }
  plan = {
    unavailable: p.members.filter((m) => !available(table.support.get(m.id) ?? 'no')),
    secure: p.secure.filter((s) => available(table.support.get(s.id) ?? 'no')),
    supportedMembers,
  };
  plans.set(table, plan);
  return plan;
}

/**
 * For an unavailable `api.X.m` found on `X.prototype`: an interface `Y` the version has `m` on whose prototype
 * inherits `m` from `X.prototype` (deleting it would remove `Y`'s member too).
 */
function inheritingInterface(
  rec: PathRec,
  r: Resolution & { state: 'found' },
  plan: Plan,
  ctx: RealmCtx,
): string | undefined {
  const [iface, member] = rec.segs;
  if (rec.kind !== 'api' || rec.static || typeof member !== 'string' || typeof iface !== 'string') return undefined;
  const heirs = plan.supportedMembers.get(member);
  if (!heirs) return undefined;
  for (const holder of r.owners) {
    for (const y of heirs) {
      if (y === iface) continue;
      const owner = ctx.globalChain.find((o) => hasOwn(o, y));
      const Y = owner ? ownValue(owner, y) : undefined;
      const yp = typeof Y === 'function' ? (Y as { prototype?: unknown }).prototype : undefined;
      if (!yp || typeof yp !== 'object' || yp === holder || hasOwn(yp, member)) continue;
      if (Object.prototype.isPrototypeOf.call(holder, yp)) return y;
    }
  }
  return undefined;
}

/** Removes from a window what the version lacks; run before any page script. */
export function gateSurface(win: Win, table: CompatTable, secureContext: boolean): GateResult {
  const ctx = realmCtx(win);
  const plan = planFor(table);
  const out: GateResult = { removed: [], notRemovable: [], inherited: [], secureContextRemoved: [] };
  for (const rec of plan.unavailable) {
    const r = resolve(rec, ctx);
    if (r.state !== 'found') continue;
    const heir = inheritingInterface(rec, r, plan, ctx);
    if (heir) {
      out.inherited.push(`${rec.id} (api.${heir}.${String(r.key)})`);
      continue;
    }
    if (remove(r)) out.removed.push(rec.id);
    else out.notRemovable.push(rec.id);
  }
  if (!secureContext) {
    for (const s of plan.secure) {
      const r = resolve(s.feature, ctx);
      if (r.state === 'found' && remove(r)) out.secureContextRemoved.push(s.feature.id);
    }
  }
  return out;
}

export interface SurfaceKindCounts {
  /** Member records of this kind lite checks. */
  records: number;
  /** Records the version has (by default, under their own name). */
  supported: number;
  /** Supported records present in the realm. */
  present: number;
  /** Unsupported records deleted from the realm. */
  removed: number;
  /** Supported records the realm lacks (its parent is present), not implemented by lite. */
  missing: number;
  /** Supported records whose parent interface or namespace is itself missing. */
  missingWithParent: number;
  /** Records whose presence in the realm agrees with the version's support. */
  matched: number;
}

export interface SurfaceReport {
  data: { dataset: string; revision: string; generated: string };
  browser: string;
  version: string;
  note?: string;
  builtins: SurfaceKindCounts;
  interfaces: SurfaceKindCounts;
  secureContext: {
    /** `secure_context_required` records in the data. */
    records: number;
    /** Records the version applies. */
    applies: number;
    /** Features removed from this (insecure) window. */
    removed: string[];
    /** Features the version requires a secure context for that this insecure window still exposes. */
    stillPresent: string[];
    secureContext: boolean;
  };
  removed: string[];
  notRemovable: string[];
  /** Unsupported records kept because a supported interface inherits the member (see `GateResult.inherited`). */
  inherited: string[];
  /** Supported records the realm lacks whose parent is present (top-level globals and interfaces included). */
  missing: string[];
  /** Removed or missing records whose support differs among the current stable browsers (bcd-diff.json). */
  differing: { removed: number; missing: number };
  css: { properties: number; supportedProperties: number; keywords: number; functions: number; selectors: number };
}

/** Audits a gated window against the version's support (for the applied report). */
export function auditSurface(win: Win, table: CompatTable, gate: GateResult, secureContext: boolean): SurfaceReport {
  const ctx = realmCtx(win);
  const p = parseRecords();
  const d = compatData();
  const removedSet = new Set(gate.removed);
  const counts = (): SurfaceKindCounts => ({
    records: 0,
    supported: 0,
    present: 0,
    removed: 0,
    missing: 0,
    missingWithParent: 0,
    matched: 0,
  });
  const byKind: Record<Kind, SurfaceKindCounts> = { js: counts(), api: counts() };
  const missing: string[] = [];
  const instances = instancesOf(ctx);
  for (const rec of p.members) {
    let r = resolve(rec, ctx);
    if (r.state === 'absent' && onInstance(rec, ctx, instances)) r = { state: 'found', owners: [], key: '' };
    if (r.state === 'skip') continue;
    const c = byKind[rec.kind];
    c.records++;
    const s: Support = table.support.get(rec.id) ?? 'no';
    const has = available(s);
    if (has) c.supported++;
    if (removedSet.has(rec.id)) c.removed++;
    if (r.state === 'found') {
      if (has) {
        c.present++;
        c.matched++;
      }
    } else if (has) {
      if (r.state === 'absent') {
        c.missing++;
        missing.push(rec.id);
      } else c.missingWithParent++;
    } else c.matched++;
  }
  const stillPresent = secureContext
    ? []
    : planFor(table)
        .secure.filter((x) => resolve(x.feature, ctx).state === 'found')
        .map((x) => x.feature.id);
  const css = p.css;
  let supportedProperties = 0;
  for (const id of css.properties.values()) if (available(table.support.get(id) ?? 'no')) supportedProperties++;
  return {
    data: { dataset: d.source.dataset, revision: d.revision, generated: d.generated },
    browser: table.target.browser,
    version: table.target.version,
    ...(table.target.note ? { note: table.target.note } : {}),
    builtins: byKind.js,
    interfaces: byKind.api,
    secureContext: {
      records: p.secure.length,
      applies: planFor(table).secure.length,
      removed: gate.secureContextRemoved,
      stillPresent,
      secureContext,
    },
    removed: gate.removed,
    notRemovable: gate.notRemovable,
    inherited: gate.inherited,
    missing,
    differing: {
      removed: gate.removed.filter((id) => table.differing.has(id)).length,
      missing: missing.filter((id) => table.differing.has(id)).length,
    },
    css: {
      properties: css.properties.size,
      supportedProperties,
      keywords: css.keywords.size,
      functions: css.functions.size,
      selectors: css.selectors.size,
    },
  };
}

/**
 * Objects reachable from the window's own accessors and values (document, location, navigator, ...): members that
 * live on instances ([LegacyUnforgeable] attributes such as `document.location`) are found there.
 */
function instancesOf(ctx: RealmCtx): object[] {
  const out = new Set<object>();
  for (const holder of ctx.globalChain) {
    for (const k of Object.getOwnPropertyNames(holder)) {
      const d = Object.getOwnPropertyDescriptor(holder, k);
      let v: unknown;
      try {
        v = d && 'value' in d ? d.value : d?.get?.call(ctx.win);
      } catch {
        continue;
      }
      if (v && typeof v === 'object' && v !== ctx.win) out.add(v);
    }
  }
  out.add(ctx.win);
  return [...out];
}

/** Whether a member the prototype lacks is an own property of an instance (a realm object or a new built-in). */
function onInstance(rec: PathRec, ctx: RealmCtx, instances: object[]): boolean {
  if (rec.segs.length !== 2) return false;
  const [first, member] = rec.segs;
  if (typeof first !== 'string' || typeof member !== 'string' || rec.static) return false;
  const owner = ctx.globalChain.find((o) => hasOwn(o, first));
  const C = owner ? ownValue(owner, first) : undefined;
  const proto = typeof C === 'function' ? (C as { prototype?: unknown }).prototype : undefined;
  if (!proto || typeof proto !== 'object') return false;
  if (instances.some((i) => hasOwn(i, member) && Object.prototype.isPrototypeOf.call(proto, i))) return true;
  if (rec.kind !== 'js') return false;
  try {
    const instance = Reflect.construct(C as new () => object, []);
    return hasOwn(instance, member);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// CSS.supports()
// ---------------------------------------------------------------------------------------------------------------

/** Whether the version supports `property: value` by the compatibility data (undefined: the data does not say). */
export function cssDeclarationSupport(table: CompatTable, property: string, value: string): boolean | undefined {
  const { css } = parseRecords();
  const sup = (id: string | undefined) => (id ? available(table.support.get(id) ?? 'no') : undefined);
  const prop = property.trim().toLowerCase();
  let base = prop;
  if (prop.startsWith('--')) {
    const r = sup(css.properties.get('custom-property'));
    return r === false ? false : undefined;
  }
  let known = css.properties.get(prop);
  if (!known) {
    const m = /^(-[a-z]+-)(.+)$/.exec(prop);
    const unprefixed = m ? css.properties.get(m[2] as string) : undefined;
    if (!m || !unprefixed) return undefined;
    // A vendor-prefixed name is supported when the version supports the property with that prefix.
    if (!(table.prefixes.get(unprefixed) ?? []).includes(m[1] as string)) return false;
    base = m[2] as string;
    known = unprefixed;
  } else if (!sup(known)) {
    return false;
  }
  // Values: keyword subfeatures of the property, functions and units of the CSS types.
  const v = value.toLowerCase();
  for (const fn of v.matchAll(/(-?[a-z][a-z0-9-]*)\(/g)) {
    const ids = css.functions.get(fn[1] as string);
    if (ids && !ids.some((id) => sup(id))) return false;
  }
  for (const unit of v.matchAll(/\d(?:\.\d+)?([a-z]+)\b/g)) {
    const ids = css.units.get(unit[1] as string);
    if (ids && !ids.some((id) => sup(id))) return false;
  }
  for (const word of v.replace(/[a-z-]+\([^)]*\)/g, ' ').matchAll(/(?:^|[\s,/])(-?[a-z][a-z0-9-]*)(?=$|[\s,/])/g)) {
    const id = css.keywords.get(`${base}|${word[1]}`);
    if (id && !sup(id)) return false;
  }
  return true;
}

/** Whether the version supports the selector's pseudo-classes and pseudo-elements by the compatibility data. */
export function cssSelectorSupport(table: CompatTable, selector: string): boolean | undefined {
  const { css } = parseRecords();
  let known = false;
  for (const m of selector.toLowerCase().matchAll(/::?(-?[a-z][a-z0-9-]*)/g)) {
    const id = css.selectors.get(m[1] as string);
    if (!id) continue;
    known = true;
    if (!available(table.support.get(id) ?? 'no')) return false;
  }
  return known ? true : undefined;
}

/** Splits a supports condition at top-level ` and ` / ` or ` and strips a leading `not`. */
function evalCondition(text: string, decl: (p: string, v: string) => boolean, sel: (s: string) => boolean): boolean {
  const t = text.trim();
  if (/^not\s*\(/i.test(t)) return !evalCondition(t.replace(/^not/i, ''), decl, sel);
  const parts: string[] = [];
  const ops: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (depth === 0) {
      const m = /^\s+(and|or)\s+/i.exec(t.slice(i));
      if (m) {
        parts.push(t.slice(start, i));
        ops.push((m[1] as string).toLowerCase());
        i += m[0].length - 1;
        start = i + 1;
      }
    }
  }
  parts.push(t.slice(start));
  if (parts.length > 1) {
    const results = parts.map((p) => evalCondition(p, decl, sel));
    return ops[0] === 'or' ? results.some(Boolean) : results.every(Boolean);
  }
  const fn = /^selector\(([\s\S]*)\)$/i.exec(t);
  if (fn) return sel(fn[1] as string);
  if (t.startsWith('(') && t.endsWith(')')) {
    const inner = t.slice(1, -1).trim();
    if (inner.startsWith('(') || /^not\s*\(/i.test(inner) || /^selector\(/i.test(inner))
      return evalCondition(inner, decl, sel);
    const colon = inner.indexOf(':');
    if (colon > 0) return decl(inner.slice(0, colon).trim(), inner.slice(colon + 1).trim());
  }
  return false;
}

/**
 * Wraps the realm's `CSS.supports` so it answers for the profile browser version: jsdom's grammar (for the
 * properties jsdom parses) and the version's compatibility data must both accept the declaration.
 */
export function installCssSupports(win: Win, table: CompatTable): void {
  const css = (win as unknown as { CSS?: Record<string, unknown> }).CSS;
  const orig = css?.supports as ((...a: string[]) => boolean) | undefined;
  if (!css || typeof orig !== 'function') return;
  const grammarKnows = (p: string) => {
    try {
      return orig.call(css, p, 'inherit');
    } catch {
      return false;
    }
  };
  const decl = (p: string, v: string): boolean => {
    const data = cssDeclarationSupport(table, p, v);
    if (data === false) return false;
    if (grammarKnows(p)) return orig.call(css, p, v);
    // A property jsdom does not parse: the data decides (and it must know the property).
    return data === true;
  };
  const sel = (s: string): boolean => {
    if (cssSelectorSupport(table, s) === false) return false;
    try {
      return orig.call(css, `selector(${s})`);
    } catch {
      return false;
    }
  };
  const supports = function supports(...args: unknown[]): boolean {
    if (args.length === 0) {
      throw new win.TypeError("Failed to execute 'supports' on 'CSS': 1 argument required, but only 0 present.");
    }
    if (args.length >= 2) return decl(String(args[0]), String(args[1]));
    return evalCondition(String(args[0]), decl, sel);
  };
  Object.defineProperty(supports, 'length', { value: 1 });
  Object.defineProperty(css, 'supports', { value: supports, writable: true, enumerable: true, configurable: true });
}
