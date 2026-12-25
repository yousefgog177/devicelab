/**
 * Zod parse options for cold starts (plans/03 section 7 "Performance": resolve one profile cold <= 50 ms).
 *
 * Zod 4 compiles a fast path (`new Function`) for each object schema the first time it parses with the JIT on. For a
 * resolve in a fresh process that compilation costs more than the parse it speeds up, because each schema parses only
 * a handful of values. So the first {@link COLD_PARSES} parses of each top-level schema run jitless (Zod's own
 * per-call `jitless` option, which gives the same result), and later parses use the compiled fast path, keeping warm
 * resolves fast.
 */

/** Parses of one schema that run jitless before Zod's compiled fast path is used. */
export const COLD_PARSES = 2;

const uses = new WeakMap<object, number>();

/** The parse context for the next parse with `schema`: jitless for its first {@link COLD_PARSES} parses. */
export function parseContext(schema: object): { jitless: boolean } {
  const n = uses.get(schema) ?? 0;
  if (n < COLD_PARSES) uses.set(schema, n + 1);
  return { jitless: n < COLD_PARSES };
}
