// Adapter from @devicelab/schema's `ResolvedProfile` (what @devicelab/profiles resolves) to the rules' input view, and
// from rule results back to the schema's `RuleFinding`. `createRuleCheck()` is the hook @devicelab/profiles plugs into
// its resolver (`check: (resolved) => RuleFinding[]`); @devicelab/rules depends on @devicelab/schema only, so there is no
// package cycle.

import {
  type DisplaySection,
  REF_SECTIONS,
  type ResolvedProfile,
  type RuleFinding,
  type PartFile as SchemaPartFile,
  type ProvenanceEntry as SchemaProvenanceEntry,
} from '@devicelab/schema';
import { type CheckOptions, RuleRegistry, type RulesResult } from './engine.js';
import { builtinRules } from './rules/index.js';
import type { DisplayPartData, PartFile, ProvenanceEntry, RulesDisplay, RulesProfile, Size } from './types.js';

function size(width: number | undefined, height: number | undefined): Size | undefined {
  return width !== undefined && height !== undefined ? { width, height } : undefined;
}

/** Sets `key` only when `value` is defined (exactOptionalPropertyTypes). */
function put<T extends object, K extends keyof T>(out: T, key: K, value: T[K] | undefined): void {
  if (value !== undefined) out[key] = value;
}

/**
 * The rules' display view of a schema display section: `width`/`height` become `physical`; `css` and `avail` come
 * from the section, else from the primary screen of a `screens` list (whose sizes are CSS px).
 */
export function displayView(d: Omit<DisplaySection, 'ref'> & { readonly ref?: string | undefined }): RulesDisplay {
  const screens = Array.isArray(d.screens) ? d.screens : undefined;
  const primary = screens?.find((s) => s.isPrimary === true) ?? screens?.[0];
  const out: { -readonly [K in keyof RulesDisplay]: RulesDisplay[K] } = {};
  put(out, 'ref', d.ref);
  put(out, 'physical', size(d.width, d.height));
  put(out, 'scaleFactor', d.scaleFactor ?? primary?.scaleFactor);
  put(out, 'css', d.css ?? (primary ? { width: primary.width, height: primary.height } : undefined));
  const avail = d.avail ?? primary?.avail;
  put(out, 'avail', avail ? { width: avail.width, height: avail.height } : undefined);
  put(out, 'devicePixelRatio', d.devicePixelRatio);
  put(out, 'colorDepth', d.colorDepth ?? primary?.colorDepth);
  put(out, 'pixelDepth', d.pixelDepth);
  put(out, 'gamut', d.gamut);
  put(out, 'hdr', d.hdr);
  put(out, 'refreshRate', d.refreshRate ?? primary?.refreshRate);
  put(out, 'orientation', d.orientation ?? primary?.orientation);
  put(out, 'screens', d.screens);
  put(out, 'viewport', d.viewport);
  return out;
}

/** A schema part file as the rule context hands it out: display parts in the display view, others unchanged. */
export function partView(part: SchemaPartFile): PartFile {
  const base = {
    kind: part.kind,
    id: part.id,
    version: part.version,
    ...(part.provenance === undefined ? {} : { provenance: part.provenance as Record<string, ProvenanceEntry> }),
    ...(part.meta === undefined ? {} : { meta: part.meta as NonNullable<PartFile['meta']> }),
  };
  if (part.kind === 'display') {
    const data: DisplayPartData = displayView(part.data);
    return { ...base, data };
  }
  return { ...base, data: part.data };
}

/** Part lookup for `CheckOptions.parts` from the part files the resolution inlined (`ResolvedProfile.partFiles`). */
export function partLookup(resolved: ResolvedProfile): (ref: string) => PartFile | undefined {
  const cache = new Map<string, PartFile>();
  return (ref) => {
    const file = resolved.partFiles?.[ref];
    if (file === undefined) return undefined;
    let view = cache.get(ref);
    if (!view) {
      view = partView(file);
      cache.set(ref, view);
    }
    return view;
  };
}

const split = (path: string): string[] => (path === '' ? [] : path.split('.'));

/** The entry of a provenance map that applies at `segs`: exact, or the nearest ancestor's. */
function entryIn(
  map: Readonly<Record<string, SchemaProvenanceEntry>> | undefined,
  segs: readonly string[],
): SchemaProvenanceEntry | undefined {
  if (map === undefined) return undefined;
  // Direct lookup of each prefix, longest first: same result as scanning every key for the deepest prefix match
  // (split/join round-trips), but O(depth) instead of O(keys) per lookup; GPU parts carry hundreds of keys.
  for (let d = segs.length; d >= 0; d--) {
    const key = segs.slice(0, d).join('.');
    if (Object.hasOwn(map, key)) return map[key];
  }
  return undefined;
}

/**
 * The provenance entry of one profile path: the highest-precedence step of the path's chain (or its nearest recorded
 * ancestor's), looked up in that step's source map. Undefined for defaults, derived values and unlabelled sources.
 */
export function provenanceEntryAt(resolved: ResolvedProfile, path: string): SchemaProvenanceEntry | undefined {
  const segs = split(path);
  for (let d = segs.length; d >= 0; d--) {
    const chain = resolved.provenance[segs.slice(0, d).join('.')];
    if (!chain) continue;
    const step = chain[0];
    if (!step) return undefined;
    const source = resolved.sources[step.source];
    return entryIn(source?.provenance, [...split(step.path), ...segs.slice(d)]);
  }
  return undefined;
}

/**
 * One provenance entry per profile path that has one: every recorded path, plus every key of the sources' own maps
 * moved to profile paths (part `data.x` under the section the part filled). An entry is kept only when that source
 * still supplies the value (a higher layer that overwrote it has its own entry or none).
 */
export function flattenProvenance(resolved: ResolvedProfile): Record<string, ProvenanceEntry> {
  const sections = new Set<string>(REF_SECTIONS);
  const paths = new Set(Object.keys(resolved.provenance));
  for (const source of Object.values(resolved.sources)) {
    const keys = Object.keys(source.provenance ?? {});
    if (source.layer !== 'part') {
      for (const k of keys) paths.add(k);
      continue;
    }
    const usedAt = resolved.parts
      .filter((p) => p.kind === source.kind && p.id === source.id && sections.has(p.usedAt))
      .map((p) => p.usedAt);
    for (const at of usedAt) for (const k of keys) paths.add(k === 'data' ? at : `${at}${k.slice('data'.length)}`);
  }
  const out: Record<string, ProvenanceEntry> = {};
  for (const path of [...paths].sort()) {
    const entry = provenanceEntryAt(resolved, path);
    if (entry !== undefined) out[path] = entry;
  }
  return out;
}

/** The rules' input view of a resolved profile. */
export function toRulesProfile(resolved: ResolvedProfile): RulesProfile {
  const v = resolved.value;
  const provenance = flattenProvenance(resolved);
  return {
    id: v.id,
    browser: v.browser,
    os: v.os,
    ...(v.reference === undefined ? {} : { reference: v.reference }),
    ...(v.cpu === undefined ? {} : { cpu: v.cpu }),
    ...(v.gpu === undefined ? {} : { gpu: v.gpu }),
    ...(v.display === undefined ? {} : { display: displayView(v.display) }),
    ...(v.fonts === undefined ? {} : { fonts: v.fonts }),
    ...(v.theme === undefined ? {} : { theme: v.theme }),
    ...(v.memory === undefined ? {} : { memory: v.memory }),
    ...(v.network === undefined ? {} : { network: v.network }),
    ...(v.locale === undefined ? {} : { locale: v.locale }),
    ...(v.timezone === undefined ? {} : { timezone: v.timezone }),
    ...(v.regional === undefined ? {} : { regional: v.regional }),
    ...(v.input === undefined ? {} : { input: v.input }),
    ...(v.permissions === undefined ? {} : { permissions: v.permissions }),
    ...(v.devices === undefined ? {} : { devices: v.devices }),
    ...(v.performance === undefined ? {} : { performance: v.performance }),
    ...(v.automation === undefined ? {} : { automation: v.automation }),
    ...(v.waive === undefined ? {} : { waive: v.waive }),
    ...(Object.keys(provenance).length === 0 ? {} : { provenance }),
  };
}

/** Unwaived violations as schema `RuleFinding`s (the form @devicelab/profiles' `check` hook returns). */
export function toRuleFindings(result: RulesResult): RuleFinding[] {
  return result.violations.map((v) => ({
    rule: v.rule,
    severity: v.severity,
    message: v.message,
    ...(v.paths[0] === undefined ? {} : { path: v.paths[0] }),
    paths: [...v.paths],
    cites: [...v.cites],
    ...(v.fix === undefined ? {} : { fix: { ...v.fix } }),
  }));
}

export interface ResolvedCheckOptions extends CheckOptions {
  /** Registry to run (default: the built-in rules). */
  readonly registry?: RuleRegistry;
}

/**
 * Runs the rules on a resolved profile. Parts come from `options.parts`, else from the part files the resolution
 * inlined.
 */
export function checkResolved(resolved: ResolvedProfile, options: ResolvedCheckOptions = {}): RulesResult {
  const { registry, ...rest } = options;
  return (registry ?? new RuleRegistry(builtinRules)).check(toRulesProfile(resolved), {
    ...rest,
    parts: rest.parts ?? partLookup(resolved),
  });
}

/** The `check` hook of @devicelab/profiles' resolver: `(resolved) => RuleFinding[]` (plans/03 section 3, step 7). */
export type ResolvedRuleCheck = (resolved: ResolvedProfile) => RuleFinding[];

/** Builds the resolver hook; `resolveProfile` uses `createRuleCheck()` by default. */
export function createRuleCheck(options: ResolvedCheckOptions = {}): ResolvedRuleCheck {
  const registry = options.registry ?? new RuleRegistry(builtinRules);
  return (resolved) => toRuleFindings(checkResolved(resolved, { ...options, registry }));
}
