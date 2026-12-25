import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../src/generated/sources.js';
import { exists, ROOT } from './helpers.js';

const allSources = BUNDLED_SOURCES.every((s) => exists(s.cachePath));

describe('bundled data', () => {
  it('records where each bundled source came from', () => {
    expect(BUNDLED_SOURCES.map((s) => s.key)).toEqual(
      expect.arrayContaining(['swList', 'bugList', 'dawnGpuInfo', 'webgpuTiers', 'angleStrings']),
    );
    for (const s of BUNDLED_SOURCES) expect(s.sha256, s.key).toMatch(/^[0-9a-f]{64}$/);
  });

  it.runIf(allSources)('src/generated is what scripts/bundle-data.mjs produces from the current sources', async () => {
    const script = path.join(ROOT, 'packages', 'graphics', 'scripts', 'bundle-data.mjs');
    const { generate } = (await import(/* @vite-ignore */ `file://${script.replace(/\\/g, '/')}`)) as {
      generate: () => Record<string, string>;
    };
    const files = generate();
    for (const [name, content] of Object.entries(files)) {
      const current = readFileSync(path.join(ROOT, 'packages', 'graphics', 'src', 'generated', name), 'utf8');
      expect(current, `${name} is stale; run pnpm --filter @devicelab/graphics bundle-data`).toBe(content);
    }
  });
});
