// Shared helpers for the release tools (plans/09-developer-experience-and-release.md, "Release engineering").
// No dependencies: Node built-ins and git only.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PACKAGES_DIR = path.join(ROOT, 'packages');
export const CHANGELOG = path.join(ROOT, 'CHANGELOG.md');

/**
 * Data packages (plans/09 "Versioning"): versioned by release date and released on their own schedule, so data
 * updates don't force code releases. Every other workspace package is a code package; code packages move in lockstep
 * so that `devicelab`, which pins its `@devicelab/*` dependencies, installs as one version number.
 */
export const DATA_PACKAGES = new Set(['@devicelab/profiles', '@devicelab/surface']);

/** Dependency fields whose internal entries must stay `workspace:*`. */
export const DEP_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

/** Every workspace package: { dir, file, name, version, private, license, json, text }. Sorted by directory name. */
export function readPackages() {
  return readdirSync(PACKAGES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(path.join(PACKAGES_DIR, d.name, 'package.json')))
    .map((d) => d.name)
    .sort()
    .map((dir) => {
      const file = path.join(PACKAGES_DIR, dir, 'package.json');
      const text = readFileSync(file, 'utf8');
      const json = JSON.parse(text);
      return {
        dir,
        file,
        name: json.name,
        version: json.version,
        private: json.private,
        license: json.license,
        json,
        text,
      };
    });
}

export function isDataPackage(pkg) {
  return DATA_PACKAGES.has(pkg.name);
}

// --- versions ------------------------------------------------------------------------------------------------------

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/;

export function parseVersion(v) {
  const m = SEMVER.exec(v ?? '');
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ?? null };
}

/**
 * Change kinds and what they bump. Before 1.0 the public API is not stable yet (plans/09: "stable APIs follow
 * semver"), so a breaking change bumps the minor and everything else the patch; from 1.0 on, the usual semver
 * meaning applies. The scheduled 4-weekly code release is a minor release; patch releases ship as needed between.
 */
export const KINDS = {
  breaking: { pre1: 'minor', post1: 'major' },
  feature: { pre1: 'minor', post1: 'minor' },
  fix: { pre1: 'patch', post1: 'patch' },
};

/** Returns { version, part } or throws with a message meant for the person running the release. */
export function nextCodeVersion(current, request) {
  const cur = parseVersion(current);
  if (!cur) throw new Error(`current code version "${current}" is not semver`);
  if (parseVersion(request)) {
    const next = parseVersion(request);
    if (compareVersions(next, cur) <= 0) throw new Error(`${request} is not newer than ${current}`);
    return { version: request, part: 'explicit' };
  }
  let part = request;
  if (KINDS[request]) part = cur.major === 0 ? KINDS[request].pre1 : KINDS[request].post1;
  if (!['major', 'minor', 'patch'].includes(part)) {
    throw new Error(`unknown bump "${request}": use fix, feature, breaking, patch, minor, major or an explicit X.Y.Z`);
  }
  if (part === 'major' && cur.major === 0) {
    throw new Error(
      'refusing a major bump before 1.0: breaking changes bump the minor while the version is 0.x, and 1.0.0 is ' +
        'a decision, not a bump (pass 1.0.0 explicitly when that decision is made)',
    );
  }
  if (cur.pre) {
    // 0.3.0-beta.1 + patch -> 0.3.0: the prerelease line ends in its own version.
    return { version: `${cur.major}.${cur.minor}.${cur.patch}`, part };
  }
  if (part === 'major') return { version: `${cur.major + 1}.0.0`, part };
  if (part === 'minor') return { version: `${cur.major}.${cur.minor + 1}.0`, part };
  return { version: `${cur.major}.${cur.minor}.${cur.patch + 1}`, part };
}

export function compareVersions(a, b) {
  for (const k of ['major', 'minor', 'patch']) if (a[k] !== b[k]) return a[k] - b[k];
  if (a.pre === b.pre) return 0;
  if (a.pre === null) return 1;
  if (b.pre === null) return -1;
  return a.pre < b.pre ? -1 : 1;
}

/**
 * Date version for data packages. plans/09 writes it as 2027.03.02; npm rejects leading zeros in a version, so the
 * package.json form is 2027.3.2 (the same date). Returns the npm form.
 */
export function dateVersion(isoDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!m) throw new Error(`"${isoDate}" is not a YYYY-MM-DD date`);
  return `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}`;
}

/** 2027.3.2 -> 2027.03.02, the form plans/09 and the changelog use. */
export function displayDateVersion(v) {
  const p = parseVersion(v);
  if (!p || p.major < 2000) return v;
  return `${p.major}.${String(p.minor).padStart(2, '0')}.${String(p.patch).padStart(2, '0')}`;
}

export function isDateVersion(v) {
  const p = parseVersion(v);
  return !!p && p.major >= 2000 && p.minor >= 1 && p.minor <= 12 && p.patch >= 1 && p.patch <= 31 && !p.pre;
}

export function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

/** Replaces only the top-level "version" value, so the rest of the file (formatting, key order) stays byte-identical. */
export function withVersion(text, version) {
  const re = /^(\s{2}"version":\s*")([^"]*)(")/m;
  if (!re.test(text)) throw new Error('no top-level "version" field');
  return text.replace(re, `$1${version}$3`);
}

/**
 * Checks the version invariants: code packages share one semver version, data packages carry a date version (or the
 * 0.0.0 placeholder before their first release), every internal dependency is `workspace:*` (pnpm turns it into the
 * exact version on publish, which is how `devicelab` pins a tested set), and every package stays private.
 * Returns { codeVersion, dataVersions, problems }.
 */
export function checkVersionInvariants(packages = readPackages()) {
  const problems = [];
  const names = new Set(packages.map((p) => p.name));
  const code = packages.filter((p) => !isDataPackage(p));
  const codeVersions = [...new Set(code.map((p) => p.version))];
  if (codeVersions.length !== 1) {
    problems.push(`code packages are not in lockstep: ${code.map((p) => `${p.name}@${p.version}`).join(', ')}`);
  }
  for (const p of code) if (!parseVersion(p.version)) problems.push(`${p.name}: version "${p.version}" is not semver`);
  const dataVersions = {};
  for (const p of packages.filter(isDataPackage)) {
    dataVersions[p.name] = p.version;
    if (p.version !== '0.0.0' && !isDateVersion(p.version)) {
      problems.push(`${p.name}: data packages use a date version (YYYY.M.D), found "${p.version}"`);
    }
  }
  for (const p of packages) {
    for (const field of DEP_FIELDS) {
      for (const [dep, range] of Object.entries(p.json[field] ?? {})) {
        if (names.has(dep) && range !== 'workspace:*') {
          problems.push(`${p.name}: ${field}.${dep} is "${range}", internal dependencies stay "workspace:*"`);
        }
      }
    }
    if (p.private !== true) problems.push(`${p.name}: "private" is not true`);
  }
  return { codeVersion: codeVersions.length === 1 ? codeVersions[0] : null, dataVersions, problems };
}

// --- git -----------------------------------------------------------------------------------------------------------

export function git(args, options = {}) {
  return execFileSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    ...options,
  });
}

/** Repository web URL from the root package.json (`git+https://github.com/o/r.git` -> `https://github.com/o/r`). */
export function repoUrl() {
  const root = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const url = typeof root.repository === 'string' ? root.repository : root.repository?.url;
  if (!url) return null;
  return url.replace(/^git\+/, '').replace(/\.git$/, '');
}

/** Release tags: `v<semver>` for code releases, `data-<YYYY.M.D>` for data releases. */
export const CODE_TAG = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
export const DATA_TAG = /^data-(\d{4}\.\d{1,2}\.\d{1,2})$/;
