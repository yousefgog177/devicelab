import { DeviceLabError } from '@devicelab/schema';
import { describe, expect, it } from 'vitest';
import { applyRuntimeUpdate, resolveProfile } from '../src/index.js';
import { repo } from './fixtures.js';

describe('runtime updates', () => {
  it('applies allowed fields as the highest layer and reports the changes', async () => {
    const r = await resolveProfile('win11-chromium-base', { repository: repo() });
    const { resolution, changes } = await applyRuntimeUpdate(r, {
      theme: { colorScheme: 'dark' },
      permissions: { geolocation: 'granted' },
      timezone: 'Asia/Tokyo',
    });
    expect(resolution.value.theme?.colorScheme).toBe('dark');
    expect(changes).toEqual(
      expect.arrayContaining([
        { field: 'theme.colorScheme', from: 'light', to: 'dark' },
        { field: 'timezone', from: 'America/New_York', to: 'Asia/Tokyo' },
        { field: 'permissions.geolocation', from: undefined, to: 'granted' },
      ]),
    );
    expect(resolution.provenance('theme.colorScheme')?.chain.map((s) => s.layer)).toEqual([
      'runtime',
      'profile',
      'part',
    ]);
    // The original resolution is unchanged.
    expect(r.value.theme?.colorScheme).toBe('light');
    const second = await applyRuntimeUpdate(resolution, { theme: { colorScheme: 'light' } });
    expect(second.resolution.resolved.layers.at(-1)?.source).toBe('runtime:2');
  });

  it('refuses fields that cannot change during a session', async () => {
    const r = await resolveProfile('win11-chromium-base', { repository: repo() });
    const e = await applyRuntimeUpdate(r, { gpu: { ref: 'gpu/nvidia-rtx-5070' } }).catch((x) => x);
    expect(e).toBeInstanceOf(DeviceLabError);
    expect(e.reason).toBe('RUNTIME_FIELD');
    await expect(applyRuntimeUpdate(r, { locale: 'de-DE' })).rejects.toMatchObject({ reason: 'RUNTIME_FIELD' });
    await expect(applyRuntimeUpdate(r, { theme: { accentColor: 'red' } })).rejects.toMatchObject({
      reason: 'RUNTIME_FIELD',
    });
  });
});
