/**
 * CPU collector: research/hardware/cpu.json (hardware-cpu.schema.json) -> cpu part values (plans/03 section 1.4).
 *
 * Only records with vendor-sourced values become parts. Records with a status (`needs-decision`: the model is not
 * chosen yet) are skipped. Fields research does not give stay missing; the benchmark scores keep research's
 * `needs-device` status.
 */
import type { CpuPartData } from '@devicelab/schema';
import type { SecondSource } from '../crosscheck.js';
import { mbToKb, normaliseArch, type PciVendorRecord, vendorId } from '../normalise.js';
import {
  type MissingValue,
  missingStatusFor,
  missingValue,
  type NormalisedValue,
  type Origin,
  publicValue,
  type Subject,
  sortNormalised,
} from '../records.js';
import { sourceIdForCitation } from '../registry.js';
import { type ResearchCitation, type ResearchFile, type ResearchReview, toRecordSources } from '../research.js';
import { type CollectorOutput, partIdFor } from './types.js';

export const CPU_RESEARCH_FILE = 'research/hardware/cpu.json';

/** A record of research/hardware/cpu.json. */
export interface CpuResearchRecord {
  kind: 'cpu';
  cpu: string;
  assumed?: boolean;
  status?: string;
  role?: string;
  note?: string;
  pairsWithGpu?: string;
  vendor?: string;
  model?: string;
  architecture?: string;
  cores?: number;
  threads?: number;
  hybrid?: { performance?: number; efficient?: number; lowPowerEfficient?: number } | null;
  clocksGHz?: Record<string, number>;
  cacheMB?: Record<string, number>;
  isa?: string[];
  hardwareConcurrency?: { value: number; status: string; note?: string };
  benchmarks?: { status: string; probe?: string; scores?: Record<string, unknown> };
  integratedGpu?: string;
  integratedGpuDeviceId?: string;
  launch?: string;
  sources: ResearchCitation[];
  review: ResearchReview;
}

export interface CpuCollectorInput {
  cpu: ResearchFile<CpuResearchRecord>;
  /** research/hardware/pci-ids.json vendor records, for the vendor name mapping. */
  pciVendors: readonly PciVendorRecord[];
  /** research/hardware/pci-ids.json device records, for the integrated-GPU cross-check. */
  pciDevices?: readonly { kind: 'device'; vendor: string; device?: string; name?: string | null; subject?: string }[];
  pciFile?: string;
}

type CpuPath = keyof CpuPartData | `cacheKB.${'l1d' | 'l1i' | 'l2' | 'l3'}`;

export function collectCpu(input: CpuCollectorInput): CollectorOutput {
  const out: CollectorOutput = { subjects: [], skipped: [] };
  for (const rec of input.cpu.records) {
    if (rec.status !== undefined) {
      out.skipped.push({
        kind: 'cpu',
        subjectId: rec.cpu,
        status: rec.status,
        note: rec.note ?? 'research gives no values for this record',
      });
      continue;
    }
    out.subjects.push(collectOne(rec, input));
  }
  return out;
}

function collectOne(rec: CpuResearchRecord, input: CpuCollectorInput) {
  const subject: Subject = { kind: 'cpu', id: rec.cpu };
  const sources = toRecordSources(rec.sources);
  const sourceIds = [
    ...new Set(
      rec.sources.map((c) => sourceIdForCitation(c as Record<string, unknown>)).filter((s) => s !== undefined),
    ),
  ];
  const registryNames = sourceIds.join(', ') || 'unregistered source';
  const basis = `${registryNames}: vendor product specification`;
  const values: NormalisedValue[] = [];
  const missing: MissingValue[] = [];
  const origin = (field: string): Origin => ({ file: CPU_RESEARCH_FILE, key: rec.cpu, field });
  const add = (path: CpuPath, value: unknown, field: string, note?: string) => {
    if (value === undefined) return;
    values.push(
      publicValue({
        subject,
        path,
        value,
        sources,
        origin: origin(field),
        sourceIds,
        review: rec.review,
        basis,
        ...(note === undefined ? {} : { note }),
      }),
    );
  };
  const miss = (path: CpuPath, reason: string, field: string, status = 'not-in-research' as const) =>
    missing.push(missingValue(subject, path, status, reason, origin(field)));

  // vendor: canonical short name via the pci.ids vendor records (S6).
  if (rec.vendor !== undefined) {
    const mapped = vendorId(rec.vendor, input.pciVendors);
    add('vendor', mapped?.short ?? rec.vendor, 'vendor');
  }
  add('model', rec.model, 'model');
  add('cores', rec.cores, 'cores');
  add('threads', rec.threads, 'threads');

  const clocks = rec.clocksGHz ?? {};
  if (clocks.base !== undefined) add('baseClockGHz', clocks.base, 'clocksGHz.base');
  else if (clocks.performanceBase !== undefined) {
    add('baseClockGHz', clocks.performanceBase, 'clocksGHz.performanceBase', 'performance-core base frequency');
  } else {
    miss(
      'baseClockGHz',
      `research records no base frequency (clocksGHz has ${Object.keys(clocks).sort().join(', ') || 'nothing'}); a configurable-TDP frequency is not the base frequency`,
      'clocksGHz',
    );
  }
  if (clocks.maxTurbo !== undefined) add('boostClockGHz', clocks.maxTurbo, 'clocksGHz.maxTurbo', 'max turbo frequency');
  else miss('boostClockGHz', 'research records no max turbo frequency', 'clocksGHz');

  // cache: vendor MB -> part KB. Intel Smart Cache is the shared last-level (L3) cache.
  const cache = rec.cacheMB ?? {};
  const l3 = cache.l3 ?? cache.smartCache;
  if (l3 !== undefined) {
    add(
      'cacheKB.l3',
      mbToKb(l3),
      cache.l3 !== undefined ? 'cacheMB.l3' : 'cacheMB.smartCache',
      cache.l3 !== undefined ? undefined : `Intel Smart Cache ${l3} MB (shared last-level cache) x 1024`,
    );
  } else miss('cacheKB.l3', 'research records no last-level cache size', 'cacheMB');
  for (const level of ['l1d', 'l1i', 'l2'] as const) {
    const mb = cache[level];
    if (mb !== undefined) add(`cacheKB.${level}`, mbToKb(mb), `cacheMB.${level}`);
    else miss(`cacheKB.${level}`, `research records no ${level.toUpperCase()} cache size`, 'cacheMB');
  }

  if (rec.architecture !== undefined) add('arch', normaliseArch(rec.architecture), 'architecture');
  miss('microarchitecture', 'research records no microarchitecture name', 'microarchitecture');
  add('isaExtensions', rec.isa, 'isa');

  // hybrid: performance + (efficient + low-power efficient) must equal cores (rule hw.hybrid-sum).
  if (rec.hybrid !== undefined && rec.hybrid !== null) {
    const p = rec.hybrid.performance;
    const e = (rec.hybrid.efficient ?? 0) + (rec.hybrid.lowPowerEfficient ?? 0);
    if (p !== undefined && rec.cores !== undefined && p + e === rec.cores) {
      add(
        'hybrid',
        { performance: p, efficiency: e },
        'hybrid',
        rec.hybrid.lowPowerEfficient === undefined
          ? undefined
          : `efficiency = ${rec.hybrid.efficient ?? 0} efficient + ${rec.hybrid.lowPowerEfficient} low-power efficient cores`,
      );
    } else {
      miss('hybrid', `hybrid core split does not add up to ${rec.cores} cores in research`, 'hybrid');
    }
  }

  // benchmarks: research status carries through (needs-device), never a guessed score.
  const benchStatus = missingStatusFor(rec.benchmarks?.status) ?? 'not-in-research';
  const scores = rec.benchmarks?.scores ?? {};
  if (Object.keys(scores).length === 0) {
    missing.push(
      missingValue(
        subject,
        'benchmarks',
        benchStatus,
        'no benchmark score is recorded in research',
        origin('benchmarks'),
        rec.benchmarks?.probe,
      ),
    );
  }

  // Cross-check: the integrated GPU's PCI device id from the vendor page against pci.ids (S6). The id is not a cpu
  // part field, so the verdict is reported in meta, not merged.
  const seconds: SecondSource[] = [];
  const meta: Record<string, unknown> = {
    label: rec.model === undefined ? rec.cpu : `${rec.model} (vendor specification)`,
    subject: { file: CPU_RESEARCH_FILE, id: rec.cpu },
    reference: false,
    note: 'Generated from research by @devicelab/data-pipeline; values are vendor-stated (public), not measured on the device.',
  };
  if (rec.assumed === true) meta.assumedModel = true;
  if (rec.role !== undefined) meta.role = rec.role;
  if (rec.pairsWithGpu !== undefined) meta.pairsWithGpu = rec.pairsWithGpu;
  if (rec.hybrid === null) meta.hybrid = 'none (research: not a hybrid design)';
  if (rec.integratedGpuDeviceId !== undefined) {
    const dev = input.pciDevices?.find((d) => d.device === rec.integratedGpuDeviceId);
    meta.integratedGpuCheck = dev
      ? {
          verdict: 'agree',
          note: `vendor page device id ${rec.integratedGpuDeviceId} is "${dev.name}" in ${input.pciFile ?? 'pci.ids'}`,
        }
      : { verdict: 'single-source', note: `${rec.integratedGpuDeviceId} not found in pci.ids records` };
  }

  return {
    kind: 'cpu' as const,
    subjectId: rec.cpu,
    partId: partIdFor('cpu', rec.cpu),
    normalised: sortNormalised({ values, missing }),
    seconds,
    meta,
    generated: input.cpu.generated,
  };
}
