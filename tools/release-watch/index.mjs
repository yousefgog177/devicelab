// Release watcher (plans/01-research.md, "Keeping tracks alive").
// Polls the release endpoints, compares with research/pins.json, and writes research/release-watch.json
// with one research job per new release. It does not modify pins.json; a reviewer bumps pins when a job runs.
// Usage: node tools/release-watch/index.mjs [--dry-run]
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const UA = { 'user-agent': 'devicelab-release-watch' };
const LIVING_TRACKS = ['R2', 'R5', 'R8', 'R9', 'R10', 'R11', 'R12', 'R14'];

async function json(url) {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

const watchers = {
  async chrome() {
    const d = await json('https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions.json');
    return { stable: d.channels.Stable.version, beta: d.channels.Beta.version };
  },
  async firefox() {
    const d = await json('https://product-details.mozilla.org/1.0/firefox_versions.json');
    return { stable: d.LATEST_FIREFOX_VERSION, beta: d.LATEST_FIREFOX_DEVEL_VERSION, esr: d.FIREFOX_ESR };
  },
  async edge() {
    const d = await json('https://edgeupdates.microsoft.com/api/products');
    const pick = (product) => d.find((p) => p.Product === product)?.Releases
      .filter((r) => r.Platform === 'Windows' && r.Architecture === 'x64')
      .map((r) => r.ProductVersion).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
    return { stable: pick('Stable'), beta: pick('Beta') };
  },
  async brave() {
    const d = await json('https://api.github.com/repos/brave/brave-browser/releases/latest');
    return { stable: d.tag_name.replace(/^v/, '') };
  },
  async node() {
    const d = await json('https://nodejs.org/dist/index.json');
    const releases = d.filter((r) => !r.version.includes('-'));
    return { current: releases[0]?.version, lts: releases.find((r) => r.lts)?.version };
  },
  async 'playwright-core'() {
    return { latest: (await json('https://registry.npmjs.org/playwright-core/latest')).version };
  },
  async puppeteer() {
    return { latest: (await json('https://registry.npmjs.org/puppeteer/latest')).version };
  },
  // Safari: Apple publishes release notes as HTML only; the R2/R5 tracks resolve the version by hand for now.
};

const pins = JSON.parse(await readFile(path.join(ROOT, 'research', 'pins.json'), 'utf8'));
const pinned = {
  chrome: pins.browsers.chrome.stable,
  firefox: pins.browsers.firefox.stable,
  edge: pins.browsers.edge.stable,
  brave: pins.browsers.brave.stable,
  'playwright-core': pins.frameworks['playwright-core'],
  puppeteer: pins.frameworks.puppeteer,
};

const observed = {};
const jobs = [];
for (const [name, fn] of Object.entries(watchers)) {
  try {
    observed[name] = await fn();
  } catch (e) {
    observed[name] = { error: String(e.message || e) };
    continue;
  }
  const now = observed[name].stable ?? observed[name].latest;
  if (pinned[name] && now && now !== pinned[name]) {
    jobs.push({ product: name, from: pinned[name], to: now, tracks: LIVING_TRACKS, state: 'open' });
  }
}

const out = { checked: new Date().toISOString().slice(0, 10), observed, jobs };
if (process.argv.includes('--dry-run')) console.log(JSON.stringify(out, null, 2));
else {
  await writeFile(path.join(ROOT, 'research', 'release-watch.json'), JSON.stringify(out, null, 2) + '\n');
  console.log(`${jobs.length} research job(s) opened; see research/release-watch.json`);
}
