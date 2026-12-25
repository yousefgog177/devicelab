import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshnessReport, SOURCE_REGISTRY, sourceIdForCitation, validateRegistry } from '../src/index.js';
import { REPO_ROOT } from './helpers.js';

/** Rows of the "Sources" table of research/data-sources.md. */
function dataSourcesTable(): Map<string, string[]> {
  const md = readFileSync(join(REPO_ROOT, 'research', 'data-sources.md'), 'utf8');
  const rows = new Map<string, string[]>();
  for (const line of md.split(/\r?\n/)) {
    const m = /^\| (S\d+) \|(.*)\|\s*$/.exec(line);
    if (m)
      rows.set(
        m[1] as string,
        (m[2] as string).split('|').map((c) => c.trim()),
      );
  }
  return rows;
}

const lead = (cell: string | undefined) => Number(/^(\d)/.exec(cell ?? '')?.[1]);

describe('source registry', () => {
  it('is valid', () => {
    expect(validateRegistry(SOURCE_REGISTRY)).toEqual([]);
  });

  it('mirrors research/data-sources.md S1-S18 (ids, consulted, ratings)', () => {
    const table = dataSourcesTable();
    expect([...table.keys()]).toHaveLength(18);
    for (const [id, cells] of table) {
      const s = SOURCE_REGISTRY.find((d) => d.id === id);
      expect(s, id).toBeDefined();
      // cells: source, pinned at, consulted, coverage, licence, freshness, reliability, overall, feeds
      expect(s?.consulted, `${id} consulted`).toBe(cells[2]?.startsWith('yes'));
      expect(s?.ratings, id).toEqual({
        coverage: lead(cells[3]),
        licence: lead(cells[4]),
        freshness: lead(cells[5]),
        reliability: lead(cells[6]),
        overall: lead(cells[7]),
      });
      expect(s?.provisional, `${id} provisional`).toBe(
        (cells[7] ?? '').includes('provisional') || s?.consulted === false,
      );
    }
  });

  it('maps research citations to registry sources', () => {
    expect(
      sourceIdForCitation({
        kind: 'vendor-doc',
        url: 'https://www.intel.com/content/www/us/en/products/sku/208662/x/specifications.html',
        retrieved: '2026-12-20',
      }),
    ).toBe('S10');
    expect(
      sourceIdForCitation({
        kind: 'source',
        repo: 'chromium/src',
        path: 'ui/display/win/screen_win.cc',
        revision: '159.0.8154.112',
        checked: '2026-12-20',
      }),
    ).toBe('S15');
    expect(
      sourceIdForCitation({ kind: 'probe', run: 'research/notes/R4-probes/x.json', host: 'dev-win11-local' }),
    ).toBe('S8');
    expect(
      sourceIdForCitation({ kind: 'article', url: 'https://example.com/', retrieved: '2026-12-20' }),
    ).toBeUndefined();
  });

  it('reports which sources are due for a re-check', () => {
    const report = freshnessReport('2027-01-18');
    const byId = new Map(report.map((r) => [r.id, r]));
    expect(byId.get('S1')?.state).toBe('due'); // browser source: 28 days after 2026-12-20 is 2027-01-17
    expect(byId.get('S10')?.state).toBe('fresh'); // monthly: 31 days after 2026-12-20 is 2027-01-20
    expect(byId.get('S10')?.nextDue).toBe('2027-01-20');
    expect(byId.get('S7')?.state).toBe('never-retrieved');
    expect(byId.get('S12')?.state).toBe('run-needed');
    expect(byId.get('S14')?.state).toBe('not-date-driven');
    expect(report[0]?.state).toBe('due');
  });
});
