/**
 * Layer form of a schema: what a profile file, a matrix axis value or an override may contain
 * (plans/03 section 3, merge semantics).
 *
 * - every object key is optional, and `null` deletes the key so the default applies;
 * - an object may carry `"$replace": true` to replace the lower layers' object wholesale;
 * - an array may be given whole (it replaces the lower one) or as `{ "$append": [...] }` / `{ "$remove": [...] }`.
 *
 * Array elements are never partial: arrays are replaced or edited as a whole, so their items keep the resolved
 * schema. Maps typed as records (for example `gpu.webgl2`, keyed by backend) take `null` values but not `$replace`.
 */
import * as z from 'zod';

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** TypeScript form of a layer (mirrors {@link toLayerSchema}). */
export type Layer<T> = T extends readonly (infer E)[]
  ? E[] | { $append: E[] } | { $remove: E[] }
  : T extends Record<string, unknown>
    ? { [K in keyof T]?: Layer<Exclude<T[K], undefined>> | null } & { $replace?: true }
    : T;

export const DIRECTIVE_KEYS = ['$replace', '$append', '$remove'] as const;

const cache = new WeakMap<z.ZodType, z.ZodType>();

function copyMeta(from: z.ZodType, to: z.ZodType, isObject: boolean): z.ZodType {
  const meta = z.globalRegistry.get(from);
  if (!meta) return to;
  const { id, ...rest } = meta as Record<string, unknown> & { id?: string };
  if (isObject && rest.propertyNames) {
    rest.propertyNames = { anyOf: [rest.propertyNames as Json, { const: '$replace' }] };
  }
  // `allOf` conditions describe whole parts, not layers.
  delete rest.allOf;
  if (Object.keys(rest).length === 0 && id === undefined) return to;
  return to.meta(id === undefined ? rest : { ...rest, id: `${id}Layer` });
}

function layerField(s: z.ZodType): z.ZodType {
  return toLayerSchema(unwrapOptional(s)).nullable().optional();
}

function unwrapOptional(s: z.ZodType): z.ZodType {
  let cur = s;
  while (cur instanceof z.ZodOptional || cur instanceof z.ZodNullable) cur = cur.unwrap() as z.ZodType;
  return cur;
}

/** Builds the layer form of a resolved schema at runtime. */
export function toLayerSchema(schema: z.ZodType): z.ZodType {
  const hit = cache.get(schema);
  if (hit) return hit;
  let out: z.ZodType;
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) {
    out = toLayerSchema(schema.unwrap() as z.ZodType);
  } else if (schema instanceof z.ZodObject) {
    const shape: Record<string, z.ZodType> = {};
    for (const [k, v] of Object.entries(schema.shape as Record<string, z.ZodType>)) shape[k] = layerField(v);
    shape.$replace = z.literal(true).optional();
    const catchall = schema.def.catchall as z.ZodType | undefined;
    let obj: z.ZodType;
    if (catchall === undefined || catchall instanceof z.ZodNever) obj = z.strictObject(shape);
    else obj = z.strictObject(shape).catchall(layerField(catchall));
    out = copyMeta(schema, obj, true);
  } else if (schema instanceof z.ZodArray) {
    const items = z.array(schema.element as z.ZodType);
    out = z.union([schema, z.strictObject({ $append: items }), z.strictObject({ $remove: items })]);
  } else if (schema instanceof z.ZodUnion) {
    const options = (schema.options as readonly z.ZodType[]).map((o) => toLayerSchema(o));
    out = z.union(options as unknown as [z.ZodType, z.ZodType, ...z.ZodType[]]);
  } else if (schema instanceof z.ZodRecord) {
    const def = schema.def as unknown as { keyType: z.ZodType; valueType: z.ZodType };
    out = copyMeta(schema, z.partialRecord(def.keyType as z.ZodString, layerField(def.valueType)), false);
  } else {
    out = schema;
  }
  cache.set(schema, out);
  return out;
}
