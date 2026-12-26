/**
 * @devicelab/data-pipeline: research ingestion, normalisation, cross-checking, review queue and part generation
 * (plans/03 section 5).
 *
 *   1 register source  registry.ts   SOURCE_REGISTRY (research/data-sources.md S1-S18 and more)
 *   2 collect          research.ts, collectors/*
 *   3 normalise        records.ts, normalise.ts
 *   4 cross-check      crosscheck.ts
 *   5 review           review.ts     file-based queue; only a person approves
 *   6 merge            merge.ts      part files with a provenance map
 *   7 CI rules         ci.ts         part checks (composed profiles: @devicelab/rules)
 *   8 freshness        freshness.ts
 *
 * generate.ts runs steps 2-6 over the research tree for cpu, display, os, fonts and theme parts.
 */
export const packageName = '@devicelab/data-pipeline';

export * from './ci.js';
export * from './collectors/cpu.js';
export {
  collectDisplays,
  DISPLAY_RESEARCH_FILE,
  type DisplayCollectorInput,
  type DisplayProbe,
  type DisplayResearchRecord,
  type DisplayRulesRecord,
} from './collectors/display.js';
export * from './collectors/fonts.js';
export * from './collectors/harvest.js';
export {
  collectDevHostOs,
  collectOs,
  DEV_HOST_OS_INFO_FILE,
  type DevHostOsInput,
  devHostOsId,
  HARVEST_STATUS_FILE,
  type OsCollectorInput,
  type OsInfoProbe,
  PINS_FILE,
  parseOsId,
  UA_CH_OBSERVATION_FILE,
  type UaChObservationFile,
  VALUE_RULES_FILE,
} from './collectors/os.js';
export * from './collectors/theme.js';
export * from './collectors/types.js';
export * from './crosscheck.js';
export * from './freshness.js';
export * from './generate.js';
export * from './json.js';
export * from './merge.js';
export * from './normalise.js';
export * from './records.js';
export * from './registry.js';
export * from './research.js';
export * from './review.js';
