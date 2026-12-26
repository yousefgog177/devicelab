// Version bump for a release (plans/09-developer-experience-and-release.md, "Versioning" and "Cadence").
//
//   node tools/release/version.mjs <fix|feature|breaking|patch|minor|major|X.Y.Z> [--dry-run]
//       Code release: every code package moves to the same next version (lockstep).
//   node tools/release/version.mjs data [--date YYYY-MM-DD] [--dry-run]
//       Data release: @devicelab/profiles and @devicelab/surface move to the date version (default: today, UTC).
//   node tools/release/version.mjs --show
//       Prints the current versions and checks the invariants; changes nothing.
//
// Rules (see docs/release.md):
//   - Code packages are versioned in lockstep with semver. `devicelab` depends on `@devicelab/*` through
//     `workspace:*`, which pnpm publishes as the exact version, so users install one version number.
//   - Before 1.0: breaking -> minor, feature -> minor, fix -> patch. `major` is refused while the version is 0.x;
//     1.0.0 is passed explicitly when the owner decides the API is stable. From 1.0: breaking -> major.
//   - The scheduled 4-weekly code release is a minor release (`feature` or `minor`); patch releases ship as needed.
//   - Data packages use a date version, YYYY.M.D in package.json (plans/09 writes 2027.03.02; npm forbids leading
//     zeros). A second data release on the same date is refused.
// Only the "version" field changes. `private: true`, the `workspace:*` ranges and the rest of each file stay as they
// are. Nothing is committed, tagged or published.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  checkVersionInvariants,
  compareVersions,
  dateVersion,
  displayDateVersion,
  isDataPackage,
  nextCodeVersion,
  parseVersion,
  ROOT,
  readPackages,
  todayIso,
  withVersion,
} from './lib.mjs';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const show = args.includes('--show');
const dateIdx = args.indexOf('--date');
const date = dateIdx >= 0 ? args[dateIdx + 1] : null;
const positional = args.filter((a, i) => !a.startsWith('--') && (dateIdx < 0 || i !== dateIdx + 1));
const request = positional[0];

function fail(message) {
  console.error(`version: ${message}`);
  process.exit(1);
}

const packages = readPackages();
const before = checkVersionInvariants(packages);

if (show || !request) {
  console.log(`code packages (lockstep): ${before.codeVersion ?? '(not in lockstep)'}`);
  for (const [name, v] of Object.entries(before.dataVersions)) {
    console.log(`data package ${name}: ${v}${v === '0.0.0' ? ' (not released yet)' : ` (${displayDateVersion(v)})`}`);
  }
  for (const p of before.problems) console.log(`problem: ${p}`);
  if (!request && !show) {
    console.log(
      '\nusage: node tools/release/version.mjs <fix|feature|breaking|patch|minor|major|X.Y.Z|data> [--dry-run]',
    );
  }
  process.exit(before.problems.length ? 1 : 0);
}

if (before.problems.length) {
  fail(`fix these before bumping:\n  ${before.problems.join('\n  ')}`);
}

let targets;
let next;
if (request === 'data') {
  next = dateVersion(date ?? todayIso());
  targets = packages.filter(isDataPackage);
  for (const p of targets) {
    if (p.version === next) fail(`${p.name} is already at ${next}: one data release per date`);
    if (p.version !== '0.0.0' && compareVersions(parseVersion(next), parseVersion(p.version)) < 0) {
      fail(`${next} is older than ${p.name}@${p.version}`);
    }
  }
} else {
  try {
    next = nextCodeVersion(before.codeVersion, request).version;
  } catch (e) {
    fail(e.message);
  }
  targets = packages.filter((p) => !isDataPackage(p));
}

const kind = request === 'data' ? `data release ${displayDateVersion(next)}` : `code release (${request})`;
console.log(`${dryRun ? '[dry run] ' : ''}${kind}: ${targets.length} package(s) -> ${next}`);
const updated = [];
for (const p of targets) {
  const text = withVersion(p.text, next);
  console.log(`  ${path.relative(ROOT, p.file).replace(/\\/g, '/')}  ${p.name}  ${p.version} -> ${next}`);
  updated.push({ ...p, text, version: next, json: JSON.parse(text) });
}

// Re-check the invariants on the result before anything is written.
const after = checkVersionInvariants(packages.map((p) => updated.find((u) => u.name === p.name) ?? p));
if (after.problems.length) fail(`the bump would break an invariant:\n  ${after.problems.join('\n  ')}`);

if (dryRun) {
  console.log('[dry run] nothing written');
} else {
  for (const p of updated) writeFileSync(p.file, p.text);
  const tag = request === 'data' ? `data-${next}` : `v${next}`;
  console.log(`written. Next: node tools/release/changelog.mjs --release ${next}, review, commit, then tag ${tag}`);
}
