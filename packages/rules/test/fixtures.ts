// Test fixtures built from research data (read only): the real RTX 5070 Ti GPU part, its dataset record, and the
// 1440p-125pct display record. The consistent example mirrors the part's capture context (Edge 159.0.4402.78 on
// Windows 11 build 26300, ANGLE D3D11), so its measured values apply to it as measured.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type {
  DisplayPartData,
  GpuFormFactor,
  GpuPartData,
  PartFile,
  ProvenanceEntry,
  RulesProfile,
  Size,
} from '../src/index.js';
import { type CheckOptions, checkProfile, type RuleOutcome } from '../src/index.js';

export const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

export function readResearch<T>(rel: string): T {
  return JSON.parse(readFileSync(`${repoRoot}${rel}`, 'utf8')) as T;
}

/** Deep-mutable copy type for crafting contradictions in tests. */
export type Draft<T> = T extends readonly (infer U)[]
  ? Draft<U>[]
  : T extends object
    ? { -readonly [K in keyof T]: Draft<T[K]> }
    : T;

interface DatasetRecordFile {
  records: { id: string; subject: { formFactor: GpuFormFactor } }[];
}

function formFactorOf(part: PartFile<GpuPartData>): GpuFormFactor {
  const recordFile = readResearch<DatasetRecordFile>(String(part.meta?.recordFile));
  const record = recordFile.records.find((r) => r.id === part.meta?.recordId);
  if (!record) throw new Error(`record ${String(part.meta?.recordId)} not found`);
  return record.subject.formFactor;
}

export function gpuPartFile(id: string): PartFile<GpuPartData> {
  return readResearch<PartFile<GpuPartData>>(`research/gpu-dataset/parts/gpu/${id}.json`);
}

/** The part's provenance map moved to profile paths (`data.x` -> `gpu.x`), as the resolver would. */
export function gpuProvenance(part: PartFile): Record<string, ProvenanceEntry> {
  return Object.fromEntries(Object.entries(part.provenance ?? {}).map(([k, v]) => [k.replace(/^data\./, 'gpu.'), v]));
}

interface DisplayRecord {
  kind: string;
  display: string;
  physical: Size;
  scaleFactor: number;
  css: Size;
  devicePixelRatio: number;
  colorDepth: { value: number };
  gamut: { value: DisplayPartData['gamut'] };
  hdr: { value: boolean };
  refreshRate: { value: number };
  orientation: DisplayPartData['orientation'];
  perOs: Record<string, { avail?: { width?: number; height?: number } }>;
}

/** A display part from research/hardware/display.json, with the available area for `os`. */
export function displayPartFile(id: string, os = 'windows-11'): PartFile<DisplayPartData> {
  const src = readResearch<{ records: DisplayRecord[] }>('research/hardware/display.json');
  const r = src.records.find((x) => x.kind === 'display' && x.display === id);
  if (!r) throw new Error(`display ${id} not found`);
  const avail = r.perOs[os]?.avail;
  return {
    kind: 'display',
    id,
    data: {
      physical: r.physical,
      scaleFactor: r.scaleFactor,
      css: r.css,
      ...(avail?.width !== undefined && avail.height !== undefined
        ? { avail: { width: avail.width, height: avail.height } }
        : {}),
      devicePixelRatio: r.devicePixelRatio,
      colorDepth: r.colorDepth.value,
      pixelDepth: r.colorDepth.value,
      ...(r.gamut.value !== undefined ? { gamut: r.gamut.value } : {}),
      hdr: r.hdr.value,
      refreshRate: r.refreshRate.value,
      ...(r.orientation !== undefined ? { orientation: r.orientation } : {}),
    },
  };
}

export const rtx5070Ti = gpuPartFile('nvidia-rtx-5070-ti');
export const display1440p = displayPartFile('1440p-125pct');

export const parts: Readonly<Record<string, PartFile>> = {
  'gpu/nvidia-rtx-5070-ti': rtx5070Ti,
  'display/1440p-125pct': display1440p,
};

/** A resolved profile as the resolver would produce it from the RTX 5070 Ti part; consistent with every rule. */
export function consistentProfile(): Draft<RulesProfile> {
  const profile: RulesProfile = {
    id: 'win11-edge159-rtx5070ti-1440p',
    browser: { name: 'edge', version: '159.0.4402.78', channel: 'stable', settings: { zoom: 1 } },
    os: { name: 'windows', version: '11', build: '26300', arch: 'x64' },
    gpu: {
      ...rtx5070Ti.data,
      formFactor: formFactorOf(rtx5070Ti),
      ref: 'gpu/nvidia-rtx-5070-ti',
      backend: 'd3d11',
      powerPreference: 'high-performance',
    },
    display: {
      ...display1440p.data,
      ref: 'display/1440p-125pct',
      screens: 1,
      viewport: { width: 2048, height: 1000 },
    },
    memory: { deviceMemoryGB: 16 },
    network: { tls: {}, dns: { httpsRecords: true } },
    provenance: gpuProvenance(rtx5070Ti),
  };
  return structuredClone(profile) as Draft<RulesProfile>;
}

/** A consistent example changed by `mutate`; the result is still a fresh deep copy. */
export function variant(mutate: (p: Draft<RulesProfile>) => void): RulesProfile {
  const p = consistentProfile();
  mutate(p);
  return p;
}

/** Views a value as its deep-mutable draft type (no copy). */
export function draft<T>(value: T): Draft<T> {
  return value as Draft<T>;
}

export function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

/** Runs one built-in rule on a profile with the fixture parts. */
export function outcome(rule: string, profile: RulesProfile, options: CheckOptions = {}): RuleOutcome {
  const result = checkProfile(profile, { parts, ...options, only: [rule] });
  const first = result.outcomes[0];
  if (!first) throw new Error(`rule ${rule} did not run`);
  return first;
}

/** All violation paths of an outcome, flattened. */
export function paths(o: RuleOutcome): string[] {
  return o.violations.flatMap((v) => v.paths);
}
