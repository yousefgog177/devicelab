// Release check (plans/09-developer-experience-and-release.md, "Release engineering"; docs/release.md).
// Runs every gate a release needs and reports each one. It only reports: it never bumps, commits, tags or publishes.
//
// Usage: node tools/release/check.mjs [--only a,b] [--skip a,b] [--tag <tag>] [--list] [--verbose]
//   (root script: pnpm release:check)
//   --tag <tag>  the release tag being checked (v<semver> or data-<YYYY.M.D>); defaults to GITHUB_REF_NAME when the
//                workflow runs on a tag push
//   --verbose    print the full output of every command, not only the tail of a failing one
// Exit code 1 when any gate fails.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CHANGELOG,
  CODE_TAG,
  checkVersionInvariants,
  DATA_TAG,
  displayDateVersion,
  git,
  ROOT,
  readPackages,
} from './lib.mjs';

const args = process.argv.slice(2);
const optionValue = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const listOpt = (name) => (optionValue(name) ?? '').split(',').filter(Boolean);
const only = listOpt('--only');
const skip = listOpt('--skip');
const verbose = args.includes('--verbose');
const tag = optionValue('--tag') ?? (process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME : null);

// --- command runner ------------------------------------------------------------------------------------------------

/** Runs a command from the repository root; returns { ok, output }. pnpm goes through a shell on Windows (.cmd shim). */
function run(cmd, cmdArgs) {
  let file = cmd;
  let argv = cmdArgs;
  let shell = false;
  if (cmd === 'pnpm') {
    const execPath = process.env.npm_execpath;
    if (execPath && /pnpm/i.test(path.basename(execPath)) && /\.[cm]?js$/.test(execPath)) {
      file = process.execPath;
      argv = [execPath, ...cmdArgs];
    } else if (process.platform === 'win32') {
      shell = true;
    }
  } else if (cmd === 'node') {
    file = process.execPath;
  }
  const r = spawnSync(file, argv, {
    cwd: ROOT,
    encoding: 'utf8',
    shell,
    maxBuffer: 512 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, FORCE_COLOR: '0', TURBO_TELEMETRY_DISABLED: '1' },
  });
  const output = `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? `\n${r.error.message}` : ''}`;
  return { ok: r.status === 0 && !r.error, output };
}

function tail(text, n = 40) {
  const lines = text.replace(/\s+$/, '').split('\n');
  return lines.length > n
    ? [`... (${lines.length - n} earlier lines)`, ...lines.slice(-n)].join('\n')
    : lines.join('\n');
}

function commandGate(cmd, cmdArgs, needs = []) {
  return (results) => {
    for (const dep of needs) {
      if (results.get(dep)?.status !== 'pass') return { status: 'skip', detail: `needs a passing "${dep}" gate` };
    }
    const r = run(cmd, cmdArgs);
    return { status: r.ok ? 'pass' : 'fail', detail: r.ok ? '' : tail(r.output), output: r.output };
  };
}

// --- static gates --------------------------------------------------------------------------------------------------

function workingTree() {
  const status = git(['status', '--porcelain', '--untracked-files=normal']).replace(/\s+$/, '');
  if (!status) return { status: 'pass', detail: 'no uncommitted or untracked files' };
  const lines = status.split('\n');
  const shown = lines.slice(0, 15).join('\n');
  return {
    status: 'fail',
    detail: `${lines.length} uncommitted or untracked path(s); a release is cut from a committed tree:\n${shown}${
      lines.length > 15 ? `\n... and ${lines.length - 15} more` : ''
    }`,
  };
}

function versions() {
  const { codeVersion, dataVersions, problems } = checkVersionInvariants();
  const summary = `code ${codeVersion ?? '(mixed)'}; ${Object.entries(dataVersions)
    .map(([n, v]) => `${n} ${v}`)
    .join(', ')}`;
  if (problems.length) return { status: 'fail', detail: `${summary}\n${problems.join('\n')}` };
  return { status: 'pass', detail: `${summary}; internal ranges workspace:*; every package private` };
}

function tagMatches() {
  if (!tag) return { status: 'skip', detail: 'no release tag given (--tag, or a tag push in the workflow)' };
  const { codeVersion, dataVersions } = checkVersionInvariants();
  const code = CODE_TAG.exec(tag);
  if (code) {
    return code[1] === codeVersion
      ? { status: 'pass', detail: `${tag} matches the code packages' version` }
      : { status: 'fail', detail: `${tag} does not match the code packages' version ${codeVersion}` };
  }
  const data = DATA_TAG.exec(tag);
  if (data) {
    const off = Object.entries(dataVersions).filter(([, v]) => v !== data[1]);
    return off.length
      ? { status: 'fail', detail: `${tag} does not match ${off.map(([n, v]) => `${n}@${v}`).join(', ')}` }
      : { status: 'pass', detail: `${tag} matches the data packages' version` };
  }
  return { status: 'fail', detail: `"${tag}" is neither v<semver> nor data-<YYYY.M.D>` };
}

function changelogEntry() {
  if (!existsSync(CHANGELOG))
    return { status: 'fail', detail: 'CHANGELOG.md is missing (node tools/release/changelog.mjs)' };
  const text = readFileSync(CHANGELOG, 'utf8');
  const headings = new Set([...text.matchAll(/^## (.+?)(?: \(\d{4}-\d{2}-\d{2}\))?$/gm)].map((m) => m[1]));
  const wanted = [];
  const { codeVersion, dataVersions } = checkVersionInvariants();
  const data = tag ? DATA_TAG.exec(tag) : null;
  if (data) {
    wanted.push(`Data ${displayDateVersion(data[1])}`);
  } else {
    if (codeVersion === '0.0.0') {
      return {
        status: 'fail',
        detail:
          'the code packages are at 0.0.0, the never-released placeholder: bump with tools/release/version.mjs and ' +
          'label the section with tools/release/changelog.mjs --release <version>',
      };
    }
    wanted.push(codeVersion);
  }
  const missing = wanted.filter((h) => !headings.has(h));
  if (missing.length) {
    return {
      status: 'fail',
      detail: `no "## ${missing.join('", "## ')}" section in CHANGELOG.md (data versions now: ${Object.values(
        dataVersions,
      ).join(', ')})`,
    };
  }
  return { status: 'pass', detail: `CHANGELOG.md has "## ${wanted.join('", "## ')}"` };
}

function packageMetadata() {
  const problems = [];
  const rootPkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const rootLicense = existsSync(path.join(ROOT, 'LICENSE'));
  if (!rootLicense) problems.push('the repository has no LICENSE file');
  const all = [{ name: '(root)', license: rootPkg.license, private: rootPkg.private, dirPath: ROOT }].concat(
    readPackages().map((p) => ({ ...p, dirPath: path.join(ROOT, 'packages', p.dir) })),
  );
  let publishable = 0;
  for (const p of all) {
    if (!p.license) problems.push(`${p.name}: no "license" field`);
    else if (/UNLICENSED/i.test(p.license)) problems.push(`${p.name}: "license" is ${p.license}`);
    if (p.private === true) continue;
    publishable++;
    const files = existsSync(p.dirPath) ? new Set(readdirLower(p.dirPath)) : new Set();
    if (![...files].some((f) => f.startsWith('readme'))) problems.push(`${p.name}: not private and has no README`);
    // pnpm pack adds the workspace root LICENSE to a package that has none (see tools/pack-check/index.mjs).
    if (![...files].some((f) => f.startsWith('license')) && !rootLicense) {
      problems.push(`${p.name}: not private and has no LICENSE`);
    }
  }
  if (problems.length) return { status: 'fail', detail: problems.join('\n') };
  return {
    status: 'pass',
    detail: `${all.length - 1} packages, ${publishable} not private; no UNLICENSED; root licence ${rootPkg.license}`,
  };
}

function readdirLower(dir) {
  try {
    return readdirSync(dir).map((f) => f.toLowerCase());
  } catch {
    return [];
  }
}

// --- machine-specific paths and names ------------------------------------------------------------------------------

/** User-name segments that are obviously placeholders in tests and docs, not a real machine's user. */
const PLACEHOLDER_USERS = new Set([
  'someone',
  'u',
  'user',
  'username',
  'alice',
  'bob',
  'example',
  'example-user',
  'me',
  'you',
  'name',
  'runner',
  'linuxbrew',
  'public',
  'default',
  'shared',
]);
const isPlaceholder = (seg) => PLACEHOLDER_USERS.has(seg.toLowerCase()) || /^[<${%*[.]/.test(seg);

const SEG = String.raw`([^\\/\s"'\x60<>()\[\]]+)`;
const SEP = String.raw`(?:\\\\|\\|/)+`;
const PATH_PATTERNS = [
  ['Windows user profile path', new RegExp(String.raw`\b[A-Za-z]:${SEP}Users${SEP}${SEG}`, 'g')],
  ['Git Bash user profile path', new RegExp(String.raw`(?<![\w.-])/[a-zA-Z]/Users/${SEG}`, 'g')],
  ['home directory path', new RegExp(String.raw`(?<![\w.:-])/home/${SEG}`, 'g')],
  ['macOS user directory path', new RegExp(String.raw`(?<![\w.:-])/Users/${SEG}`, 'g')],
];

/** This machine's names from the environment; too-short or generic names are left out (they match everywhere). */
function environmentNames() {
  const names = new Set();
  const add = (v) => {
    if (typeof v !== 'string') return;
    const s = v.trim();
    if (s.length >= 5 && !isPlaceholder(s) && !/^(localhost|runner|ubuntu|windows|admin)$/i.test(s)) names.add(s);
  };
  add(os.hostname());
  add(process.env.COMPUTERNAME);
  add(process.env.HOSTNAME);
  add(process.env.USERDOMAIN);
  try {
    add(os.userInfo().username);
  } catch {}
  add(process.env.USERNAME);
  add(process.env.USER);
  return [...names];
}

function machinePaths() {
  const files = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean);
  const names = environmentNames();
  const namePatterns = names.map(
    (n) => new RegExp(`(?<![\\w-])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'i'),
  );
  const findings = new Map();
  let scanned = 0;
  for (const rel of files) {
    const abs = path.join(ROOT, rel);
    let buf;
    try {
      buf = readFileSync(abs);
    } catch {
      continue; // deleted in the working tree
    }
    if (buf.subarray(0, 8000).includes(0)) continue; // binary
    scanned++;
    const lines = buf.toString('utf8').split('\n');
    lines.forEach((line, i) => {
      const hits = [];
      for (const [label, re] of PATH_PATTERNS) {
        for (const m of line.matchAll(re)) if (!isPlaceholder(m[1])) hits.push(label);
      }
      namePatterns.forEach((re) => {
        if (re.test(line)) hits.push('this machine\u2019s host or user name');
      });
      if (!hits.length) return;
      if (!findings.has(rel)) findings.set(rel, []);
      findings.get(rel).push({ line: i + 1, what: [...new Set(hits)].join(', ') });
    });
  }
  const scope = `${scanned} tracked or untracked (not ignored) text files; ${names.length} environment name(s) checked`;
  if (!findings.size) return { status: 'pass', detail: `${scope}; no machine-specific paths or names` };
  const out = [...findings].map(([file, hits]) => {
    const first = hits
      .slice(0, 3)
      .map((h) => `${h.line} (${h.what})`)
      .join('; ');
    return `${file}: ${hits.length} line(s), e.g. line ${first}`;
  });
  return {
    status: 'fail',
    detail: `${scope}; ${findings.size} file(s) with machine-specific paths or names:\n${out.join('\n')}`,
  };
}

function gpuDataset(results) {
  if (!existsSync(path.join(ROOT, 'tools', 'collectors', 'node_modules', 'ajv'))) {
    return {
      status: 'fail',
      detail: 'tools/collectors dependencies missing: run `npm ci --ignore-scripts` in tools/collectors',
    };
  }
  return commandGate('node', ['tools/collectors/gpu-dataset/validate.mjs'])(results);
}

// --- gates ---------------------------------------------------------------------------------------------------------

const GATES = [
  ['working-tree', 'Clean working tree', workingTree],
  ['versions', 'Versions: code lockstep, data dates, workspace:* ranges, private', versions],
  ['tag', 'Release tag matches the package versions', tagMatches],
  ['changelog', 'CHANGELOG.md has an entry for the version', changelogEntry],
  ['package-metadata', 'Licence, README and LICENSE for anything not private', packageMetadata],
  ['machine-paths', 'No machine-specific paths or names in committable files', machinePaths],
  [
    'build-test-typecheck',
    'pnpm turbo run build test typecheck',
    commandGate('pnpm', ['turbo', 'run', 'build', 'test', 'typecheck']),
  ],
  ['biome', 'pnpm exec biome check .', commandGate('pnpm', ['exec', 'biome', 'check', '.'])],
  ['pack-check', 'pnpm run pack:check', commandGate('pnpm', ['run', 'pack:check'], ['build-test-typecheck'])],
  [
    'docs-cli',
    'docs:cli --check',
    commandGate('node', ['tools/docs/cli-reference.mjs', '--check'], ['build-test-typecheck']),
  ],
  [
    'docs-errors',
    'docs:errors --check',
    commandGate('node', ['tools/docs/error-reference.mjs', '--check'], ['build-test-typecheck']),
  ],
  ['gpu-dataset', 'GPU dataset validation', gpuDataset],
];

if (args.includes('--list')) {
  for (const [id, title] of GATES) console.log(`${id.padEnd(22)} ${title}`);
  process.exit(0);
}
for (const id of [...only, ...skip]) {
  if (!GATES.some(([g]) => g === id)) {
    console.error(`release check: unknown gate "${id}" (see --list)`);
    process.exit(2);
  }
}

console.log(`release check${tag ? ` for ${tag}` : ''}: reports only; nothing is tagged or published\n`);
const results = new Map();
for (const [id, title, fn] of GATES) {
  if ((only.length && !only.includes(id)) || skip.includes(id)) {
    results.set(id, { status: 'skip', detail: 'not selected' });
    continue;
  }
  const started = Date.now();
  let r;
  try {
    r = fn(results);
  } catch (e) {
    r = { status: 'fail', detail: e.stack ?? String(e) };
  }
  r.seconds = ((Date.now() - started) / 1000).toFixed(1);
  results.set(id, r);
  console.log(`${r.status.toUpperCase().padEnd(4)} ${id} - ${title} (${r.seconds}s)`);
  if (verbose && r.output) console.log(r.output.replace(/^/gm, '     | '));
  if (r.detail) console.log(r.detail.replace(/^/gm, '     '));
}

const counts = { pass: 0, fail: 0, skip: 0 };
for (const r of results.values()) counts[r.status]++;
const failed = [...results].filter(([, r]) => r.status === 'fail').map(([id]) => id);
console.log(
  `\n${counts.pass} passed, ${counts.fail} failed, ${counts.skip} skipped${failed.length ? `: ${failed.join(', ')}` : ''}`,
);
process.exit(failed.length ? 1 : 0);
