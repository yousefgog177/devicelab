// devicelab Encoding Standard label list (research/intl/encoding-labels.json).
//
// Reads the Encoding Standard's encodings.json table as web-platform-tests copies it ("Straight from
// https://encoding.spec.whatwg.org/encodings.json") from the sparse WPT checkout under .cache/sources/wpt/ at the
// revision research/prior-art.md pins, and writes every encoding with its labels. The checkout is untrusted data: the
// file is parsed as JSON (the text between the first `[` and the last `]`), never evaluated.
//
// Output: research/intl/encoding-labels.json, a collector file (research/conventions.md): header, one record per
// encoding in table order, `sources` and `review: draft`. Deterministic: a re-run at the same revision writes the same
// bytes.
//
// Usage: node research/intl/harvest/encoding-labels.mjs [--wpt-dir .cache/sources/wpt]
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const wptDir = path.resolve(repo, opt('--wpt-dir', '.cache/sources/wpt'));
const FILE = 'encoding/resources/encodings.js';
/** research/prior-art.md: web-platform-tests `epochs/weekly` @ c154e12b61df. */
const PINNED = 'c154e12b61df';

const revision = execFileSync('git', ['-C', wptDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (!revision.startsWith(PINNED)) throw new Error(`WPT checkout is at ${revision}, not the pinned ${PINNED}`);
const text = readFileSync(path.join(wptDir, FILE), 'utf8');
if (!text.startsWith('// Straight from https://encoding.spec.whatwg.org/encodings.json')) throw new Error(`${FILE}: unexpected header`);
const table = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1));

const records = [];
for (const group of table) {
  for (const e of group.encodings) {
    records.push({
      name: e.name,
      heading: group.heading,
      labels: [...e.labels].sort(),
      // Encoding Standard section 4.2: TextDecoder throws a RangeError for the replacement encoding
      ...(e.name === 'replacement' ? { textDecoder: 'rejected: the constructor throws a RangeError for the replacement encoding' } : {}),
    });
  }
}
const labels = records.flatMap((r) => r.labels);
if (new Set(labels).size !== labels.length) throw new Error('a label belongs to two encodings');

const doc = {
  collector: 'encoding-labels',
  revision,
  generated: '2026-12-26',
  summary: `${records.length} encodings, ${labels.length} labels (Encoding Standard encodings.json, as copied into web-platform-tests ${FILE})`,
  records: records.map((r) => ({
    ...r,
    sources: [
      { kind: 'spec', url: 'https://encoding.spec.whatwg.org/#names-and-labels', checked: '2026-12-26' },
      { kind: 'source', repo: 'web-platform-tests/wpt', path: FILE, revision, checked: '2026-12-26' },
    ],
    review: 'draft',
  })),
};
const out = path.join(repo, 'research', 'intl', 'encoding-labels.json');
writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
console.log(`wrote ${path.relative(repo, out).split(path.sep).join('/')} (${records.length} encodings, ${labels.length} labels)`);
