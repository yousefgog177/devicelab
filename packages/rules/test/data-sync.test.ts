import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: plain ESM script without type declarations
import { buildAll, dataDir } from '../scripts/sync-data.mjs';
import { researchData } from '../src/index.js';

describe('bundled research data', () => {
  it('is what scripts/sync-data.mjs builds from research/ today (run `pnpm sync-data` when this fails)', () => {
    const built = buildAll() as Record<string, unknown>;
    for (const [name, value] of Object.entries(built)) {
      const committed = JSON.parse(readFileSync(join(dataDir as string, name), 'utf8'));
      expect(committed, name).toEqual(value);
    }
  });

  it('records which research files and revisions it was read from', () => {
    expect(researchData.angle.source).toBe('research/hardware/angle-strings.json');
    expect(researchData.webgpuTiers.chromiumVersion).toBe('159.0.8154.112');
    expect(researchData.deviceMemory.source).toContain('research/specs/value-rules.curated.json');
    expect(researchData.netKnobs.revision).toMatch(/^159\.0\.8154\.112/);
  });
});
