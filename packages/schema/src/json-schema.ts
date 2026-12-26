/**
 * JSON Schema export (z.toJSONSchema). scripts/export-json-schema.ts writes these to json-schema/, so editors can
 * validate files through `"$schema"` and other languages can read the schema.
 */
import * as z from 'zod';
import { Matrix } from './matrix.js';
import { GpuPart, PartFile } from './parts.js';
import { Profile, ProfileLayer, ResolvedProfile, ResolvedProfileValue } from './profile.js';
import { AppliedReport, EvidenceRecord } from './report.js';
import { SourceRecord } from './source-record.js';

const BASE = 'https://devicelab.dev/schema';

/** File name -> schema, for every exported JSON Schema. */
export const JSON_SCHEMA_TARGETS: Readonly<Record<string, z.ZodType>> = {
  'profile.schema.json': Profile as unknown as z.ZodType,
  'profile-layer.schema.json': ProfileLayer as unknown as z.ZodType,
  'resolved-profile-value.schema.json': ResolvedProfileValue,
  'resolved-profile.schema.json': ResolvedProfile,
  'part.schema.json': PartFile,
  'gpu-part.schema.json': GpuPart,
  'matrix.schema.json': Matrix,
  'source-record.schema.json': SourceRecord,
  'applied-report.schema.json': AppliedReport,
  'evidence-record.schema.json': EvidenceRecord,
};

/** Builds every JSON Schema document. */
export function exportJsonSchemas(): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [file, schema] of Object.entries(JSON_SCHEMA_TARGETS)) {
    const json = z.toJSONSchema(schema, { target: 'draft-2020-12', reused: 'ref', unrepresentable: 'throw' });
    const { $schema, ...rest } = json as Record<string, unknown>;
    // `$schema` is allowed at the top of every file, so editors can point at these documents.
    out[file] = { $schema, $id: `${BASE}/${file.replace('.schema.json', '.json')}`, ...rest };
  }
  return out;
}
