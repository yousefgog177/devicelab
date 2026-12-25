import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type CliDeps, runCli } from '../src/index.js';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const capturesDir = path.join(repoRoot, 'research', 'gpu-dataset', 'pilot', 'captures');
/** The pilot record file (the pilot RTX 5070 Ti record only, kept as history) and its record. */
export const PILOT_RECORDS_FILE = path.join(
  repoRoot,
  'research',
  'gpu-dataset',
  'records',
  'nvidia-blackwell-pilot.json',
);
export const PILOT_RECORD = 'gpurec-nvidia-rtx-5070-ti-pilot-dev-win11';
/** The measured-reference RTX 5070 Ti record the GPU parts come from. */
export const REFERENCE_RECORD = 'gpurec-nvidia-rtx-5070-ti-reference-win11';
/** The records file that holds the reference record. */
export const REFERENCE_RECORDS_FILE = path.join(
  repoRoot,
  'research',
  'gpu-dataset',
  'records',
  'nvidia-blackwell-reference.json',
);
export const referenceCapturesDir = path.join(repoRoot, 'research', 'gpu-dataset', 'reference', 'captures');
/** The three Edge 159.0.4402.78 reference probe captures (kit 0.2.2); the Brave ones are browser-modified. */
export const referenceEdgeCaptures = ['042113', '042136', '042151'].map((t) =>
  path.join(referenceCapturesDir, `cap-2026-12-25-nvidia-2c05-edge159-d3d11-${t}.json`),
);
export const PROFILE = 'example-win11-edge-rtx5070ti-1440p';
export const BASE_PROFILE = 'example-win11-chromium-base';
export const MATRIX_FILE = path.join(repoRoot, 'profiles', 'matrices', 'example-win11-chromium-gpus.json');
/** The RTX 5070 Ti part's capture host GPU and driver. */
export const RTX_HOST_GPU = '0x10de:0x2c05:32.0.16.2147';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  json: () => unknown;
}

/**
 * Runs the CLI in-process from the repository root, with no DEVICELAB_* variables from the host (unless given), so
 * the repository's real `profiles/` directory is used.
 */
export async function run(
  args: string[],
  options: { env?: Record<string, string>; cwd?: string; deps?: CliDeps } = {},
): Promise<RunResult> {
  let stdout = '';
  let stderr = '';
  const code = await runCli(
    args,
    { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) },
    { cwd: options.cwd ?? repoRoot, env: options.env ?? {}, ...(options.deps ? { deps: options.deps } : {}) },
  );
  return { code, stdout, stderr, json: () => JSON.parse(stdout) };
}

export async function tempDir(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'devicelab-cli-test-'));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}
