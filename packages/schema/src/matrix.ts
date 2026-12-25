/**
 * Matrices (plans/03 section 3): a base profile, axes of profile paths, include/exclude, an id template and
 * optional pairwise sampling.
 */
import * as z from 'zod';
import { Id } from './common.js';

/** A dotted profile path such as `gpu.ref` or `network.shaping.preset`. */
export const AxisPath = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_-]+)*$/, 'axes are dotted profile paths such as gpu.ref');

/** Axis values are checked as profile-layer values when the matrix is expanded. */
const AxisValue = z.unknown();
const Combination = z.record(AxisPath, AxisValue);

export const Matrix = z
  .strictObject({
    $schema: z.string().optional(),
    matrix: Id,
    description: z.string().optional(),
    /** Id of the profile every combination extends. */
    base: Id,
    axes: z.record(AxisPath, z.array(AxisValue).min(1)),
    /** Extra combinations, added after the product (not subject to `exclude`). */
    include: z.array(Combination).optional(),
    /** Each entry removes every combination whose axis values equal all of the entry's values. */
    exclude: z.array(Combination.refine((c) => Object.keys(c).length > 0, 'empty exclude entry')).optional(),
    /** `{path}` or `{path|filter}` placeholders; filters: `basename`, `lower`. */
    idTemplate: z.string().min(1),
    sample: z.strictObject({ strategy: z.literal('pairwise'), seed: z.number().int() }).optional(),
  })
  .meta({ id: 'Matrix', title: 'devicelab profile matrix' });
export type Matrix = z.infer<typeof Matrix>;
