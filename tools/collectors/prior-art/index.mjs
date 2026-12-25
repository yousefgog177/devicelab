// prior-art collector (R6): pins each reused project to its latest release tag (peeled commit) and
// records the licence file present at that revision, plus published test-suite results
// (wpt.fyi aligned run summaries; jsdom's WPT expectations file).
// Usage: node tools/collectors/prior-art/index.mjs [--no-wpt]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import * as yaml from 'js-yaml';
import { CACHE, fetchCached, raw, writeRecords } from '../lib/fetch-cached.mjs';

const C = 'prior-art';
const DATE = '2026-12-20';
const PINS = JSON.parse(await readFile(new URL('../../../research/pins.json', import.meta.url), 'utf8'));
const CHROME_TAG = PINS.browsers.chrome.sourceTag;
const skipWpt = process.argv.includes('--no-wpt');

const semver = /^v?\d+(\.\d+)*$/;
// tagFilter selects release tags; null means the repository has no release tags (pin HEAD commit).
const PROJECTS = [
  { id: 'jsdom', repo: 'jsdom/jsdom', tagFilter: semver, licence: ['LICENSE.txt', 'LICENSE', 'LICENSE.md'], manifest: 'package.json', takes: 'DOM foundation (living-standard DOM/HTML implementation in JS)' },
  { id: 'whatwg-url', repo: 'jsdom/whatwg-url', tagFilter: semver, licence: ['LICENSE.txt', 'LICENSE', 'LICENSE.md'], manifest: 'package.json', takes: 'WHATWG URL Standard reference implementation' },
  { id: 'webidl-conversions', repo: 'jsdom/webidl-conversions', tagFilter: semver, licence: ['LICENSE.md', 'LICENSE.txt', 'LICENSE'], manifest: 'package.json', takes: 'Web IDL type conversions' },
  { id: 'servo', repo: 'servo/servo', tagFilter: semver, licence: ['LICENSE', 'LICENSE.md'], manifest: 'Cargo.toml', takes: 'Style-system integration pattern (Stylo embedding, layout driver)' },
  { id: 'stylo', repo: 'servo/stylo', tagFilter: semver, licence: ['LICENSE', 'LICENSE.md', 'style/LICENSE'], manifest: 'style/Cargo.toml', licenceNote: 'No licence file at the repository root at this tag; the crate manifest declares MPL-2.0 and source files carry MPL-2.0 headers (headers not checked file by file).', takes: 'Stylo (the CSS style engine shared with Firefox), as the standalone servo/stylo crates' },
  { id: 'blitz', repo: 'DioxusLabs/blitz', tagFilter: /^v\d+\.\d+\.\d+(-[\w.]+)?$/, licence: ['LICENSE-MIT', 'LICENSE-APACHE', 'LICENSE', 'LICENSE.md'], manifest: 'Cargo.toml', takes: 'Pattern for Stylo + Taffy + Parley integration' },
  { id: 'taffy', repo: 'DioxusLabs/taffy', tagFilter: semver, licence: ['LICENSE', 'LICENSE-MIT', 'LICENSE-APACHE', 'LICENSE.md'], manifest: 'Cargo.toml', takes: 'Flexbox, grid and block layout' },
  { id: 'web-platform-tests', repo: 'web-platform-tests/wpt', branch: 'refs/heads/epochs/weekly', licence: ['LICENSE.md', 'LICENSE'], takes: 'Test files, MANIFEST.json, testharness.js', why: 'wpt tags every merged PR (merge_pr_*); the epochs/weekly branch is the project\'s own stable pointer, pinned by commit' },
  { id: 'wptrunner', repo: 'web-platform-tests/wpt', branch: 'refs/heads/epochs/weekly', subdir: 'tools/wptrunner', licence: ['tools/wptrunner/LICENSE', 'LICENSE.md'], manifest: 'tools/wptrunner/setup.py', licenceNote: 'No tools/wptrunner/LICENSE at this commit; the repository LICENSE.md is BSD-3-Clause while tools/wptrunner/setup.py still declares MPL 2.0. Treat as unresolved until confirmed with upstream.', takes: 'wptrunner harness (in-tree at tools/wptrunner)', why: 'in-tree in wpt; pinned to the same epochs/weekly commit' },
  { id: 'chromium-test-server', repo: 'chromium/chromium', fixedTag: CHROME_TAG, licence: ['LICENSE'], probePaths: ['net/tools/testserver/testserver.py', 'net/test/embedded_test_server/embedded_test_server.h', 'net/tools/testserver/README', 'net/test/spawned_test_server/spawned_test_server.h'], takes: 'Scenario designs from net/test/embedded_test_server (successor of the Python testserver)', why: 'part of chromium/src; pinned to the Chrome stable tag in research/pins.json' },
  { id: 'badssl.com', repo: 'chromium/badssl.com', tagFilter: null, licence: ['LICENSE', 'LICENSE.md'], takes: 'TLS failure scenario catalogue', why: 'repository publishes no release tags; HEAD commit pinned' },
  { id: 'h2spec', repo: 'summerwind/h2spec', tagFilter: semver, licence: ['LICENSE', 'LICENSE.md'], takes: 'HTTP/2 conformance checks against the lab servers' },
  { id: 'quic-interop-runner', repo: 'quic-interop/quic-interop-runner', tagFilter: null, licence: ['LICENSE', 'LICENSE.md'], takes: 'QUIC interop test-case designs', why: 'repository publishes no release tags; HEAD commit pinned' },
  { id: 'testssl.sh', repo: 'testssl/testssl.sh', tagFilter: /^v\d+\.\d+(\.\d+)?$/, licence: ['LICENSE', 'LICENSE.md', 'COPYING'], takes: 'Lab TLS self-scans, run as a separate process' },
  { id: 'qlog', repo: 'quicwg/qlog', tagFilter: /^draft-ietf-quic-qlog-main-schema-\d+$/, licenceNote: 'LICENSE.md defers to CONTRIBUTING.md: contributions fall under BCP 78/79 and the IETF Trust Legal Provisions (code components under the Simplified BSD licence).', licence: ['LICENSE.md', 'LICENSE', 'CONTRIBUTING.md'], takes: 'qlog event schema for QUIC/H3 traces', why: 'IETF drafts; latest main-schema draft tag pinned' },
  { id: 'qvis', repo: 'quiclog/qvis', tagFilter: null, licence: ['LICENSE', 'LICENSE.md', 'visualizations/LICENSE'], takes: 'QUIC trace visualisation', why: 'repository publishes no release tags; HEAD commit pinned' },
];

function lsRemote(repo, args, cacheName) {
  const dir = path.join(CACHE, C, DATE);
  const file = path.join(dir, cacheName);
  if (existsSync(file)) return readFile(file, 'utf8');
  const out = execFileSync('git', ['ls-remote', ...args.filter((a) => a.startsWith('-')), `https://github.com/${repo}`, ...args.filter((a) => !a.startsWith('-'))], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return mkdir(dir, { recursive: true }).then(() => writeFile(file, out)).then(() => out);
}

function vcmp(a, b) {
  const pa = a.match(/\d+|[a-z]+/gi) ?? [];
  const pb = b.match(/\d+|[a-z]+/gi) ?? [];
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i], y = pb[i];
    if (x === undefined) return b.includes('-') && !a.includes('-') ? 1 : -1;
    if (y === undefined) return a.includes('-') && !b.includes('-') ? -1 : 1;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) { if (+x !== +y) return +x - +y; }
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function spdxOf(text) {
  const t = text.replace(/\s+/g, ' ');
  const hits = [];
  if (/Mozilla Public License,? (Version|v\.?) ?2\.0/i.test(t)) hits.push('MPL-2.0');
  if (/Apache License,? Version 2\.0/i.test(t)) hits.push('Apache-2.0');
  if (/GNU GENERAL PUBLIC LICENSE Version 2/i.test(t)) hits.push('GPL-2.0');
  if (/Permission is hereby granted, free of charge/i.test(t)) hits.push('MIT');
  if (/Redistribution and use in source and binary forms/i.test(t)) {
    hits.push(/Neither the name|names of its contributors/i.test(t) ? 'BSD-3-Clause' : 'BSD-2-Clause');
  }
  if (/W3C 3-clause BSD License/i.test(t)) hits.push('BSD-3-Clause');
  if (/IETF Trust Legal Provisions/i.test(t)) hits.push('LicenseRef-IETF-Trust-TLP');
  return [...new Set(hits)];
}

async function tryFetch(repo, rev, p) {
  try {
    return await fetchCached(C, rev, raw(repo, rev, p), `${repo.replace('/', '_')}__${p}`);
  } catch (e) {
    if (/^404 /.test(e.message)) return null;
    throw e;
  }
}

function declaredLicence(manifestPath, text) {
  if (!text) return null;
  if (manifestPath.endsWith('package.json')) return JSON.parse(text).license ?? null;
  if (manifestPath.endsWith('.toml')) return text.match(/^\s*license\s*=\s*"([^"]+)"/m)?.[1] ?? null;
  if (manifestPath.endsWith('setup.py')) return text.match(/license\s*=\s*['"]([^'"]+)['"]/)?.[1] ?? null;
  return null;
}

const records = [];
for (const p of PROJECTS) {
  let tag = null, commit, revisionKind;
  if (p.fixedTag) {
    tag = p.fixedTag; revisionKind = 'browser-pin';
    const refs = await lsRemote(p.repo, ['--tags', `refs/tags/${tag}`, `refs/tags/${tag}^{}`], `${p.id}-tag.txt`).catch(() => '');
    commit = refs.split('\n').find((l) => l.endsWith(`refs/tags/${tag}^{}`) || l.endsWith(`refs/tags/${tag}`))?.split('\t')[0] ?? null;
  } else if (p.branch) {
    const out = await lsRemote(p.repo, [p.branch], `${p.id}-branch.txt`);
    commit = out.split('\t')[0]; revisionKind = 'branch-commit';
  } else if (p.tagFilter) {
    const out = await lsRemote(p.repo, ['--tags'], `${p.id}-tags.txt`);
    const map = new Map();
    for (const line of out.trim().split('\n')) {
      const [sha, ref] = line.split('\t');
      const name = ref.replace('refs/tags/', '');
      if (name.endsWith('^{}')) map.set(name.slice(0, -3), sha); // peeled commit wins
      else if (!map.has(name)) map.set(name, sha);
    }
    const tags = [...map.keys()].filter((t) => p.tagFilter.test(t)).sort(vcmp);
    tag = tags.at(-1); commit = map.get(tag); revisionKind = 'release-tag';
  } else {
    const out = await lsRemote(p.repo, ['HEAD'], `${p.id}-head.txt`);
    commit = out.split('\t')[0]; revisionKind = 'head-commit';
  }
  const rev = commit ?? tag;
  // Chromium's full tag list is huge; fall back to the tag name as the revision there.
  const licenceFiles = [];
  for (const lp of p.licence) {
    const text = await tryFetch(p.repo, tag && p.fixedTag ? tag : rev, lp);
    if (text) licenceFiles.push({ path: lp, sha256: createHash('sha256').update(text).digest('hex'), detected: spdxOf(text) });
  }
  let declared = null;
  if (p.manifest) declared = declaredLicence(p.manifest, await tryFetch(p.repo, rev, p.manifest));
  const present = [];
  for (const pp of p.probePaths ?? []) present.push({ path: pp, exists: (await tryFetch(p.repo, tag ?? rev, pp)) !== null });
  const detected = [...new Set(licenceFiles.flatMap((f) => f.detected))].sort();
  const sources = [
    { kind: 'source', repo: p.repo, path: licenceFiles[0]?.path ?? p.licence[0], revision: rev, checked: DATE },
  ];
  if (p.manifest) sources.push({ kind: 'source', repo: p.repo, path: p.manifest, revision: rev, checked: DATE });
  records.push({
    id: p.id, repo: `https://github.com/${p.repo}`, takes: p.takes,
    revision: { kind: revisionKind, tag, commit, ...(p.why ? { note: p.why } : {}) },
    licence: {
      files: licenceFiles, detected, declared,
      status: detected.length ? 'found' : declared ? 'declared-only' : 'missing',
      ...(declared && detected.length && !detected.includes(declared.replace(/^MPL 2\.0$/, 'MPL-2.0')) && !declared.includes(' OR ') ? { conflict: `manifest declares "${declared}" but the licence file found is ${detected.join('+')}` } : {}),
      ...(p.licenceNote ? { note: p.licenceNote } : {}),
    },
    ...(present.length ? { paths: present } : {}),
    sources, review: 'draft',
  });
  console.log(p.id, tag, commit, detected.join('+'), declared ?? '');
}

// Android Emulator: Android SDK repository manifest (stable channel-0)
{
  const xml = await fetchCached(C, DATE, 'https://dl.google.com/android/repository/repository2-1.xml', 'repository2-1.xml');
  const pkgs = [...xml.matchAll(/<remotePackage path="emulator">([\s\S]*?)<\/remotePackage>/g)].map((m) => {
    const b = m[1];
    const v = ['major', 'minor', 'micro'].map((k) => b.match(new RegExp(`<${k}>(\\d+)</${k}>`))?.[1] ?? '0').join('.');
    return { version: v, license: b.match(/uses-license ref="([^"]+)"/)?.[1], channel: b.match(/channelRef ref="([^"]+)"/)?.[1] };
  });
  const stable = pkgs.filter((x) => x.channel === 'channel-0').sort((a, b) => vcmp(a.version, b.version)).at(-1);
  // Source licence: platform/external/qemu, emu-master-dev branch pinned by commit
  const dir = path.join(CACHE, C, DATE); const lf = path.join(dir, 'android-qemu-head.txt');
  let headOut;
  if (existsSync(lf)) headOut = await readFile(lf, 'utf8');
  else { headOut = execFileSync('git', ['ls-remote', 'https://android.googlesource.com/platform/external/qemu', 'refs/heads/emu-master-dev'], { encoding: 'utf8' }); await mkdir(dir, { recursive: true }); await writeFile(lf, headOut); }
  const qemuCommit = headOut.split('\t')[0];
  const srcFiles = [];
  for (const f of ['COPYING', 'LICENSE']) {
    const text = await fetchCached(C, qemuCommit, `https://android.googlesource.com/platform/external/qemu/+/${qemuCommit}/${f}?format=TEXT`, `android-qemu__${f}`, { base64: true });
    srcFiles.push({ path: f, sha256: createHash('sha256').update(text).digest('hex'), detected: spdxOf(text) });
  }
  records.push({
    id: 'android-emulator', repo: 'https://android.googlesource.com/platform/external/qemu', takes: 'Android device sessions alongside physical devices',
    revision: { kind: 'sdk-package', tag: stable.version, commit: null, note: 'Binary SDK package "emulator" on the stable channel (channel-0) of the Android SDK repository manifest; per-build source revision is not published in the manifest' },
    channels: pkgs,
    licence: { files: srcFiles, detected: [...new Set(srcFiles.flatMap((f) => f.detected))].sort(), declared: stable.license, status: 'found', sourceRevision: { repo: 'platform/external/qemu', branch: 'emu-master-dev', commit: qemuCommit }, note: 'Binary package is distributed under the Android SDK licence named in the manifest (uses-license ref). Its source, platform/external/qemu, is QEMU-based: COPYING is GPL-2.0 and LICENSE states QEMU as a whole is GPL-2.0 with per-file compatible licences. The plan table\'s "Apache-2.0" does not hold for the emulator itself; run it as a separate tool.' },
    sources: [
      { kind: 'source', repo: 'android.googlesource.com/platform/external/qemu', path: 'COPYING', revision: qemuCommit, checked: DATE },{ kind: 'dataset', name: 'Android SDK repository manifest', url: 'https://dl.google.com/android/repository/repository2-1.xml', version: stable.version, retrieved: DATE }],
    review: 'draft',
  });
}

// iOS Simulator: ships inside Xcode under the Xcode and Apple SDKs Agreement.
{
  let xc = null;
  try {
    const j = JSON.parse(await fetchCached(C, DATE, 'https://xcodereleases.com/data.json', 'xcodereleases.json'));
    const rel = j.filter((x) => x.version?.release?.release === true).sort((a, b) => (b.date.year - a.date.year) || (b.date.month - a.date.month) || (b.date.day - a.date.day))[0];
    xc = { version: rel.version.number, build: rel.version.build, date: `${rel.date.year}-${String(rel.date.month).padStart(2, '0')}-${String(rel.date.day).padStart(2, '0')}`, sdks: rel.sdks ?? null };
  } catch (e) { console.warn('xcodereleases:', e.message); }
  records.push({
    id: 'ios-simulator', repo: null, takes: 'iOS/iPadOS device sessions alongside physical devices (Simulator.app and simctl inside Xcode)',
    revision: { kind: 'xcode-release', tag: xc ? `Xcode ${xc.version} (${xc.build})` : null, commit: null, xcode: xc, note: 'Closed source; pinned by Xcode version and build. Third-party index xcodereleases.com used; confirm against Apple release notes.' },
    licence: { files: [], detected: [], declared: 'LicenseRef-Apple-Xcode-SDK-Agreement', status: 'proprietary', note: 'Xcode and Apple SDKs Agreement; use restricted to Apple-branded hardware running macOS' },
    sources: [
      { kind: 'dataset', name: 'xcodereleases.com', url: 'https://xcodereleases.com/data.json', version: xc?.version ?? 'unknown', retrieved: DATE },
      { kind: 'vendor-doc', url: 'https://www.apple.com/legal/sla/docs/xcode.pdf', retrieved: DATE },
    ],
    review: 'draft',
  });
}

// Published test-suite results
const results = [];
{
  // jsdom's WPT expectations (to-run.yaml) at the pinned tag
  const jr = records.find((r) => r.id === 'jsdom');
  const text = await fetchCached(C, jr.revision.commit, raw('jsdom/jsdom', jr.revision.commit, 'test/web-platform-tests/to-run.yaml'), 'jsdom__to-run.yaml');
  const docs = yaml.loadAll(text);
  const byKind = {}; const dirs = [];
  const walk = (v) => {
    if (Array.isArray(v)) { const k = String(v[0]).replace(/:.*$/, ''); byKind[k] = (byKind[k] ?? 0) + 1; return; }
    if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x);
  };
  for (const d of docs) {
    if (!d) continue;
    dirs.push(d.DIR);
    const copy = { ...d }; delete copy.DIR; walk(copy);
  }
  results.push({
    project: 'jsdom', suite: 'web-platform-tests (jsdom runner)', revision: jr.revision.tag,
    summary: { directoriesRun: dirs.length, expectationEntries: Object.fromEntries(Object.entries(byKind).sort()), directories: dirs.sort() },
    note: 'jsdom runs only the WPT directories listed in to-run.yaml; every listed test is expected to pass unless an entry marks it fail/skip/timeout. Counts are expectation entries (a glob or a whole file counts once), not test counts.',
    sources: [{ kind: 'source', repo: 'jsdom/jsdom', path: 'test/web-platform-tests/to-run.yaml', revision: jr.revision.commit, checked: DATE }],
    review: 'draft',
  });
}
if (!skipWpt) {
  const runsUrl = 'https://wpt.fyi/api/runs?label=master&product=servo&product=ladybird&product=chrome&product=firefox&max-count=1&aligned';
  const runs = JSON.parse(await fetchCached(C, DATE, runsUrl, 'wptfyi-runs-aligned.json'));
  for (const run of runs) {
    const dir = path.join(CACHE, C, run.full_revision_hash);
    const file = path.join(dir, `${run.browser_name}-summary_v2.json.gz`);
    let buf;
    if (existsSync(file)) buf = await readFile(file);
    else {
      const res = await fetch(run.results_url, { headers: { 'user-agent': 'devicelab-research-collector' } });
      if (!res.ok) throw new Error(`${res.status} ${run.results_url}`);
      buf = Buffer.from(await res.arrayBuffer());
      await mkdir(dir, { recursive: true }); await writeFile(file, buf);
    }
    let txt; try { txt = gunzipSync(buf).toString('utf8'); } catch { txt = buf.toString('utf8'); }
    const summary = JSON.parse(txt);
    let tests = 0, testsOk = 0, sub = 0, subPass = 0; const top = {};
    for (const [t, v] of Object.entries(summary)) {
      const d = t.split('/')[1];
      top[d] ??= { tests: 0, passed: 0, subtests: 0 };
      tests++; top[d].tests++;
      const [p, n] = v.c; sub += n; subPass += p; top[d].passed += p; top[d].subtests += n;
      if (n > 0 && p === n) testsOk++;
    }
    const pick = ['css', 'dom', 'html', 'fetch', 'url', 'webidl', 'encoding', 'xhr', 'webgpu', 'webcodecs'];
    results.push({
      project: run.browser_name, suite: 'web-platform-tests (wpt.fyi aligned master run)', revision: run.browser_version,
      wptRevision: run.full_revision_hash, os: `${run.os_name} ${run.os_version}`, runDate: run.time_start.slice(0, 10),
      summary: {
        tests, testsFullyPassing: testsOk, subtests: sub, subtestsPassing: subPass,
        subtestPassRate: Number((subPass / sub).toFixed(4)),
        byDirectory: Object.fromEntries(pick.filter((d) => top[d]).map((d) => [d, { ...top[d], rate: Number((top[d].passed / top[d].subtests).toFixed(4)) }])),
      },
      note: 'Raw subtest counts from the summary_v2 file (each test contributes [passed,total]); this is not wpt.fyi\'s normalised per-test score.',
      sources: [{ kind: 'dataset', name: 'wpt.fyi run summary', url: run.results_url, version: run.browser_version, retrieved: DATE }],
      review: 'draft',
    });
    console.log('wpt', run.browser_name, subPass, '/', sub);
  }
}

await writeRecords('components/prior-art.json', { collector: C, revision: `pins.json@${PINS.checked}`, generated: DATE }, records.concat(results.map((r) => ({ kind: 'test-results', ...r }))));
console.log('wrote', records.length, 'projects,', results.length, 'result sets');
