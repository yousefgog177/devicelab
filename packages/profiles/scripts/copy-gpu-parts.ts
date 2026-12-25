/**
 * Copies the generated GPU parts from research/gpu-dataset/parts/gpu/ to profiles/parts/gpu/, byte for byte.
 * The files are never edited here: regenerate them with tools/collectors/gpu-dataset/build-parts.mjs and re-run.
 * Each file is validated against GpuPart first; nothing is copied if any file fails.
 *
 * Run after building @devicelab/schema: `pnpm --filter @devicelab/profiles copy-gpu-parts`.
 */
import { copyFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GpuPart } from '@devicelab/schema';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const from = join(repoRoot, 'research', 'gpu-dataset', 'parts', 'gpu');
const to = join(repoRoot, 'profiles', 'parts', 'gpu');

const files = readdirSync(from)
  .filter((f) => f.endsWith('.json'))
  .sort();
const failures = [];
for (const f of files) {
  const result = GpuPart.safeParse(JSON.parse(readFileSync(join(from, f), 'utf8')));
  if (!result.success) failures.push(`${f}: ${result.error.message}`);
  else if (result.data.id !== basename(f, '.json'))
    failures.push(`${f}: id ${result.data.id} does not match the file name`);
}
if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exit(1);
}
mkdirSync(to, { recursive: true });
for (const f of files) {
  copyFileSync(join(from, f), join(to, f));
  console.log(`copied research/gpu-dataset/parts/gpu/${f} -> profiles/parts/gpu/${f}`);
}
