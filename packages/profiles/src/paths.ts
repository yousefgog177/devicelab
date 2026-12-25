/**
 * Profile paths. Internally a path is an array of keys; as a string it is dotted, with keys that are not plain
 * identifiers in brackets: `gpu.webgl.d3d11.precision["FRAGMENT_SHADER.HIGH_FLOAT"]`, `network.dns.map["a.test"]`.
 */
import { DeviceLabError } from '@devicelab/schema';

export type PathSegments = readonly string[];

const PLAIN = /^[A-Za-z0-9_$@+:-]+$/;

export function formatPath(segs: PathSegments): string {
  let out = '';
  for (const seg of segs) {
    if (PLAIN.test(seg)) out += out === '' ? seg : `.${seg}`;
    else out += `[${JSON.stringify(seg)}]`;
  }
  return out;
}

export function parsePath(path: string): string[] {
  const segs: string[] = [];
  let i = 0;
  while (i < path.length) {
    const ch = path[i];
    if (ch === '.') {
      i++;
      continue;
    }
    if (ch === '[') {
      const close = findClosingBracket(path, i);
      segs.push(String(JSON.parse(path.slice(i + 1, close))));
      i = close + 1;
      continue;
    }
    let j = i;
    while (j < path.length && path[j] !== '.' && path[j] !== '[') j++;
    segs.push(path.slice(i, j));
    i = j;
  }
  return segs;
}

function findClosingBracket(path: string, open: number): number {
  let inString = false;
  for (let i = open + 1; i < path.length; i++) {
    const ch = path[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === ']') return i;
  }
  throw new DeviceLabError('EB_PROFILE_INVALID', `unterminated bracket in path "${path}"`, { reason: 'SCHEMA' });
}

export function isPrefix(prefix: PathSegments, segs: PathSegments): boolean {
  if (prefix.length > segs.length) return false;
  for (let i = 0; i < prefix.length; i++) if (prefix[i] !== segs[i]) return false;
  return true;
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function getAt(root: unknown, segs: PathSegments): unknown {
  let cur: unknown = root;
  for (const seg of segs) {
    if (!isPlainObject(cur)) return undefined;
    cur = cur[seg];
  }
  return cur;
}

/** Sets a value, creating intermediate objects. */
export function setAt(root: Record<string, unknown>, segs: PathSegments, value: unknown): void {
  let cur = root;
  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i] as string;
    const next = cur[seg];
    if (isPlainObject(next)) cur = next;
    else {
      const created: Record<string, unknown> = {};
      cur[seg] = created;
      cur = created;
    }
  }
  cur[segs[segs.length - 1] as string] = value;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  if (isPlainObject(a)) {
    if (!isPlainObject(b)) return false;
    const ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) return false;
    return ka.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

export function clone<T>(v: T): T {
  return v === undefined ? v : structuredClone(v);
}

export function deepFreeze<T>(v: T): T {
  if (typeof v === 'object' && v !== null && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const child of Object.values(v)) deepFreeze(child);
  }
  return v;
}
