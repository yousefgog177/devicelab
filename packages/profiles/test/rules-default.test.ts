// The resolver runs the built-in rules of @devicelab/rules by default (plans/03 section 3, step 7).
import { describe, expect, it } from 'vitest';
import { resolveProfile } from '../src/index.js';
import { PROFILES_DIR } from './fixtures.js';

describe('default rules check', () => {
  it('resolves the example profile with the built-in rules and inlines the part files', async () => {
    const r = await resolveProfile('example-win11-edge-rtx5070ti-1440p', { repository: PROFILES_DIR });
    expect(r.rules.findings.filter((f) => f.severity === 'error')).toEqual([]);
    expect(r.rules.findings.length).toBeGreaterThan(0);
    expect(Object.keys(r.resolved.partFiles ?? {})).toContain('gpu/nvidia-rtx-5070-ti');
  });

  it('`check: false` turns the rules off', async () => {
    const r = await resolveProfile('example-win11-edge-rtx5070ti-1440p', { repository: PROFILES_DIR, check: false });
    expect(r.rules.findings).toEqual([]);
  });

  it('accepts the generated display part whose work area was measured by an OS probe (no browser)', async () => {
    const r = await resolveProfile(
      {
        id: 'example-win11-edge-generated-display',
        extends: 'example-win11-edge-rtx5070ti-1440p',
        display: { ref: 'display/1440p-125pct-generated' },
      },
      { repository: PROFILES_DIR },
    );
    expect(r.value.display?.availByLayout?.['windows-11-default']).toMatchObject({ width: 2048, height: 1104 });
    const entry = r.provenance('display.availByLayout.windows-11-default')?.chain[0]?.entry;
    expect(entry).toMatchObject({ provenance: 'measured', validFor: { os: ['windows-11-26300'] } });
    expect(r.rules.findings.filter((f) => f.severity === 'error')).toEqual([]);
    expect(r.rules.findings.map((f) => f.rule)).not.toContain('provenance.measured-has-capture');
  });
});
