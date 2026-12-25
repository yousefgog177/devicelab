import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const profilesDir = path.join(repoRoot, 'profiles');
export const PROFILE = 'example-win11-edge-rtx5070ti-1440p';
export const BASE_PROFILE = 'example-win11-chromium-base';

/** The RTX 5070 Ti part's capture host (same PCI ids and driver), so the GPU plan picks the hardware tier. */
export const rtxHost = {
  os: 'windows',
  osVersion: '10.0.26300',
  arch: 'x64',
  gpu: '0x10de:0x2c05:32.0.16.2147',
} as const;

/** An environment without DEVICELAB_* variables, so the host's environment does not leak into tests. */
export const cleanEnv = (extra: Record<string, string> = {}): Record<string, string | undefined> => ({ ...extra });

export async function tempDir(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'devicelab-test-'));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}
