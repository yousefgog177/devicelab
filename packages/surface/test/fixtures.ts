import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export function readResearch<T = unknown>(rel: string): T {
  return JSON.parse(readFileSync(path.join(repoRoot, 'research', rel), 'utf8')) as T;
}
