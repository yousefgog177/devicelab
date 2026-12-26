/**
 * Profile file lint (`devicelab profile lint`, plans/03 section 6 "Usage"): the structural and style checks of one
 * profile file on top of the schema and the consistency rules, and the deterministic rewrite `--fix` applies.
 *
 * | Check                       | Severity | Fix                                   | What it finds                                    |
 * |-----------------------------|----------|---------------------------------------|--------------------------------------------------|
 * | `lint.json`                 | error    |                                       | the file is not a JSON object                    |
 * | `lint.unknown-field`        | error    |                                       | a key the schema does not have (a typo)          |
 * | `lint.schema`               | error    |                                       | any other schema error                           |
 * | `lint.resolve`              | error    |                                       | the profile does not resolve (missing part, ...) |
 * | `lint.file-name`            | warning  |                                       | the file name is not `<id>.json`                 |
 * | `lint.format`               | warning  | rewrite                               | not 2-space JSON with LF and a final newline     |
 * | `lint.key-order`            | warning  | reorder                               | keys not in the canonical order (file-format.ts) |
 * | `lint.redundant`            | warning  | remove the value                      | a value equal to what a part or `extends` gives  |
 * | `lint.provenance-missing`   | warning  |                                       | a hand-written device fact without provenance    |
 * | `lint.provenance-orphan`    | warning  | remove the entry                      | a provenance entry for a path the file never sets|
 *
 * The consistency rules of @devicelab/rules run on the resolved profile as well; with `fix`, the fixes they offer
 * (`report.fail(..., { fix })`) are written into the file, each with a provenance entry naming the rule.
 */
import { basename } from 'node:path';
import { checkResolved, type RulesResult, type Violation } from '@devicelab/rules';
import { migrateProfile, Profile, type ProvenanceEntry } from '@devicelab/schema';
import { toSchemaIssues } from './errors.js';
import { formatJson, formatProfileFile, keyOrderIssues } from './file-format.js';
import { parseContext } from './parse-context.js';
import { clone, deepEqual, formatPath, isPlainObject, type PathSegments, parsePath } from './paths.js';
import { provenanceAt } from './provenance.js';
import type { Repository } from './repository.js';
import { type Resolution, resolveProfile } from './resolve.js';

export type LintSeverity = 'error' | 'warning';

export interface LintCheck {
  id: string;
  severity: LintSeverity;
  /** `--fix` can repair it. */
  fixable: boolean;
  title: string;
}

/** The lint checks, in the order they run. */
export const LINT_CHECKS: readonly LintCheck[] = [
  { id: 'lint.json', severity: 'error', fixable: false, title: 'the file is a JSON object' },
  { id: 'lint.unknown-field', severity: 'error', fixable: false, title: 'every key is one the schema has' },
  { id: 'lint.schema', severity: 'error', fixable: false, title: 'the file passes the profile schema' },
  { id: 'lint.resolve', severity: 'error', fixable: false, title: 'the profile resolves (extends, parts)' },
  { id: 'lint.file-name', severity: 'warning', fixable: false, title: 'the file name is <id>.json' },
  { id: 'lint.format', severity: 'warning', fixable: true, title: '2-space JSON, LF line endings, final newline' },
  { id: 'lint.key-order', severity: 'warning', fixable: true, title: 'keys in the canonical order, ref first' },
  {
    id: 'lint.redundant',
    severity: 'warning',
    fixable: true,
    title: 'no value equal to what a part or an extends ancestor already gives',
  },
  {
    id: 'lint.provenance-missing',
    severity: 'warning',
    fixable: false,
    title: 'every hand-written device fact has a provenance entry',
  },
  {
    id: 'lint.provenance-orphan',
    severity: 'warning',
    fixable: true,
    title: 'every provenance entry is for a path the file sets',
  },
];

const CHECKS = new Map(LINT_CHECKS.map((c) => [c.id, c]));

export interface LintFinding {
  check: string;
  severity: LintSeverity;
  /** Profile path, when the finding is about one value. */
  path?: string;
  message: string;
  fixable: boolean;
}

export interface LintOptions {
  repository: Repository;
  /** The file's path, for the file-name check. */
  file?: string;
  /** Run only these consistency rules (default all). Unknown ids throw `RuleDefinitionError`. */
  rules?: readonly string[];
  /** Apply the fixes and return the rewritten text in `fixed`. */
  fix?: boolean;
}

export interface LintResult {
  /** The profile id, when the file has one. */
  id?: string;
  /** Lint findings (after the fixes when `fix` is set). */
  findings: LintFinding[];
  /** The consistency rules' result, when the profile resolves. */
  rules?: RulesResult;
  /** No error finding and no unwaived rule error. */
  ok: boolean;
  /** With `fix`: the rewritten file text, when it differs from the input. */
  fixed?: string;
  /** With `fix`: one line per change made. */
  changes: string[];
}

/** File keys that are not profile values. */
const FILE_ONLY_KEYS = new Set(['$schema', 'id', 'extends', 'schemaVersion', 'provenance']);

/** Sections that describe the device and its software, so a hand-written value there needs a provenance entry. */
const FACT_SECTIONS = new Set(['browser', 'os', 'cpu', 'gpu', 'display', 'memory', 'fonts', 'theme']);
/**
 * Paths in those sections that are the profile author's choices, not facts that need a source: what is emulated
 * (browser and OS name and version), settings and preferences.
 */
const USER_CHOICES: readonly string[][] = [
  'browser.name',
  'browser.version',
  'browser.channel',
  'browser.settings',
  'os.name',
  'os.version',
  'cpu.enforceCores',
  'gpu.powerPreference',
  'display.screens',
  'display.viewport',
  'display.orientation',
  'memory.enforceGB',
  'memory.diskGB',
  'fonts.addOns',
  'fonts.extra',
  'theme.colorScheme',
  'theme.contrast',
  'theme.forcedColors',
  'theme.contrastTheme',
  'theme.reducedMotion',
  'theme.reducedTransparency',
  'theme.invertedColors',
].map((p) => p.split('.'));

function startsWith(segs: PathSegments, prefix: PathSegments): boolean {
  return prefix.length <= segs.length && prefix.every((s, i) => segs[i] === s);
}

/** True when a value at `segs`, written in a profile file, needs a provenance entry. */
export function needsProvenance(segs: PathSegments): boolean {
  const [section] = segs;
  if (section === undefined || !FACT_SECTIONS.has(section)) return false;
  if (segs.length === 2 && segs[1] === 'ref') return false;
  return !USER_CHOICES.some((p) => startsWith(segs, p));
}

const isDirective = (v: Record<string, unknown>) => Object.keys(v).some((k) => k.startsWith('$'));

/**
 * The values a profile file writes, as paths: scalars, arrays, `null` deletions and merge-directive objects
 * (`{ "$append": [...] }`, `{ "$replace": true, ... }`) are leaves; other objects are walked.
 */
export function ownValuePaths(profile: Readonly<Record<string, unknown>>): string[][] {
  const out: string[][] = [];
  const walk = (v: unknown, segs: string[]) => {
    if (isPlainObject(v) && !isDirective(v) && Object.keys(v).length > 0) {
      for (const [k, child] of Object.entries(v)) walk(child, [...segs, k]);
      return;
    }
    out.push(segs);
  };
  for (const [k, v] of Object.entries(profile)) if (!FILE_ONLY_KEYS.has(k)) walk(v, [k]);
  return out;
}

/** Deletes the value at `segs` and any object left empty above it. */
function removeAt(root: Record<string, unknown>, segs: PathSegments): void {
  const parents: Record<string, unknown>[] = [root];
  let cur: unknown = root;
  for (const seg of segs.slice(0, -1)) {
    if (!isPlainObject(cur)) return;
    cur = cur[seg];
    if (!isPlainObject(cur)) return;
    parents.push(cur);
  }
  for (let i = segs.length - 1; i >= 0; i--) {
    const parent = parents[i] as Record<string, unknown>;
    delete parent[segs[i] as string];
    if (i === 0 || Object.keys(parent).length > 0) break;
  }
}

function setPath(root: Record<string, unknown>, segs: PathSegments, value: unknown): void {
  let cur = root;
  for (const seg of segs.slice(0, -1)) {
    const next = cur[seg];
    if (isPlainObject(next) && !isDirective(next)) cur = next;
    else {
      const created: Record<string, unknown> = {};
      cur[seg] = created;
      cur = created;
    }
  }
  cur[segs[segs.length - 1] as string] = value;
}

type ProvenanceMap = Record<string, ProvenanceEntry>;

function provenanceMap(profile: Readonly<Record<string, unknown>>): ProvenanceMap {
  return isPlainObject(profile.provenance) ? (profile.provenance as ProvenanceMap) : {};
}

/** True when the file's provenance map has an entry at `segs` or an ancestor of it. */
function hasProvenance(map: ProvenanceMap, segs: PathSegments): boolean {
  return Object.keys(map).some((k) => startsWith(segs, parsePath(k)));
}

/** True when a provenance key names a path the file writes: the path, something under it, or a leaf above it. */
function provenanceTargetsValue(profile: Readonly<Record<string, unknown>>, key: string): boolean {
  let cur: unknown = profile;
  for (const seg of parsePath(key)) {
    if (!isPlainObject(cur) || isDirective(cur)) return true;
    if (!(seg in cur)) return false;
    cur = cur[seg];
  }
  return true;
}

const finding = (check: string, message: string, path?: string): LintFinding => {
  const c = CHECKS.get(check) as LintCheck;
  return { check, severity: c.severity, ...(path === undefined ? {} : { path }), message, fixable: c.fixable };
};

interface Redundant {
  segs: string[];
  source: string;
}

interface Analysis {
  raw?: Record<string, unknown>;
  findings: LintFinding[];
  rules?: RulesResult;
  redundant: Redundant[];
  orphans: string[];
  ruleFixes: Violation[];
}

function describeFormat(text: string): string {
  const problems: string[] = [];
  if (text.includes('\r\n')) problems.push('CRLF line endings');
  if (!text.endsWith('\n')) problems.push('no final newline');
  if (problems.length === 0) problems.push('not 2-space indented JSON');
  return problems.join(', ');
}

async function analyse(text: string, options: LintOptions): Promise<Analysis> {
  const result: Analysis = { findings: [], redundant: [], orphans: [], ruleFixes: [] };
  const { findings } = result;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    findings.push(finding('lint.json', `not valid JSON: ${(e as Error).message}`));
    return result;
  }
  if (!isPlainObject(parsed)) {
    findings.push(finding('lint.json', 'a profile file is a JSON object'));
    return result;
  }
  const raw = parsed;
  result.raw = raw;

  // Schema: unknown keys separately, so typos read as such.
  let schemaOk = true;
  try {
    const checked = Profile.safeParse(migrateProfile(raw, options.file), parseContext(Profile));
    if (!checked.success) {
      schemaOk = false;
      for (const issue of checked.error.issues) {
        if (issue.code === 'unrecognized_keys') {
          for (const key of issue.keys) {
            const path = formatPath([...issue.path.map(String), key]);
            findings.push(finding('lint.unknown-field', `unknown key "${key}"`, path));
          }
          continue;
        }
        for (const i of toSchemaIssues([issue])) findings.push(finding('lint.schema', i.message, i.path || undefined));
      }
    }
  } catch (e) {
    schemaOk = false;
    findings.push(finding('lint.schema', (e as Error).message));
  }

  const id = typeof raw.id === 'string' ? raw.id : undefined;
  if (options.file !== undefined && id !== undefined && basename(options.file) !== `${id}.json`) {
    findings.push(finding('lint.file-name', `the file name should be ${id}.json`));
  }
  if (text !== formatJson(raw)) findings.push(finding('lint.format', describeFormat(text)));
  for (const at of keyOrderIssues(raw)) {
    findings.push(
      finding(
        'lint.key-order',
        at === '(root)' ? 'top-level keys are not in the canonical order' : `"ref" is not the first key of ${at}`,
        at === '(root)' ? undefined : at,
      ),
    );
  }

  const map = provenanceMap(raw);
  for (const key of Object.keys(map)) {
    if (!provenanceTargetsValue(raw, key)) {
      result.orphans.push(key);
      findings.push(finding('lint.provenance-orphan', 'provenance entry for a path this file does not set', key));
    }
  }
  const leaves = ownValuePaths(raw);
  for (const segs of leaves) {
    if (needsProvenance(segs) && !hasProvenance(map, segs)) {
      findings.push(
        finding(
          'lint.provenance-missing',
          'hand-written value without a provenance entry (add one under "provenance" naming its record)',
          formatPath(segs),
        ),
      );
    }
  }
  if (!schemaOk) return result;

  let resolution: Resolution;
  try {
    resolution = await resolveProfile(raw as Profile, { repository: options.repository, check: false });
  } catch (e) {
    findings.push(finding('lint.resolve', (e as Error).message));
    return result;
  }
  result.rules = checkResolved(resolution.resolved, options.rules ? { only: options.rules } : {});
  result.ruleFixes = result.rules.violations.filter((v) => v.fix !== undefined);

  // Redundant values: removing the value leaves the resolved profile unchanged, and what remains there comes from a
  // part or an extends ancestor (not a built-in default, which a profile may pin on purpose).
  for (const segs of leaves) {
    const reduced = clone(raw);
    removeAt(reduced, segs);
    let other: Resolution;
    try {
      other = await resolveProfile(reduced as Profile, { repository: options.repository, check: false });
    } catch {
      continue;
    }
    if (!deepEqual(other.value, resolution.value)) continue;
    const step = provenanceAt(other.resolved, segs)?.chain[0];
    if (step === undefined || (step.layer !== 'part' && step.layer !== 'extends')) continue;
    result.redundant.push({ segs, source: step.label });
    findings.push(finding('lint.redundant', `same value as ${step.label} gives`, formatPath(segs)));
  }
  return result;
}

/** Applies the fixes an analysis found; returns the change lines. */
function applyFixes(raw: Record<string, unknown>, analysis: Analysis): string[] {
  const changes: string[] = [];
  const map = (): ProvenanceMap => {
    if (!isPlainObject(raw.provenance)) raw.provenance = {};
    return raw.provenance as ProvenanceMap;
  };
  for (const v of analysis.ruleFixes) {
    const fix = v.fix ?? {};
    const trial = clone(raw);
    for (const [path, value] of Object.entries(fix)) setPath(trial, parsePath(path), value);
    if (!Profile.safeParse(trial).success) {
      changes.push(`not applied: the fix of ${v.rule} (${Object.keys(fix).join(', ')}) does not pass the schema`);
      continue;
    }
    for (const [path, value] of Object.entries(fix)) {
      setPath(raw, parsePath(path), value);
      map()[path] = { record: v.cites[0] ?? v.rule, note: `set by devicelab profile lint --fix (rule ${v.rule})` };
      changes.push(`set ${path} = ${JSON.stringify(value)} (rule ${v.rule})`);
    }
  }
  for (const r of analysis.redundant) {
    const path = formatPath(r.segs);
    removeAt(raw, r.segs);
    const m = provenanceMap(raw);
    if (path in m) delete m[path];
    changes.push(`removed ${path} (same value as ${r.source} gives)`);
  }
  for (const key of analysis.orphans) {
    const m = provenanceMap(raw);
    if (key in m) {
      delete m[key];
      changes.push(`removed provenance entry ${key} (no value at that path in this file)`);
    }
  }
  if (isPlainObject(raw.provenance) && Object.keys(raw.provenance).length === 0) delete raw.provenance;
  return changes;
}

/**
 * Lints one profile file's text.
 *
 * ```ts
 * const r = await lintProfile(await readFile(file, 'utf8'), { repository, file, fix: true });
 * if (r.fixed !== undefined) await writeFile(file, r.fixed);
 * ```
 */
export async function lintProfile(text: string, options: LintOptions): Promise<LintResult> {
  let analysis = await analyse(text, options);
  const changes: string[] = [];
  let current = text;
  if (options.fix && analysis.raw !== undefined) {
    // Fixes can enable each other (a rule fix may make a value redundant), so repeat until nothing changes.
    for (let pass = 0; pass < 4 && analysis.raw !== undefined; pass++) {
      const raw = clone(analysis.raw);
      const made = applyFixes(raw, analysis);
      const next = formatProfileFile(raw);
      const applied = made.filter((c) => !c.startsWith('not applied'));
      if (next === current) {
        changes.push(...made.filter((c) => !changes.includes(c)));
        break;
      }
      if (pass === 0 && current !== formatJson(analysis.raw)) changes.push('reformatted (2-space JSON, LF)');
      if (keyOrderIssues(analysis.raw).length > 0 && !changes.includes('reordered keys'))
        changes.push('reordered keys');
      changes.push(...made);
      current = next;
      analysis = await analyse(current, options);
      if (applied.length === 0) break;
    }
  }
  const errors = analysis.findings.some((f) => f.severity === 'error');
  const id = typeof analysis.raw?.id === 'string' ? analysis.raw.id : undefined;
  return {
    ...(id === undefined ? {} : { id }),
    findings: analysis.findings,
    ...(analysis.rules === undefined ? {} : { rules: analysis.rules }),
    ok: !errors && (analysis.rules?.ok ?? true),
    ...(options.fix && current !== text ? { fixed: current } : {}),
    changes,
  };
}
