// The composed example that references every generated part kind next to the hand-written ones.
import { checkResolved } from '@devicelab/rules';
import { describe, expect, it } from 'vitest';
import { resolveProfile } from '../src/index.js';
import { PROFILES_DIR } from './fixtures.js';

const ID = 'example-win11-edge-rtx5070ti-1440p-full';
const resolveFull = () => resolveProfile(ID, { repository: PROFILES_DIR });

describe(ID, () => {
  it('resolves with the built-in rules and no error findings', async () => {
    const r = await resolveFull();
    expect(r.rules.findings.filter((f) => f.severity === 'error')).toEqual([]);
    expect(r.value.tags).toContain('example');
    expect(r.value.description).toMatch(/^EXAMPLE profile/);
    expect(Object.keys(r.resolved.partFiles ?? {})).toEqual(
      expect.arrayContaining([
        'cpu/intel-core-ultra-7-155h',
        'os/windows-11-26300',
        'fonts/windows-11-26300',
        'theme/windows-11-26200-chromium',
        'display/1440p-125pct-generated',
        'gpu/nvidia-rtx-5070-ti',
        'browser/edge',
      ]),
    );
    expect(r.value.os).toMatchObject({ name: 'windows', version: '11', build: '26300' });
    expect(r.value.cpu).toMatchObject({ threads: 22, hardwareConcurrency: 22 });
    expect(r.value.fonts?.generics?.chromium?.['sans-serif']?.length).toBeGreaterThan(0);
    expect(r.value.theme).toMatchObject({ os: 'windows-11-26200', family: 'chromium', colorScheme: 'light' });
  });

  it('passes every rule without waivers (the font inventory counts as OS-level)', async () => {
    const r = await resolveFull();
    const result = checkResolved(r.resolved);
    expect(result.ok).toBe(true);
    expect(result.waived).toHaveLength(0);
  });

  it('a fonts value keeps the public label of the fonts part', async () => {
    const r = await resolveFull();
    const info = r.provenance('fonts.generics.chromium.sans-serif');
    expect(info?.recordedAt).toBe('fonts');
    expect(info?.chain.map((s) => s.layer)).toEqual(['part']);
    expect(info?.chain[0]).toMatchObject({
      source: 'part:fonts/windows-11-26300',
      path: 'data.generics.chromium.sans-serif',
      entry: { provenance: 'public', record: expect.stringMatching(/^research\/os\/font-defaults\.json#/) },
    });
    // The measured inventory stays measured and names the OS it was read on.
    expect(r.provenance('fonts.families')?.chain[0]?.entry).toMatchObject({
      provenance: 'measured',
      validFor: { os: ['windows-11-26300'] },
    });
  });

  it('an OS value keeps the measured label of the OS part, overriding the base profile OS', async () => {
    const r = await resolveFull();
    const info = r.provenance('os.build');
    expect(info?.chain.map((s) => s.source)).toEqual(['part:os/windows-11-26300']);
    expect(info?.chain[0]?.entry).toMatchObject({
      provenance: 'measured',
      status: 'unverified',
      validFor: { os: ['windows-11-26300'] },
    });
  });
});
