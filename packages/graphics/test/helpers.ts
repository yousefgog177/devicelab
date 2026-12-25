import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GpuPart } from '../src/types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..', '..', '..');

export const readJson = <T = unknown>(rel: string): T => JSON.parse(readFileSync(path.join(ROOT, rel), 'utf8')) as T;
export const readText = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
export const exists = (rel: string): boolean => existsSync(path.join(ROOT, rel));

export type PartId = 'nvidia-rtx-5070-ti' | 'nvidia-rtx-5070' | 'nvidia-rtx-5060-ti' | 'nvidia-rtx-5080';
export const PART_IDS: PartId[] = ['nvidia-rtx-5070-ti', 'nvidia-rtx-5070', 'nvidia-rtx-5060-ti', 'nvidia-rtx-5080'];
export const part = (id: PartId): GpuPart => readJson<GpuPart>(`research/gpu-dataset/parts/gpu/${id}.json`);

/** A part with its PCI ids replaced (for host / profile pairs across vendors). The capabilities stay the source's. */
export function relabel(p: GpuPart, vendor: string, device: string, name: string): GpuPart {
  const copy = structuredClone(p);
  copy.id = `${p.id}-as-${vendor}-${device}`;
  copy.data.pci = { vendor, device };
  delete copy.data.identity;
  delete copy.data.decisions;
  if (copy.data.webgpu?.chromium) delete copy.data.webgpu.chromium.adapterInfo;
  copy.meta = { ...copy.meta, name };
  return copy;
}

/** The pilot's measured context: RTX 5070 Ti, driver 32.0.16.2147, Windows 10.0.26300, ANGLE D3D11, FL 12.1. */
export const PILOT = {
  driver: { vendor: 'NVIDIA', version: '32.0.16.2147' },
  os: { name: 'windows' as const, version: '10.0.26300' },
  backend: 'd3d11' as const,
  d3d11FeatureLevel: '12.1',
};
