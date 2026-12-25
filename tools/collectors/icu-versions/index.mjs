// icu-versions collector (R9): ICU, CLDR and tzdata versions per browser version, and where the data file lives.
// Chromium (Chrome pin and Brave's Chromium tag): DEPS -> chromium/deps/icu revision -> README.chromium,
//   source/data/misc/icuver.txt (ICU/Data/CLDR versions), source/data/misc/zoneinfo64.txt (TZVersion), common/ listing.
// Firefox: intl/icu/source/data/misc/icuver.txt, intl/icu/source/data/misc/zoneinfo64.txt, intl/tzdata/{VERSION,GIT-INFO,
//   source/zoneinfo64.txt}, config/external/icu/data/ listing.
// Safari: uses the OS ICU (libicucore) -> needs-probe.
// Usage: node tools/collectors/icu-versions/index.mjs
import { readFile } from 'node:fs/promises';
import { fetchCached, raw, writeRecords } from '../lib/fetch-cached.mjs';

const C = 'icu-versions';
const DATE = '2026-12-20';
const PINS = JSON.parse(await readFile(new URL('../../../research/pins.json', import.meta.url), 'utf8'));
const CHROME_TAG = PINS.browsers.chrome.sourceTag;
const FX_TAG = PINS.browsers.firefox.sourceTag;
const BRAVE_TAG = PINS.browsers.brave.sourceTag;

const icuver = (t) => ({ icu: t.match(/ICUVersion\{"([^"]+)"\}/)?.[1], data: t.match(/DataVersion\{"([^"]+)"\}/)?.[1], cldr: t.match(/CLDRVersion\{"([^"]+)"\}/)?.[1] });
const tzver = (t) => t.match(/TZVersion\s*\{\s*"([^"]+)"\s*\}/)?.[1] ?? null;
const lineOf = (t, re) => String(t.split('\n').findIndex((l) => re.test(l)) + 1);

async function chromium(tag, browsers, extraSources = []) {
  const deps = await fetchCached(C, tag, raw('chromium/chromium', tag, 'DEPS'), 'DEPS');
  const m = deps.match(/'src\/third_party\/icu':\s*\n\s*Var\('chromium_git'\) \+ '\/chromium\/deps\/icu\.git' \+ '@' \+ '([0-9a-f]{40})'/);
  if (!m) throw new Error('icu dep not found in DEPS at ' + tag);
  const rev = m[1];
  const gs = (p) => fetchCached(C, `icu-${rev}`, `https://chromium.googlesource.com/chromium/deps/icu/+/${rev}/${p}?format=TEXT`, p, { base64: true });
  const readme = await gs('README.chromium');
  const iv = icuver(await gs('source/data/misc/icuver.txt'));
  const zi = await gs('source/data/misc/zoneinfo64.txt');
  const listing = JSON.parse((await fetchCached(C, `icu-${rev}`, `https://chromium.googlesource.com/chromium/deps/icu/+/${rev}/common/?format=JSON`, 'common.listing.json')).replace(/^\)\]\}'\n/, ''));
  const flavors = JSON.parse((await fetchCached(C, `icu-${rev}`, `https://chromium.googlesource.com/chromium/deps/icu/+/${rev}/?format=JSON`, 'root.listing.json')).replace(/^\)\]\}'\n/, '')).entries.filter((e) => e.type === 'tree' && /^(common|android|cast|chromeos|ios|flutter|flutter_desktop|fuchsia)$/.test(e.name)).map((e) => e.name);
  const repo = 'chromium.googlesource.com/chromium/deps/icu';
  return {
    family: 'chromium', browsers, engineTag: tag, icuRevision: rev,
    icu: iv.icu, icuReadmeVersion: readme.match(/^Version:\s*(.*)$/m)?.[1] ?? null, dataVersion: iv.data, cldr: iv.cldr,
    tzdata: { version: tzver(zi), from: 'ICU data source (source/data/misc/zoneinfo64.txt) compiled into icudtl.dat' },
    dataFile: { path: 'third_party/icu/common/icudtl.dat', files: listing.entries.filter((e) => e.type === 'blob').map((e) => e.name).sort(), flavorDirs: flavors.sort(), note: 'Desktop builds ship icudtl.dat next to the binary (or embedded); a realm host must load this same file (loading API to be confirmed in the M0 spike). Flavours other than common/ are used on the platforms they are named for.' },
    sources: [
      { kind: 'source', repo: 'chromium/src', path: 'DEPS', revision: tag, lines: lineOf(deps, /'src\/third_party\/icu':/), checked: DATE },
      { kind: 'source', repo, path: 'README.chromium', revision: rev, checked: DATE },
      { kind: 'source', repo, path: 'source/data/misc/icuver.txt', revision: rev, checked: DATE },
      { kind: 'source', repo, path: 'source/data/misc/zoneinfo64.txt', revision: rev, lines: lineOf(zi, /TZVersion/), checked: DATE },
      ...extraSources,
    ],
    review: 'draft',
  };
}

const records = [];
const chromeRec = await chromium(CHROME_TAG, ['chrome-159']);
records.push(chromeRec);
records.push({ ...chromeRec, browsers: ['edge-159'], status: 'unverified', note: 'Edge does not publish its Chromium base build or ICU data; assumed to ship Chromium 159\'s ICU. Confirm with a probe: Intl.DateTimeFormat().resolvedOptions() plus a zone whose rules changed in the latest tzdata, and the icudtl.dat hash in the Edge install directory.' });
const bravePkg = JSON.parse(await fetchCached(C, BRAVE_TAG, raw('brave/brave-core', BRAVE_TAG, 'package.json'), 'brave-core-package.json'));
const braveChromium = bravePkg.config.projects.chrome.tag;
records.push(await chromium(braveChromium, ['brave-1.101'], [{ kind: 'source', repo: 'brave/brave-core', path: 'package.json', revision: BRAVE_TAG, checked: DATE }]));

// Firefox
{
  const fx = (p) => fetchCached(C, FX_TAG, raw('mozilla-firefox/firefox', FX_TAG, p), p);
  const iv = icuver(await fx('intl/icu/source/data/misc/icuver.txt'));
  const icuZi = await fx('intl/icu/source/data/misc/zoneinfo64.txt');
  const tzZi = await fx('intl/tzdata/source/zoneinfo64.txt');
  const tzVersionFile = (await fx('intl/tzdata/VERSION')).trim();
  const gitInfo = (await fx('intl/tzdata/GIT-INFO')).trim();
  const datHtml = await fetchCached(C, FX_TAG, `https://github.com/mozilla-firefox/firefox/tree/${FX_TAG}/config/external/icu/data`, 'icu-data.tree.html');
  const datFiles = [...new Set([...datHtml.matchAll(/"path":"config\/external\/icu\/data\/([^"]+)","contentType":"file"/g)].map((m) => m[1]))].sort();
  const src = (p, lines) => ({ kind: 'source', repo: 'mozilla-firefox/firefox', path: p, revision: FX_TAG, ...(lines ? { lines } : {}), checked: DATE });
  records.push({
    family: 'gecko', browsers: ['firefox-162'], engineTag: FX_TAG,
    icu: iv.icu, dataVersion: iv.data, cldr: iv.cldr,
    tzdata: { version: tzver(tzZi), icuSourceVersion: tzver(icuZi), versionFile: tzVersionFile, gitInfo, from: 'intl/tzdata/source (updated by intl/update-tzdata.sh independently of ICU) is compiled into the ICU data file; it overrides the older tz data in intl/icu/source' },
    dataFile: { path: 'config/external/icu/data', files: datFiles, note: 'The ICU data (.dat) is built into libxul/the JS engine at build time; a SpiderMonkey realm host built from mozjs needs the same .dat and the intl/tzdata resource files.' },
    sources: [src('intl/icu/source/data/misc/icuver.txt'), src('intl/icu/source/data/misc/zoneinfo64.txt', lineOf(icuZi, /TZVersion/)), src('intl/tzdata/source/zoneinfo64.txt', lineOf(tzZi, /TZVersion/)), src('intl/tzdata/VERSION'), src('intl/tzdata/GIT-INFO'), src('config/external/icu/data')],
    review: 'draft',
  });
}
// Safari
records.push({
  family: 'webkit', browsers: ['safari'], engineTag: null, icu: null, dataVersion: null, cldr: null, tzdata: { version: null, from: 'OS' },
  status: 'needs-probe',
  note: 'WebKit on Apple platforms links the system ICU (libicucore) and uses the OS time-zone database, so versions follow the macOS/iOS build, not the Safari tag. Probe on each macOS reference image: read /usr/share/icu/*.dat name and Intl.DateTimeFormat behaviour; tz version from /var/db/timezone/tz_version or `/usr/sbin/zdump` evidence.',
  sources: [{ kind: 'source', repo: 'WebKit/WebKit', path: 'Source/WTF/wtf/unicode', revision: 'WebKit-7625.2.8.18.3', checked: DATE }],
  review: 'draft',
});

await writeRecords('os/icu-versions.json', { collector: C, revision: { chromium: CHROME_TAG, braveChromium, firefox: FX_TAG }, generated: DATE }, records);
for (const r of records) console.log(r.browsers.join(','), r.icu, r.cldr, r.tzdata.version);
