// Packaging check (plans/09-developer-experience-and-release.md, "Release engineering").
// Runs `pnpm pack --dry-run --json` for every workspace package and checks the file list that would be published:
//   - required: package.json, a README, a LICENSE (pnpm adds the workspace root LICENSE when the package has none),
//     built output under dist/, and every file named by main, types, bin and exports;
//   - forbidden: tests, fixtures, TypeScript sources, source maps, .tsbuildinfo, .turbo, node_modules, tsconfig files
//     and tarballs.
// Nothing is published (every package is still private); this only keeps the files fields honest.
// Needs a build first (`pnpm turbo run build`). Usage: node tools/pack-check/index.mjs [package-dir-name...]
import { execFileSync, execSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PACKAGES_DIR = path.join(ROOT, 'packages');

/** Packages that ship source maps on purpose (none yet). Source maps point at src/, which is not published. */
const SHIPS_SOURCE_MAPS = new Set();

const FORBIDDEN = [
  [/(^|\/)(test|tests|__tests__|fixtures?|__fixtures__)(\/|$)/, 'test or fixture directory'],
  [/\.(test|spec)\.[cm]?[jt]sx?$/, 'test file'],
  [/(^|\/)\.turbo(\/|$)/, '.turbo directory'],
  [/(^|\/)node_modules(\/|$)/, 'node_modules'],
  [/\.tsbuildinfo$/, 'TypeScript build info'],
  [/(^|\/)tsconfig[^/]*\.json$/, 'tsconfig file'],
  [/(?<!\.d)\.[cm]?tsx?$/, 'TypeScript source'],
  [/\.tgz$/, 'tarball'],
];
const SOURCE_MAP = /\.map$/;

const PACK_ARGS = ['pack', '--dry-run', '--json'];

/** Runs pnpm: the binary that started this script when run through pnpm, otherwise pnpm from PATH. */
function runPnpm(cwd) {
  const options = { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true };
  const execPath = process.env.npm_execpath;
  if (execPath && /pnpm/i.test(path.basename(execPath))) {
    return /\.[cm]?js$/.test(execPath)
      ? execFileSync(process.execPath, [execPath, ...PACK_ARGS], options)
      : execFileSync(execPath, PACK_ARGS, options);
  }
  // pnpm on Windows is a .cmd shim, which only a shell can start.
  if (process.platform === 'win32') return execSync(`pnpm ${PACK_ARGS.join(' ')}`, options);
  return execFileSync('pnpm', PACK_ARGS, options);
}

function packFiles(dir) {
  const out = runPnpm(dir);
  const start = out.indexOf('{');
  if (start < 0) throw new Error(`no JSON in pnpm pack output:\n${out}`);
  const result = JSON.parse(out.slice(start));
  return result.files.map((f) => f.path.replace(/\\/g, '/').replace(/^\.\//, ''));
}

/** Every file path named by main, types, bin and exports (wildcard export targets are checked as prefixes). */
function declaredEntries(pkg) {
  const out = [];
  const add = (v) => {
    if (typeof v === 'string') out.push(v.replace(/^\.\//, ''));
    else if (Array.isArray(v)) v.forEach(add);
    else if (v && typeof v === 'object') Object.values(v).forEach(add);
  };
  add(pkg.main);
  add(pkg.types);
  add(pkg.bin);
  add(pkg.exports);
  return [...new Set(out)];
}

function check(name) {
  const dir = path.join(PACKAGES_DIR, name);
  const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const problems = [];
  let files;
  try {
    files = packFiles(dir);
  } catch (e) {
    return { name: pkg.name, files: [], problems: [`pnpm pack failed: ${e.stderr || e.message}`] };
  }
  const has = (re) => files.some((f) => re.test(f));

  if (!files.includes('package.json')) problems.push('package.json missing');
  if (!has(/^readme(\.[a-z]+)?$/i)) problems.push('README missing');
  if (!has(/^(license|licence)(\.[a-z]+)?$/i)) problems.push('LICENSE missing');
  if (!has(/^dist\//)) problems.push('no files under dist/ (build first)');
  for (const entry of declaredEntries(pkg)) {
    const ok = entry.includes('*')
      ? files.some((f) => f.startsWith(entry.slice(0, entry.indexOf('*'))))
      : files.includes(entry);
    if (!ok) problems.push(`entry point not packed: ${entry}`);
  }
  for (const f of files) {
    for (const [re, what] of FORBIDDEN) if (re.test(f)) problems.push(`${what}: ${f}`);
    if (SOURCE_MAP.test(f) && !SHIPS_SOURCE_MAPS.has(pkg.name)) problems.push(`source map: ${f}`);
  }
  return { name: pkg.name, files, problems };
}

const requested = process.argv.slice(2);
const names = (
  requested.length > 0
    ? requested
    : readdirSync(PACKAGES_DIR).filter((d) => existsSync(path.join(PACKAGES_DIR, d, 'package.json')))
).sort();

let failed = 0;
for (const name of names) {
  const r = check(name);
  const dist = r.files.filter((f) => f.startsWith('dist/')).length;
  const other = r.files.filter((f) => !f.startsWith('dist/'));
  if (r.problems.length === 0) {
    console.log(`ok    ${r.name}: ${r.files.length} files (${dist} in dist/; also ${other.join(', ')})`);
  } else {
    failed++;
    console.log(`FAIL  ${r.name}: ${r.files.length} files`);
    const shown = r.problems.slice(0, 20);
    for (const p of shown) console.log(`        ${p}`);
    if (r.problems.length > shown.length) console.log(`        ... and ${r.problems.length - shown.length} more`);
  }
}
console.log(`\npack check: ${names.length - failed} of ${names.length} packages ok`);
process.exitCode = failed > 0 ? 1 : 0;
