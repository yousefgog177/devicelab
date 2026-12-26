#!/usr/bin/env node
/**
 * Generates packages/lite/data/compat.ndjson from research/browsers/bcd-ranges.json and bcd-diff.json: the subset of
 * browser-compat-data records lite gates on (Web API interfaces and members, JavaScript built-ins, CSS properties,
 * types, selectors and at-rules, and the `secure_context_required` subfeatures), with their version ranges per
 * browser. Run: `node packages/lite/scripts/generate-compat-data.mjs` after the research data changes.
 *
 * Output (newline-delimited JSON, one record per line so diffs stay readable): a header line
 * { source, revision, generated, currentStable, browsers, counts }, then one line per record [id, ranges[], diff?], where
 * `ranges[i]` belongs to `browsers[i]` and keeps the research range strings unchanged ("66-", "11.1-12.1 partial",
 * "no", "79- flag", "≤18-", "preview-", "4- prefix:-webkit-", "12- alt:webkitURL"); `diff` is 1 when bcd-diff.json
 * lists the feature as differing among the current stable browsers.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');
const read = (rel) => JSON.parse(readFileSync(path.join(repo, rel), 'utf8'));
const ranges = read('research/browsers/bcd-ranges.json');
const diff = read('research/browsers/bcd-diff.json');

const PREFIXES = ['api.', 'javascript.builtins.', 'css.properties.', 'css.types.', 'css.selectors.', 'css.at-rules.'];
const BROWSERS = ['chrome', 'edge', 'firefox', 'safari'];
const differing = new Set(diff.records.map((r) => r.feature));

const records = [];
for (const r of ranges.records) {
  if (!PREFIXES.some((p) => r.id.startsWith(p))) continue;
  const row = [r.id, BROWSERS.map((b) => r.ranges[b] ?? ['no'])];
  if (differing.has(r.id)) row.push(1);
  records.push(row);
}
records.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

const header = {
  source: {
    dataset: '@mdn/browser-compat-data',
    files: ['research/browsers/bcd-ranges.json', 'research/browsers/bcd-diff.json'],
  },
  revision: ranges.revision,
  generated: ranges.generated,
  currentStable: ranges.currentStable,
  browsers: BROWSERS,
  counts: { features: ranges.records.length, kept: records.length, differing: records.filter((r) => r[2]).length },
};
const file = path.join(here, '..', 'data', 'compat.ndjson');
writeFileSync(file, `${[header, ...records].map((x) => JSON.stringify(x)).join('\n')}\n`);
console.log(`wrote ${path.relative(repo, file)}: ${records.length} of ${ranges.records.length} records`);
