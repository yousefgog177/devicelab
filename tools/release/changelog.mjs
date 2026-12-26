// CHANGELOG generator (plans/09-developer-experience-and-release.md, "Versioning": the release writes changelogs).
// Reads the git history and writes CHANGELOG.md: one section per release tag, newest first, and an "Unreleased"
// section for the commits after the last tag. Release tags are `v<semver>` (code releases, every code package in
// lockstep) and `data-<YYYY.M.D>` (data releases of @devicelab/profiles and @devicelab/surface).
//
// Commit subjects in this repository are plain sentences, not conventional-commit prefixes, so entries are grouped
// by area from the files each commit touches: a workspace package (by its package name) or a top-level area
// (profile data, research data, reports, docs, plans, tools, CI, repository). Each commit is listed once, under the
// area it touches most (packages first), and names the other areas it touches. Only subjects are used; commit bodies
// and trailers are not copied.
//
// Usage: node tools/release/changelog.mjs [--release <version>] [--stdout]
//   --release <version>  label the unreleased commits as <version> dated today (run after version.mjs, before the
//                        release commit and tag; once the tag exists the section comes from the tag)
//   --stdout             print instead of writing CHANGELOG.md
import { writeFileSync } from 'node:fs';
import {
  CHANGELOG,
  CODE_TAG,
  DATA_TAG,
  displayDateVersion,
  git,
  isDateVersion,
  readPackages,
  repoUrl,
  todayIso,
} from './lib.mjs';

const args = process.argv.slice(2);
const releaseIdx = args.indexOf('--release');
const releaseAs = releaseIdx >= 0 ? args[releaseIdx + 1] : null;
if (releaseIdx >= 0 && !releaseAs) {
  console.error('changelog: --release needs a version');
  process.exit(1);
}

/** Top-level paths that are not packages, in the order their sections appear. */
const AREAS = [
  ['profiles', 'Profile data'],
  ['research', 'Research data'],
  ['reference', 'Research data'],
  ['reports', 'Reports'],
  ['docs', 'Documentation'],
  ['README.md', 'Documentation'],
  ['plans', 'Plans'],
  ['PLAN.md', 'Plans'],
  ['tools', 'Tools'],
  ['.github', 'CI'],
];
const AREA_ORDER = [...new Set(AREAS.map(([, a]) => a)), 'Repository'];

const packageByDir = new Map(readPackages().map((p) => [p.dir, p.name]));

function areaOf(file) {
  const parts = file.split('/');
  if (parts[0] === 'packages' && parts.length > 2) return packageByDir.get(parts[1]) ?? `packages/${parts[1]}`;
  return AREAS.find(([top]) => top === parts[0])?.[1] ?? 'Repository';
}

const isPackageArea = (a) => !AREA_ORDER.includes(a);

/** devicelab first, then the scoped packages by name, then the other areas in AREA_ORDER. */
function areaRank(a) {
  if (a === 'devicelab') return [0, ''];
  if (isPackageArea(a)) return [1, a];
  return [2, String(AREA_ORDER.indexOf(a)).padStart(3, '0')];
}
function compareAreas(a, b) {
  const [ra, ka] = areaRank(a);
  const [rb, kb] = areaRank(b);
  return ra - rb || (ka < kb ? -1 : ka > kb ? 1 : 0);
}

function readCommits() {
  const out = git(['log', '--no-merges', '--format=%x1e%H%x1f%h%x1f%as%x1f%s', '--name-only', 'HEAD']);
  return out
    .split('\x1e')
    .filter((chunk) => chunk.trim())
    .map((chunk) => {
      const [header, ...rest] = chunk.split('\n');
      const [hash, short, date, subject] = header.split('\x1f');
      const files = rest.map((l) => l.trim()).filter(Boolean);
      const counts = new Map();
      for (const f of files) counts.set(areaOf(f), (counts.get(areaOf(f)) ?? 0) + 1);
      const areas = [...counts.keys()];
      const pkgAreas = areas.filter(isPackageArea);
      const pool = pkgAreas.length ? pkgAreas : areas;
      const primary = pool.length
        ? pool.reduce((best, a) => {
            const d = counts.get(a) - counts.get(best);
            return d > 0 || (d === 0 && compareAreas(a, best) < 0) ? a : best;
          })
        : 'Repository';
      return { hash, short, date, subject, primary, others: areas.filter((a) => a !== primary).sort(compareAreas) };
    });
}

function readTags() {
  const names = git(['tag', '--list'])
    .split('\n')
    .map((t) => t.trim())
    .filter((t) => CODE_TAG.test(t) || DATA_TAG.test(t));
  return names
    .map((name) => {
      const [hash, date] = git(['log', '-1', '--format=%H%x1f%cs', name]).trim().split('\x1f');
      const code = CODE_TAG.exec(name);
      return {
        name,
        hash,
        date,
        title: code ? code[1] : `Data ${displayDateVersion(DATA_TAG.exec(name)[1])}`,
      };
    })
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** Assigns every commit to the oldest release tag that contains it; the rest are unreleased. */
function sections(commits, tags) {
  const assigned = new Map();
  for (const tag of tags) {
    for (const hash of git(['rev-list', tag.hash]).split('\n').filter(Boolean)) {
      if (!assigned.has(hash)) assigned.set(hash, tag.name);
    }
  }
  const out = tags.map((t) => ({ ...t, commits: commits.filter((c) => assigned.get(c.hash) === t.name) })).reverse();
  const unreleased = commits.filter((c) => !assigned.has(c.hash));
  if (releaseAs) {
    const title = isDateVersion(releaseAs) ? `Data ${displayDateVersion(releaseAs)}` : releaseAs;
    out.unshift({ title, date: todayIso(), commits: unreleased });
    out.unshift({ title: 'Unreleased', commits: [] });
  } else {
    out.unshift({ title: 'Unreleased', commits: unreleased });
  }
  return out;
}

function render(secs) {
  const url = repoUrl();
  const lines = [
    '# Changelog',
    '',
    'Generated from the git history by `node tools/release/changelog.mjs`; regenerate it rather than editing it.',
    'Code packages share one version (`v<version>` tags). `@devicelab/profiles` and `@devicelab/surface` carry date',
    'versions (`data-<YYYY.M.D>` tags). Entries are grouped by the package or area each commit touches most. See',
    '[docs/release.md](docs/release.md). Nothing has been published to npm yet.',
  ];
  for (const s of secs) {
    lines.push('', `## ${s.title}${s.date ? ` (${s.date})` : ''}`);
    if (!s.commits.length) {
      lines.push('', 'No changes yet.');
      continue;
    }
    const byArea = new Map();
    for (const c of s.commits) {
      if (!byArea.has(c.primary)) byArea.set(c.primary, []);
      byArea.get(c.primary).push(c);
    }
    for (const area of [...byArea.keys()].sort(compareAreas)) {
      lines.push('', `### ${area}`, '');
      for (const c of byArea.get(area)) {
        const ref = url ? `[${c.short}](${url}/commit/${c.hash})` : c.short;
        const also = c.others.length ? ` Also touches: ${c.others.join(', ')}.` : '';
        lines.push(`- ${c.subject.replace(/\s+$/, '')} (${ref}, ${c.date}).${also}`);
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

const text = render(sections(readCommits(), readTags()));
if (args.includes('--stdout')) {
  process.stdout.write(text);
} else {
  writeFileSync(CHANGELOG, text);
  console.log(`wrote ${CHANGELOG}`);
}
