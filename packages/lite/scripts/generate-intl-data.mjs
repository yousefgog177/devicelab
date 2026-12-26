#!/usr/bin/env node
/**
 * Generates packages/lite/data/intl.json from the measured Intl records under research/intl/<browser>-<major>/
 * (research/intl/harvest/run.mjs): per browser release, the values Intl.supportedValuesOf gives for every key and the
 * locales each Intl constructor has data for, plus which of those answers other Chromium-family browsers at the same
 * milestone share (versions.json: every ICU item the answer reads is byte-identical in Chromium's own icudtl.dat).
 * Run: `node packages/lite/scripts/generate-intl-data.mjs` after the research data changes (it formats the file with
 * the workspace's Biome); `--check` exits 1 when the committed file differs, as parsed JSON, from a fresh build.
 *
 * Locale lists that several constructors share are written once (`localeLists`), and each constructor names its list
 * by index. The output carries the research records' own dates, never the current time.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');
export const RELEASE_DIRS = ['research/intl/edge-159'];
export const outFile = path.resolve(here, '..', 'data', 'intl.json');

const one = (dir, file, kind) => {
  const doc = JSON.parse(readFileSync(path.join(repo, dir, file), 'utf8'));
  const r = doc.records?.[0];
  if (doc.records?.length !== 1 || r.kind !== kind || r.provenance !== 'measured') {
    throw new Error(`${dir}/${file}: expected one measured ${kind} record`);
  }
  return r;
};

export function buildIntlData() {
  const releases = RELEASE_DIRS.map((dir) => {
    const values = one(dir, 'supported-values.json', 'intl-supported-values');
    const locales = one(dir, 'locales.json', 'intl-available-locales');
    const versions = one(dir, 'versions.json', 'intl-versions');
    for (const r of [locales, versions]) {
      if (r.browser.version !== values.browser.version)
        throw new Error(`${dir}: records from different browser versions`);
    }
    const lists = [];
    const listIndex = new Map();
    const byCtor = {};
    for (const [ctor, tags] of Object.entries(locales.locales)) {
      const key = JSON.stringify(tags);
      if (!listIndex.has(key)) {
        listIndex.set(key, lists.length);
        lists.push(tags);
      }
      byCtor[ctor] = listIndex.get(key);
    }
    const file = versions.icuDataFile;
    const shared = file.identical ? null : (file.comparedWithChromium?.sameAsChromium ?? {});
    const sameAsChromium = {};
    for (const key of Object.keys(values.values))
      sameAsChromium[`supportedValuesOf.${key}`] = shared === null || shared[`supportedValuesOf.${key}`] === true;
    for (const ctor of Object.keys(byCtor))
      sameAsChromium[`locales.${ctor}`] = shared === null || shared[`locales.${ctor}`] === true;
    const major = Number(values.browser.version.split('.')[0]);
    return {
      key: `${values.browser.name}-${major}`,
      browser: values.browser.name,
      version: values.browser.version,
      chromiumMajor: major,
      date: values.date,
      run: values.run,
      source: dir,
      versions: {
        icu: versions.researchVersions.icu,
        cldr: versions.researchVersions.cldr,
        tzdata: versions.tzdata.candidateRelease,
      },
      sameAsChromium,
      supportedValuesOf: values.values,
      locales: byCtor,
      localeLists: lists,
    };
  });
  return { source: RELEASE_DIRS, releases };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const data = buildIntlData();
  if (process.argv.includes('--check')) {
    let current;
    try {
      current = JSON.parse(readFileSync(outFile, 'utf8'));
    } catch {
      /* missing */
    }
    if (JSON.stringify(current) !== JSON.stringify(data)) {
      console.error('packages/lite/data/intl.json is stale; run node packages/lite/scripts/generate-intl-data.mjs');
      process.exit(1);
    }
  } else {
    writeFileSync(outFile, `${JSON.stringify(data, null, 2)}\n`);
    // the workspace's Biome formats it as it formats every JSON file under packages/
    const biome = createRequire(path.join(repo, 'package.json')).resolve('@biomejs/biome/bin/biome');
    execFileSync(process.execPath, [biome, 'format', '--write', outFile], { cwd: repo, stdio: 'pipe' });
    console.log(`wrote ${path.relative(repo, outFile).split(path.sep).join('/')}`);
  }
}
