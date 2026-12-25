/**
 * Writes the JSON Schema documents of @devicelab/schema to packages/schema/json-schema/.
 * Run after building: `pnpm --filter @devicelab/schema export-json-schema` (Node 24 runs this file directly).
 * test/json-schema.test.ts fails when the committed files drift from the Zod schema.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportJsonSchemas } from '../dist/index.js';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'json-schema');
mkdirSync(outDir, { recursive: true });
for (const [file, schema] of Object.entries(exportJsonSchemas())) {
  writeFileSync(join(outDir, file), `${JSON.stringify(schema, null, 2)}\n`);
  console.log(`wrote json-schema/${file}`);
}
