/**
 * Profile repository: parts, profiles and matrices from a directory tree (plans/03 section 2 layout) or memory.
 *
 *   <root>/parts/<kind>/<id>.json             core parts (browser, os, cpu, gpu, display, fonts, theme, network)
 *   <root>/parts/devices/<kind>/<id>.json     device parts (camera, mic, speaker, gamepad, usb, hid, bluetooth, xr)
 *   <root>/composed/**\/<id>.json             profiles (base profiles included); the file name is the id
 *   <root>/matrices/<name>.json               matrices (`*.pruned.json` reports are skipped)
 *
 * Files are indexed when the repository opens and parsed and validated on first use.
 */
import { readdir, readFile } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import {
  CORE_PART_KINDS,
  DEVICE_PART_KINDS,
  Matrix,
  migrateProfile,
  PART_SCHEMAS,
  type PartFile,
  type PartKind,
  Profile,
} from '@devicelab/schema';
import { profileError, schemaError } from './errors.js';
import { parseContext } from './parse-context.js';

export interface LoadedPart {
  ref: string;
  kind: PartKind;
  id: string;
  file?: string;
  part: PartFile;
}
export interface LoadedProfile {
  profile: Profile;
  file?: string;
}
export interface LoadedMatrix {
  matrix: Matrix;
  file?: string;
}

export interface Repository {
  /** Directory the repository was opened from, when it is on disk. */
  readonly root?: string;
  getProfile(id: string): Promise<LoadedProfile>;
  getPart(ref: string): Promise<LoadedPart>;
  getMatrix(name: string): Promise<LoadedMatrix>;
  listProfiles(): string[];
  /** Part references (`gpu/nvidia-rtx-5070-ti`), optionally of one kind. */
  listParts(kind?: PartKind): string[];
  listMatrices(): string[];
}

// ---------------------------------------------------------------------------------------------------------------
// Validation shared by both repository kinds
// ---------------------------------------------------------------------------------------------------------------

function ensureObject(raw: unknown, what: string, file?: string): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw profileError('SCHEMA', `${what} is not a JSON object`, file === undefined ? {} : { file });
  }
  return raw as Record<string, unknown>;
}

const isKind = (k: unknown): k is PartKind => typeof k === 'string' && Object.hasOwn(PART_SCHEMAS, k);

export function parsePart(raw: unknown, file?: string, expected?: { kind: string; id: string }): LoadedPart {
  const obj = ensureObject(raw, file ?? 'part', file);
  const kind = obj.kind;
  if (!isKind(kind)) {
    throw profileError('SCHEMA', `part ${file ?? ''} has unknown kind ${JSON.stringify(kind)}`, {
      ...(file === undefined ? {} : { file }),
    });
  }
  const result = PART_SCHEMAS[kind].safeParse(raw, parseContext(PART_SCHEMAS[kind]));
  if (!result.success) throw schemaError(`part ${kind}/${String(obj.id)}`, result.error, file);
  const part = result.data as PartFile;
  if (expected && (expected.kind !== part.kind || expected.id !== part.id)) {
    throw profileError(
      'FILE_NAME',
      `part file ${file} holds ${part.kind}/${part.id} but its location says ${expected.kind}/${expected.id}`,
      file === undefined ? {} : { file },
    );
  }
  return {
    ref: `${part.kind}/${part.id}`,
    kind: part.kind,
    id: part.id,
    part,
    ...(file === undefined ? {} : { file }),
  };
}

export function parseProfile(raw: unknown, file?: string, expectedId?: string): LoadedProfile {
  ensureObject(raw, file ?? 'profile', file);
  const migrated = migrateProfile(raw, file);
  const result = Profile.safeParse(migrated, parseContext(Profile));
  if (!result.success) {
    const id = (raw as { id?: unknown }).id;
    throw schemaError(`profile ${typeof id === 'string' ? id : (file ?? '')}`, result.error, file);
  }
  if (expectedId !== undefined && result.data.id !== expectedId) {
    throw profileError('FILE_NAME', `profile file ${file} has id ${result.data.id}; the file name must be the id`, {
      ...(file === undefined ? {} : { file }),
    });
  }
  return { profile: result.data, ...(file === undefined ? {} : { file }) };
}

export function parseMatrix(raw: unknown, file?: string, expectedName?: string): LoadedMatrix {
  ensureObject(raw, file ?? 'matrix', file);
  const result = Matrix.safeParse(raw, parseContext(Matrix));
  if (!result.success) throw schemaError(`matrix ${file ?? ''}`, result.error, file);
  if (expectedName !== undefined && result.data.matrix !== expectedName) {
    throw profileError('FILE_NAME', `matrix file ${file} names ${result.data.matrix}; the file name must match`, {
      ...(file === undefined ? {} : { file }),
    });
  }
  return { matrix: result.data, ...(file === undefined ? {} : { file }) };
}

function notFound(reason: 'PROFILE_NOT_FOUND' | 'PART_NOT_FOUND' | 'MATRIX_NOT_FOUND', what: string): never {
  throw profileError(reason, `${what} not found`);
}

// ---------------------------------------------------------------------------------------------------------------
// Directory repository
// ---------------------------------------------------------------------------------------------------------------

/**
 * A directory listing: JSON files with the entry names on the way down from `dir`, in the order readdir gave them.
 *
 * Listings are kept in readdir order and put in name order (`localeCompare` at each level, depth first) only when an
 * order is observable: the `list*()` methods and a duplicate id's error. The first `localeCompare` in a process
 * loads ICU collation data (about 12 ms), which a resolve does not otherwise need.
 */
interface Listed {
  file: string;
  names: string[];
}

async function listJson(dir: string, recursive: boolean, names: string[] = []): Promise<Listed[]> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
  const out: Listed[] = [];
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (recursive) out.push(...(await listJson(full, true, [...names, e.name])));
    } else if (e.isFile() && e.name.endsWith('.json')) out.push({ file: full, names: [...names, e.name] });
  }
  return out;
}

/** The listing in name order: what sorting each directory's entries with `localeCompare` gives, depth first. */
function nameOrder(listed: readonly Listed[]): Listed[] {
  return [...listed].sort((a, b) => {
    const n = Math.min(a.names.length, b.names.length);
    for (let i = 0; i < n; i++) {
      const c = (a.names[i] as string).localeCompare(b.names[i] as string);
      if (c !== 0) return c;
    }
    return a.names.length - b.names.length;
  });
}

async function readJson(path: string, file: string): Promise<unknown> {
  const text = await readFile(path, 'utf8');
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw profileError('PARSE', `${file} is not valid JSON: ${(cause as Error).message}`, { file, cause });
  }
}

function indexInto(index: Map<string, string>, key: string, file: string, what: string): void {
  const prev = index.get(key);
  if (prev !== undefined) {
    throw profileError('DUPLICATE_ID', `${what} ${key} is defined twice: ${prev} and ${file}`, {
      file,
      details: { files: [prev, file] },
    });
  }
  index.set(key, file);
}

/**
 * Indexes one listing. Without duplicates the result does not depend on the order; with one, the listing is indexed
 * again in name order, so the error names the same pair of files as indexing in name order from the start does.
 */
function indexListing(
  index: Map<string, string>,
  listed: readonly Listed[],
  key: (file: string) => string,
  what: string,
): void {
  const added: string[] = [];
  for (const { file } of listed) {
    const k = key(file);
    if (index.has(k)) {
      for (const a of added) index.delete(a);
      for (const l of nameOrder(listed)) indexInto(index, key(l.file), l.file, what);
      return;
    }
    index.set(k, file);
    added.push(k);
  }
}

/** Opens a repository rooted at a `profiles/` directory. */
export async function openRepository(root: string): Promise<Repository> {
  const partFiles = new Map<string, string>();
  const profileFiles = new Map<string, string>();
  const matrixFiles = new Map<string, string>();

  const partsDir = join(root, 'parts');
  let partDirs: string[] = [];
  try {
    partDirs = (await readdir(partsDir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  /** Listings in the order their keys are listed; each group is put in name order when first listed. */
  const partGroups: Listed[][] = [];
  for (const dir of partDirs) {
    if (dir === 'devices') continue;
    if (!(CORE_PART_KINDS as readonly string[]).includes(dir)) {
      throw profileError('FILE_NAME', `unknown part directory parts/${dir}`, { file: join(partsDir, dir) });
    }
    const listed = await listJson(join(partsDir, dir), false);
    indexListing(partFiles, listed, (f) => `${dir}/${basename(f, '.json')}`, 'part');
    partGroups.push(listed);
  }
  for (const kind of DEVICE_PART_KINDS) {
    const listed = await listJson(join(partsDir, 'devices', kind), false);
    indexListing(partFiles, listed, (f) => `${kind}/${basename(f, '.json')}`, 'part');
    partGroups.push(listed);
  }
  const profileListing = await listJson(join(root, 'composed'), true);
  indexListing(profileFiles, profileListing, (f) => basename(f, '.json'), 'profile');
  const matrixListing = (await listJson(join(root, 'matrices'), false)).filter((l) => !l.file.endsWith('.pruned.json'));
  indexListing(matrixFiles, matrixListing, (f) => basename(f, '.json'), 'matrix');

  // Keys in name order, as `list*()` return them (computed on first use).
  const fileKey = new Map<string, string>();
  for (const index of [partFiles, profileFiles, matrixFiles]) for (const [k, f] of index) fileKey.set(f, k);
  const keysOf = (listed: readonly Listed[]) => nameOrder(listed).map((l) => fileKey.get(l.file) as string);
  const lazy = (compute: () => string[]) => {
    let keys: string[] | undefined;
    return () => {
      if (keys === undefined) keys = compute();
      return keys;
    };
  };
  const partKeys = lazy(() => partGroups.flatMap((g) => keysOf(g)));
  const profileKeys = lazy(() => keysOf(profileListing));
  const matrixKeys = lazy(() => keysOf(matrixListing));

  const parts = new Map<string, Promise<LoadedPart>>();
  const profiles = new Map<string, Promise<LoadedProfile>>();
  const matrices = new Map<string, Promise<LoadedMatrix>>();
  const rel = (f: string) => relative(root, f).split('\\').join('/');

  return {
    root,
    async getPart(ref) {
      let p = parts.get(ref);
      if (!p) {
        const file = partFiles.get(ref);
        if (file === undefined) notFound('PART_NOT_FOUND', `part ${ref}`);
        const [kind = '', id = ''] = ref.split('/');
        p = readJson(file, rel(file)).then((raw) => parsePart(raw, rel(file), { kind, id }));
        parts.set(ref, p);
      }
      return p;
    },
    async getProfile(id) {
      let p = profiles.get(id);
      if (!p) {
        const file = profileFiles.get(id);
        if (file === undefined) notFound('PROFILE_NOT_FOUND', `profile ${id}`);
        p = readJson(file, rel(file)).then((raw) => parseProfile(raw, rel(file), id));
        profiles.set(id, p);
      }
      return p;
    },
    async getMatrix(name) {
      let p = matrices.get(name);
      if (!p) {
        const file = matrixFiles.get(name);
        if (file === undefined) notFound('MATRIX_NOT_FOUND', `matrix ${name}`);
        p = readJson(file, rel(file)).then((raw) => parseMatrix(raw, rel(file), name));
        matrices.set(name, p);
      }
      return p;
    },
    listProfiles: () => [...profileKeys()],
    listParts: (kind) => partKeys().filter((r) => kind === undefined || r.startsWith(`${kind}/`)),
    listMatrices: () => [...matrixKeys()],
  };
}

// ---------------------------------------------------------------------------------------------------------------
// In-memory repository (tests, inline profiles, other tools)
// ---------------------------------------------------------------------------------------------------------------

export interface MemoryRepositoryInput {
  profiles?: readonly unknown[];
  parts?: readonly unknown[];
  matrices?: readonly unknown[];
}

/** Builds a repository from objects; everything is validated immediately. */
export function createMemoryRepository(input: MemoryRepositoryInput): Repository {
  const parts = new Map<string, LoadedPart>();
  const profiles = new Map<string, LoadedProfile>();
  const matrices = new Map<string, LoadedMatrix>();
  for (const raw of input.parts ?? []) {
    const p = parsePart(raw);
    if (parts.has(p.ref)) throw profileError('DUPLICATE_ID', `part ${p.ref} is defined twice`);
    parts.set(p.ref, p);
  }
  for (const raw of input.profiles ?? []) {
    const p = parseProfile(raw);
    if (profiles.has(p.profile.id)) throw profileError('DUPLICATE_ID', `profile ${p.profile.id} is defined twice`);
    profiles.set(p.profile.id, p);
  }
  for (const raw of input.matrices ?? []) {
    const m = parseMatrix(raw);
    if (matrices.has(m.matrix.matrix)) throw profileError('DUPLICATE_ID', `matrix ${m.matrix.matrix} is defined twice`);
    matrices.set(m.matrix.matrix, m);
  }
  return {
    getPart: async (ref) => parts.get(ref) ?? notFound('PART_NOT_FOUND', `part ${ref}`),
    getProfile: async (id) => profiles.get(id) ?? notFound('PROFILE_NOT_FOUND', `profile ${id}`),
    getMatrix: async (name) => matrices.get(name) ?? notFound('MATRIX_NOT_FOUND', `matrix ${name}`),
    listProfiles: () => [...profiles.keys()],
    listParts: (kind) => [...parts.keys()].filter((r) => kind === undefined || r.startsWith(`${kind}/`)),
    listMatrices: () => [...matrices.keys()],
  };
}
