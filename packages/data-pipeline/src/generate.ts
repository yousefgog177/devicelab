/**
 * Runs the pipeline over the research tree: collect -> normalise -> cross-check -> (review decisions) -> merge, for
 * the cpu, display, os, fonts and theme parts. The output depends only on the research files (and the review queue when one is
 * given), so a re-run writes byte-identical parts.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CorePartKind, PartFile } from '@devicelab/schema';
import { type CpuResearchRecord, collectCpu } from './collectors/cpu.js';
import {
  collectDisplays,
  type DisplayProbe,
  type DisplayResearchRecord,
  type DisplayRulesRecord,
} from './collectors/display.js';
import {
  collectFonts,
  FONT_DEFAULTS_FILE,
  FONT_SETS_DIR,
  type FontDefaultsRecord,
  type FontInventory,
  type OsFontSet,
  R9_VERDICTS_FILE,
  type ResearchVerdict,
} from './collectors/fonts.js';
import { type HarvestFile, type HarvestStatusLike, harvestFilesOf } from './collectors/harvest.js';
import {
  collectDevHostOs,
  collectOs,
  DEV_HOST_OS_INFO_FILE,
  HARVEST_STATUS_FILE,
  type OsInfoProbe,
  UA_CH_OBSERVATION_FILE,
  type UaChObservationFile,
} from './collectors/os.js';
import { collectTheme, type HarvestStatusRecord } from './collectors/theme.js';
import type { CollectedSubject, SkippedSubject } from './collectors/types.js';
import { type CrossCheckResult, crossCheckAll } from './crosscheck.js';
import { compareStrings } from './json.js';
import {
  applyReviewDecisions,
  mergePart,
  partPath,
  readPartFile,
  serialisePart,
  type WriteOutcome,
  writePart,
} from './merge.js';
import type { PciVendorRecord } from './normalise.js';
import type { MissingValue, NormalisedValue } from './records.js';
import { type ResearchFile, readResearchJson } from './research.js';
import type { ReviewQueue } from './review.js';

/** Written to `meta.generator`; also the guard that keeps the writer off files it did not create. */
export const GENERATOR = 'packages/data-pipeline (generateParts)';
/** Name recorded as the cross-check actor. */
export const CROSSCHECK_ACTOR = 'data-pipeline-crosscheck';

export interface GeneratedPart {
  part: PartFile;
  subject: CollectedSubject;
  values: NormalisedValue[];
  missing: MissingValue[];
  crossChecks: CrossCheckResult[];
  skipped: { id: string; reason: string }[];
}

export interface GenerateResult {
  parts: GeneratedPart[];
  skippedSubjects: SkippedSubject[];
}

export interface GenerateOptions {
  /** Repository root (contains research/ and profiles/). */
  repoRoot: string;
  /** Review queue whose decisions apply before merge. Without one every part is a preview. */
  queue?: ReviewQueue;
}

type PciRecord = PciVendorRecord | { kind: 'device'; vendor: string; device?: string; name?: string | null };

/** Collects every subject from research. */
export function collectAll(repoRoot: string): { subjects: CollectedSubject[]; skipped: SkippedSubject[] } {
  const read = <T>(file: string): T => readResearchJson<T>(repoRoot, file);
  const pci = read<ResearchFile<PciRecord>>('research/hardware/pci-ids.json');
  const pins = read<Record<string, unknown>>('research/pins.json');
  const cpu = collectCpu({
    cpu: read<ResearchFile<CpuResearchRecord>>('research/hardware/cpu.json'),
    pciVendors: pci.records.filter((r): r is PciVendorRecord => r.kind === 'vendor'),
    pciDevices: pci.records.filter(
      (r): r is { kind: 'device'; vendor: string; device?: string; name?: string | null } => r.kind === 'device',
    ),
    pciFile: 'research/hardware/pci-ids.json',
  });
  const display = collectDisplays({
    display: read<ResearchFile<DisplayResearchRecord | DisplayRulesRecord>>('research/hardware/display.json'),
    pins: pins as { assumedM1ProfileSet?: { displays?: string[] } },
    readProbe: (run) => (existsSync(join(repoRoot, run)) ? read<DisplayProbe>(run) : undefined),
  });
  const harvestStatus = read<{ generated?: string; records?: (HarvestStatusRecord & HarvestStatusLike)[] }>(
    HARVEST_STATUS_FILE,
  );
  const harvests = harvestFilesOf(harvestStatus.records ?? [])
    .filter((file) => existsSync(join(repoRoot, file)))
    .map((file) => ({ file, harvest: read<HarvestFile>(file) }));
  const os = collectOs({
    pins: pins as { checked?: string; assumedM1ProfileSet?: { os?: string[] } },
    valueRules: read('research/specs/value-rules.curated.json'),
    harvestStatus,
  });
  const optional = <T>(file: string): T | undefined => (existsSync(join(repoRoot, file)) ? read<T>(file) : undefined);
  const osInfo = optional<OsInfoProbe>(DEV_HOST_OS_INFO_FILE);
  const uaCh = optional<UaChObservationFile>(UA_CH_OBSERVATION_FILE);
  const devOs =
    uaCh === undefined ? { subjects: [], skipped: [] } : collectDevHostOs({ uaCh, ...(osInfo ? { osInfo } : {}) });
  const fontSetFiles = existsSync(join(repoRoot, FONT_SETS_DIR))
    ? readdirSync(join(repoRoot, FONT_SETS_DIR))
        .filter((n) => n.endsWith('.json'))
        .sort(compareStrings)
        .map((n) => `${FONT_SETS_DIR}/${n}`)
    : [];
  const fonts = collectFonts({
    fontSets: fontSetFiles.map((file) => ({ file, set: read<OsFontSet>(file) })),
    fontDefaults: read<ResearchFile<FontDefaultsRecord>>(FONT_DEFAULTS_FILE),
    readInventory: (file) => optional<FontInventory>(file),
    readProbeText: (file) =>
      existsSync(join(repoRoot, file)) ? readFileSync(join(repoRoot, file), 'utf8') : undefined,
    verdicts: optional<ResearchVerdict[]>(R9_VERDICTS_FILE) ?? [],
    harvestStatus,
    harvests,
    readShippedFamilies: (osId) => {
      const file = `research/os/harvest/${osId}/os-font-families.json`;
      const doc = optional<{ families?: unknown; method?: unknown }>(file);
      if (doc === undefined || !Array.isArray(doc.families)) return undefined;
      return {
        file,
        families: doc.families.filter((f): f is string => typeof f === 'string'),
        ...(typeof doc.method === 'string' ? { method: doc.method } : {}),
      };
    },
  });
  const theme = collectTheme({ harvestStatus, harvests });
  const all = [cpu, display, os, devOs, fonts, theme];
  return { subjects: all.flatMap((c) => c.subjects), skipped: all.flatMap((c) => c.skipped) };
}

/** Builds every part in memory (nothing is written). */
export function generateParts(opts: GenerateOptions): GenerateResult {
  const { subjects, skipped } = collectAll(opts.repoRoot);
  const partsRoot = join(opts.repoRoot, 'profiles', 'parts');
  const parts: GeneratedPart[] = [];
  for (const s of subjects) {
    const checked = crossCheckAll(s.normalised.values, s.seconds, { by: CROSSCHECK_ACTOR, at: s.generated });
    const values = opts.queue ? applyReviewDecisions(checked.values, opts.queue) : checked.values;
    const previous = readPartFile(partPath(partsRoot, s.kind, s.partId));
    const ownPrevious = previous?.meta?.generator === GENERATOR ? previous : undefined;
    const { part, skipped: skippedRecords } = mergePart({
      kind: s.kind,
      id: s.partId,
      values,
      missing: s.normalised.missing,
      generator: GENERATOR,
      generated: s.generated,
      meta: s.meta,
      previous: ownPrevious,
      requireApproved: false,
    });
    parts.push({
      part,
      subject: s,
      values,
      missing: s.normalised.missing,
      crossChecks: checked.results,
      skipped: skippedRecords,
    });
  }
  return { parts, skippedSubjects: skipped };
}

/** Writes generated parts under `profiles/parts/`. Never overwrites a file another generator or a person wrote. */
export function writeGeneratedParts(
  repoRoot: string,
  parts: readonly GeneratedPart[],
): { file: string; outcome: WriteOutcome }[] {
  const partsRoot = join(repoRoot, 'profiles', 'parts');
  return parts.map((g) => ({
    file: partPath(partsRoot, g.part.kind as CorePartKind, g.part.id),
    outcome: writePart(partsRoot, g.part, GENERATOR),
  }));
}

/** Files whose content on disk differs from what the generator produces (empty when up to date). */
export function staleParts(repoRoot: string, parts: readonly GeneratedPart[]): string[] {
  const partsRoot = join(repoRoot, 'profiles', 'parts');
  const stale: string[] = [];
  for (const g of parts) {
    const file = partPath(partsRoot, g.part.kind as CorePartKind, g.part.id);
    if (!existsSync(file) || readFileSync(file, 'utf8') !== serialisePart(g.part)) stale.push(file);
  }
  return stale;
}
