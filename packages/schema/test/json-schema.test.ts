import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { exportJsonSchemas, JSON_SCHEMA_TARGETS } from '../src/index.js';

const dir = fileURLToPath(new URL('../json-schema/', import.meta.url));

describe('JSON Schema export', () => {
  const out = exportJsonSchemas();

  it('exports every target', () => {
    expect(Object.keys(out).sort()).toEqual(Object.keys(JSON_SCHEMA_TARGETS).sort());
    for (const doc of Object.values(out)) expect(doc.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
  });

  it('keeps the rules that the Zod schema expresses through refinements', () => {
    const gpu = JSON.stringify(out['gpu-part.schema.json']);
    expect(gpu).toContain('"allOf"'); // record-class rule
    expect(gpu).toContain('"propertyNames"'); // GL enum names
    const record = JSON.stringify(out['source-record.schema.json']);
    expect(record).toContain('"contains"');
    expect(JSON.stringify(out['profile.schema.json'])).toContain('"$replace"');
  });

  it('matches the committed files (run `pnpm --filter @devicelab/schema export-json-schema` after a schema change)', () => {
    for (const [file, doc] of Object.entries(out)) {
      const path = dir + file;
      expect(existsSync(path), `${file} is missing`).toBe(true);
      expect(JSON.parse(readFileSync(path, 'utf8')), `${file} is stale`).toEqual(JSON.parse(JSON.stringify(doc)));
    }
  });
});
