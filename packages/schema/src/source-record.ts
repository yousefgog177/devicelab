/**
 * Source records (plans/03 section 5): every normalised value with where it came from, its cross-check and its
 * review. Records may carry the dataset provenance label and confidence; the label's evidence rules follow
 * phase0-plan.md section 3.1 (measured needs a probe source, public needs a citable public source, inferred needs a
 * method and basis and is capped at 0.9).
 */
import * as z from 'zod';
import {
  Confidence,
  InferenceMethod,
  InferredConfidence,
  IsoDate,
  PartKind,
  ValidFor,
  VerificationStatus,
} from './common.js';

const optionalString = z.string().optional();

export const RecordSource = z
  .discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('probe'),
      /** Harvest or capture run, e.g. `harvest/2027-01-14/win11-chrome-132/probe-0007.json`. */
      run: z.string(),
      host: optionalString,
      browser: optionalString,
      os: optionalString,
      driver: optionalString,
      backend: optionalString,
      date: IsoDate.optional(),
    }),
    z.strictObject({
      kind: z.literal('dataset'),
      name: z.string(),
      url: z.string().url().optional(),
      retrieved: IsoDate,
      licence: optionalString,
    }),
    ...(['vendor-doc', 'source', 'article', 'spec'] as const).map((kind) =>
      z.strictObject({
        kind: z.literal(kind),
        url: z.string().url().optional(),
        ref: optionalString,
        title: optionalString,
        retrieved: IsoDate.optional(),
        licence: optionalString,
      }),
    ),
    z.strictObject({ kind: z.literal('user'), note: optionalString }),
  ])
  .meta({ id: 'RecordSource' });
export type RecordSource = z.infer<typeof RecordSource>;

export const CrossCheck = z.strictObject({
  verdict: z.enum(['agree', 'conflict', 'single-source', 'pending']),
  by: z.string(),
  at: IsoDate,
  note: optionalString,
});

export const Review = z.strictObject({
  state: z.enum(['draft', 'flagged', 'cross-checked', 'approved', 'corrected', 'rejected']),
  by: optionalString,
  at: IsoDate.optional(),
  note: optionalString,
});

const PUBLIC_SOURCE_KINDS = ['dataset', 'vendor-doc', 'source', 'article', 'spec'];
const probeSource = { properties: { kind: { const: 'probe' } }, required: ['kind'] };

const recordBase = {
  $schema: z.string().optional(),
  id: z.string().regex(/^rec-[A-Za-z0-9._@+-]+$/, 'record ids start with rec-'),
  subject: z.strictObject({ kind: z.union([PartKind, z.enum(['browser-surface', 'os-surface'])]), id: z.string() }),
  /** Path inside the subject's data, e.g. `webgl2.d3d11.MAX_TEXTURE_SIZE`. */
  path: z.string().min(1),
  value: z.unknown(),
  sources: z.array(RecordSource).min(1),
  crossCheck: CrossCheck.optional(),
  review: Review.optional(),
  validFrom: IsoDate.optional(),
  validTo: IsoDate.optional(),
  validFor: ValidFor.optional(),
};

const UnlabelledRecord = z.strictObject(recordBase);
const MeasuredRecord = z.strictObject({
  ...recordBase,
  provenance: z.literal('measured'),
  confidence: Confidence,
  status: VerificationStatus.optional(),
});
const PublicRecord = z.strictObject({
  ...recordBase,
  provenance: z.literal('public'),
  confidence: Confidence,
  status: VerificationStatus.optional(),
});
const InferredRecord = z.strictObject({
  ...recordBase,
  provenance: z.literal('inferred'),
  confidence: InferredConfidence,
  method: InferenceMethod,
  /** `record#field` references the inference used. */
  basis: z.array(z.string()).min(1),
  status: VerificationStatus,
});

export const SourceRecord = z
  .union([z.discriminatedUnion('provenance', [MeasuredRecord, PublicRecord, InferredRecord]), UnlabelledRecord])
  .superRefine((rec, ctx) => {
    if (!('provenance' in rec)) return;
    const kinds = rec.sources.map((s) => s.kind);
    if (rec.provenance === 'measured' && !kinds.includes('probe')) {
      ctx.addIssue({ code: 'custom', path: ['sources'], message: 'a measured value needs at least one probe source' });
    }
    if (rec.provenance === 'public') {
      if (!kinds.some((k) => PUBLIC_SOURCE_KINDS.includes(k))) {
        ctx.addIssue({ code: 'custom', path: ['sources'], message: 'a public value needs a citable public source' });
      }
      if (kinds.includes('probe')) {
        ctx.addIssue({ code: 'custom', path: ['sources'], message: 'a public value carries no capture' });
      }
    }
    if (rec.provenance === 'inferred' && kinds.includes('probe')) {
      ctx.addIssue({ code: 'custom', path: ['sources'], message: 'an inferred value carries no capture' });
    }
  })
  .meta({
    id: 'SourceRecord',
    title: 'devicelab source record',
    // JSON Schema form of the refinement above, so the exported schema gives the same verdict.
    allOf: [
      {
        if: { properties: { provenance: { const: 'measured' } }, required: ['provenance'] },
        // biome-ignore lint/suspicious/noThenProperty: JSON Schema if/then keyword
        then: { properties: { sources: { contains: probeSource } } },
      },
      {
        if: { properties: { provenance: { const: 'public' } }, required: ['provenance'] },
        // biome-ignore lint/suspicious/noThenProperty: JSON Schema if/then keyword
        then: {
          properties: {
            sources: {
              contains: { properties: { kind: { enum: PUBLIC_SOURCE_KINDS } } },
              not: { contains: probeSource },
            },
          },
        },
      },
      {
        if: { properties: { provenance: { const: 'inferred' } }, required: ['provenance'] },
        // biome-ignore lint/suspicious/noThenProperty: JSON Schema if/then keyword
        then: { properties: { sources: { not: { contains: probeSource } } } },
      },
    ],
  });
export type SourceRecord = z.infer<typeof SourceRecord>;
