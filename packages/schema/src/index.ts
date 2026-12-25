/**
 * @devicelab/schema: profile types, the Zod schema and the exported JSON Schema (plans/02, plans/03 sections 1-5).
 *
 * Every schema is exported as a value and a type of the same name, so `Profile.parse(json)` and
 * `const p: Profile = ...` both work.
 */
export const packageName = '@devicelab/schema';

export * from './common.js';
export * from './errors.js';
export * from './json-schema.js';
export * from './layer.js';
export * from './matrix.js';
export * from './migrate.js';
export * from './parts.js';
export * from './profile.js';
export * from './report.js';
export * from './sections.js';
export * from './source-record.js';
