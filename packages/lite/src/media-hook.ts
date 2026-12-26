/**
 * Stylesheet `@media` evaluation with lite's media evaluator (media.ts), so `@media` rules, `<link media>`,
 * `<style media>`, `@import ... <media>` and `CSSMediaRule.matches` answer from the profile exactly as `matchMedia()`
 * does, and `getComputedStyle()` applies the rules that match.
 *
 * jsdom 31 evaluates media queries in one internal module (`lib/jsdom/living/css/match/media.js`) against a fixed
 * environment (1024×768, DPR 1, no preferences). This module must be imported before jsdom loads: it registers a
 * stand-in for that module in Node's CommonJS cache, which delegates to the real one (compiled from the same file)
 * for windows lite does not know and asks lite's evaluator for the windows it registered. If jsdom was loaded
 * earlier in the process the hook stays inactive and `mediaHookActive()` is false (the report says so).
 */
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import path from 'node:path';
import { evaluateMediaQuery, type MediaEnvironment } from './media.js';

interface HookState {
  active: boolean;
  /** jsdom document impl -> environment. */
  envs: WeakMap<object, MediaEnvironment>;
}

const KEY = Symbol.for('devicelab.lite.mediaHook');
const require = createRequire(import.meta.url);

function setup(): HookState {
  const g = globalThis as unknown as Record<symbol, HookState | undefined>;
  const existing = g[KEY];
  if (existing) return existing;
  const state: HookState = { active: false, envs: new WeakMap() };
  g[KEY] = state;
  let mediaPath: string;
  try {
    const root = path.dirname(require.resolve('jsdom/package.json'));
    mediaPath = path.join(root, 'lib', 'jsdom', 'living', 'css', 'match', 'media.js');
  } catch {
    return state;
  }
  if (require.cache[mediaPath]) return state; // jsdom is already loaded: cannot hook.
  type Match = (query: unknown, globalObject: unknown) => unknown;
  type Serialize = { serializeComponentValues(v: unknown): string; serializeComponentValue(v: unknown): string };
  let real: Match | undefined;
  let serialize: Serialize | undefined;
  const loadReal = (): Match => {
    if (!real) {
      const m = new Module(`${mediaPath}#devicelab-real`) as Module & {
        _compile(src: string, file: string): void;
        paths: string[];
      };
      m.filename = mediaPath;
      m.paths = (Module as unknown as { _nodeModulePaths(dir: string): string[] })._nodeModulePaths(
        path.dirname(mediaPath),
      );
      m._compile(readFileSync(mediaPath, 'utf8'), mediaPath);
      real = m.exports as Match;
    }
    return real;
  };
  const textOf = (query: unknown): string | undefined => {
    serialize ??= require(path.join(path.dirname(mediaPath), '..', 'serialize.js')) as Serialize;
    try {
      return Array.isArray(query)
        ? serialize.serializeComponentValues(query)
        : serialize.serializeComponentValue(query);
    } catch {
      return undefined;
    }
  };
  const match: Match = (query, globalObject) => {
    const doc = (globalObject as { _document?: object } | null | undefined)?._document;
    const env = doc ? state.envs.get(doc) : undefined;
    if (env) {
      const text = textOf(query);
      if (text !== undefined) return text.trim() === '' ? true : evaluateMediaQuery(text, env);
    }
    return loadReal()(query, globalObject);
  };
  const stand = new Module(mediaPath) as Module & { loaded: boolean };
  stand.filename = mediaPath;
  stand.loaded = true;
  stand.exports = match;
  require.cache[mediaPath] = stand;
  state.active = true;
  return state;
}

const state = setup();

/** Whether stylesheet media queries are evaluated by lite (false when jsdom loaded before lite). */
export function mediaHookActive(): boolean {
  return state.active;
}

/** Evaluates the stylesheet media queries of a jsdom window (its `_document` impl) against `env`. */
export function registerMediaEnvironment(win: object, env: MediaEnvironment): boolean {
  const doc = (win as { _document?: object })._document;
  if (!state.active || !doc) return false;
  state.envs.set(doc, env);
  return true;
}
