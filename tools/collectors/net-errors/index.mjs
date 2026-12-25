// net-errors: extract net::ERR_* names, codes and descriptions from Chromium's
// net/base/net_error_list.h at each pinned Chromium tag (stable and beta).
// Usage: node tools/collectors/net-errors/index.mjs [tag ...]
// Output: research/network/net-errors.json (one record per tag x error).
import { fetchCached, raw, writeRecords } from '../lib/fetch-cached.mjs';

const PATH = 'net/base/net_error_list.h';
const DEFAULT_TAGS = [
  { tag: '159.0.8154.112', channel: 'stable', browsers: ['chrome-159', 'edge-159', 'brave-1.101'] },
  { tag: '161.0.8219.4', channel: 'beta', browsers: ['chrome-161-beta'] },
];
const CHECKED = '2026-12-20';

const RANGES = [
  [0, 99, 'system'], [100, 199, 'connection'], [200, 299, 'certificate'], [300, 399, 'http'],
  [400, 499, 'cache'], [500, 599, 'unassigned'], [600, 699, 'ftp-obsolete'], [700, 799, 'certificate-manager'],
  [800, 899, 'dns'], [900, 999, 'blob'],
];
const rangeOf = (code) => (RANGES.find(([lo, hi]) => -code >= lo && -code <= hi) || [0, 0, 'other'])[2];

export function parse(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  let comment = [];
  let commentStart = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const m = line.match(/^NET_ERROR\((\w+),\s*(-\d+)\)/);
    if (m) {
      const code = Number(m[2]);
      out.push({
        name: `ERR_${m[1]}`, code, range: rangeOf(code), status: 'active',
        description: comment.join(' ').replace(/\s+/g, ' ').trim(),
        lines: `${commentStart ?? i + 1}-${i + 1}`,
      });
      comment = []; commentStart = null;
      continue;
    }
    const removedA = line.match(/^\/\/\s*Error (-\d+) was removed(?: \((\w+)\))?/);
    const removedB = line.match(/^\/\/\s*NET_ERROR\((\w+),\s*(-\d+)\) was removed/);
    if (removedA || removedB) {
      const name = removedA ? (removedA[2] || `UNNAMED${removedA[1]}`) : removedB[1];
      const code = Number(removedA ? removedA[1] : removedB[2]);
      out.push({ name: `ERR_${name}`, code, range: rangeOf(code), status: 'removed', description: '', lines: `${i + 1}` });
      comment = []; commentStart = null;
      continue;
    }
    if (line.startsWith('//')) {
      const c = line.replace(/^\/\/\s?/, '');
      if (/^(LINT\.|NOLINT|Ranges:|\d+-\s*\d+ )/.test(c.trim())) continue;
      if (commentStart === null) commentStart = i + 1;
      comment.push(c);
    } else if (line === '') {
      comment = []; commentStart = null;
    }
  }
  return out;
}

const argTags = process.argv.slice(2);
const tags = argTags.length ? argTags.map((tag) => ({ tag, channel: 'manual', browsers: [] })) : DEFAULT_TAGS;
const records = [];
for (const { tag, channel, browsers } of tags) {
  const text = await fetchCached('net-errors', tag, raw('chromium/chromium', tag, PATH), 'net_error_list.h');
  for (const e of parse(text)) {
    records.push({
      family: 'chromium', chromiumVersion: tag, channel, browsers,
      name: e.name, netName: `net::${e.name}`, code: e.code, range: e.range, status: e.status,
      description: e.description,
      sources: [{ kind: 'source', repo: 'chromium/src', path: PATH, revision: tag, lines: e.lines, checked: CHECKED }],
      review: 'draft',
    });
  }
}
records.sort((a, b) => a.chromiumVersion.localeCompare(b.chromiumVersion) || b.code - a.code || a.name.localeCompare(b.name));
const counts = {};
for (const r of records) counts[r.chromiumVersion] = (counts[r.chromiumVersion] || 0) + (r.status === 'active' ? 1 : 0);
const out = await writeRecords('network/net-errors.json', {
  collector: 'net-errors', revision: tags.map((t) => t.tag).join(','), generated: CHECKED,
  sourcePath: PATH, activeCounts: counts,
}, records);
console.log(`wrote ${records.length} records to ${out}`, counts);
