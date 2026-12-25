# Note: configuration precedence conflict between plans/02 and plans/09

- Status: proposed (drafted 2026-12-25, needs owner review)
- Affects: plans/02-architecture.md "Configuration layering"; plans/09-developer-experience-and-release.md "Configuration file: `devicelab.config.ts`" (**Precedence**); `packages/devicelab/src/config.ts`.
- Nothing was edited. The proposed change to plans/02 is the diff below.

## The conflict

**plans/02 "Configuration layering"** lists its layers lowest first, with later layers winning:
1. built-in defaults per engine and profile family;
2. project configuration (`devicelab.config.ts`);
3. the profile, after composition;
4. matrix axis values;
5. `launch()` options;
6. environment variables (`DEVICELAB_ENGINE`, `DEVICELAB_GRID`, `DEVICELAB_CACHE_DIR`, …), for CI;
7. runtime updates (`session.update()`).

So environment variables override `launch()` options.

**plans/09 "Precedence"** lists its layers highest first:
1. `launch()` options;
2. `DEVICELAB_*` environment variables;
3. CLI flags, for CLI commands;
4. the configuration file;
5. the profile;
6. built-in defaults.

So `launch()` options override environment variables.

**The implementation** in `packages/devicelab/src/config.ts` lists its layers lowest first:
1. `default`;
2. `config-file` (`devicelab.config.{ts,mts,js,mjs,json}`, or `DEVICELAB_CONFIG`);
3. `cli`;
4. `env` (`DEVICELAB_*`);
5. `launch-option`.

This is plans/09's order, and the module header says so. Every resolved value records the layer that supplied it in `sources`, and the report carries the engine's source as `engine.selectedBy`. Tests pin both edges of the order:
- `packages/devicelab/test/launch.test.ts`, "a launch option beats DEVICELAB_ENGINE";
- `packages/cli/test/launch-browsers-compare.test.ts`: "DEVICELAB_ENGINE beats the --engine flag (plans/09: env > CLI flags)".

## Related differences found while checking

1. **Profile values and configuration are two chains, not one.** Both plans put "the profile" in the configuration list, and they disagree on where:
   - plans/02 puts the profile above the configuration file;
   - plans/09 puts it below.

   The code keeps them apart. `config.ts` resolves session configuration (engine, engine options, paths, clock, timeout, log level). `@devicelab/profiles` resolves profile values in its own order (ADR 0002 §2, step 4): `part` < `extends` < `profile` < `matrix` < `override` (`launch()` overrides) < `runtime` (`session.update()`). The keys of the two chains do not overlap, so in practice the "profile versus configuration file" question never arises.
2. **Environment variables above CLI flags.** plans/09 and the code both put environment variables above CLI flags. Many command-line tools do the opposite: an explicit flag beats an ambient variable. With this order, `devicelab launch p --engine lite` in a shell where `DEVICELAB_ENGINE=full` is exported runs full mode, and only the report's `selectedBy: env` explains why. This note does not propose changing it (open question 2).
3. **Variable names.**
   - plans/02 names `DEVICELAB_GRID` and `DEVICELAB_CACHE_DIR`; its "Usage" example is `DEVICELAB_CACHE_DIR=/ci/cache/devicelab npx vitest`.
   - `config.ts` reads `DEVICELAB_CACHE` and `DEVICELAB_BROWSERS_PATH` for the browser cache, and has no grid variable, because `grid` is a planned key that is ignored.
   - Unknown `DEVICELAB_*` variables are ignored silently, so the plans/02 example would have no effect today (open question 3).

## Recommendation

Adopt plans/09's order, which the code already implements: `launch()` options override everything else.

- **Explicit beats ambient.** A value written in a test's `launch()` call is the most specific statement of intent, made for one session. An environment variable is process-wide and often inherited without anyone noticing, for example from a CI template or a developer's shell profile.
- **It is the order that ships.** It matches the implementation and its tests, and plans/09 is the plan that specifies the user-facing configuration in detail.
- **The CI use case still works.** plans/02's reason for putting environment variables on top is `DEVICELAB_ENGINE=full npx vitest run`: run the same suite in full mode for one CI job. That works whenever the tests leave `engine` to the configuration file or the default, which is plans/02's own example (`defineConfig({ engine: 'lite' })`). A test that passes `engine` explicitly is asking for that engine, and overriding it from outside would make the test lie about what it ran.
- **The source stays visible.** `devicelab doctor --config` (plans/09), `ResolvedConfig.sources` and the report's `engine.selectedBy` show which layer won, so a surprising result can be diagnosed either way.

**Cost.** A suite that hard-codes `engine` in `launch()` cannot be redirected by CI without a code change. If that turns out to be needed, the narrow fix is a separate, explicitly named override, for example `DEVICELAB_FORCE_ENGINE`, that the report labels as forced. Changing the general order would be the wrong fix (open question 1).

## Change to plans/02 (applied 2026-12-25, owner default)

The change splits the list into the two chains the code uses and moves `launch()` options above environment variables. plans/02 is self-contained (PLAN.md "How the sub-plans are written"), so the new text names no other plan. It keeps plans/02's variable names, which are open question 3.

```diff
--- a/plans/02-architecture.md
+++ b/plans/02-architecture.md
@@ ## Configuration layering
-Values resolve in this order, later layers winning; the report records which layer supplied every value.
-1. Built-in defaults per engine and profile family.
-2. Project configuration: `devicelab.config.ts`, typed with `defineConfig`.
-3. The profile, after composition (`extends`, parts, overrides).
-4. The matrix axis values, when running a matrix.
-5. `launch()` options.
-6. Environment variables (`DEVICELAB_ENGINE`, `DEVICELAB_GRID`, `DEVICELAB_CACHE_DIR`, …), for CI.
-7. Runtime updates (`session.update()`), applied with the browser's own change events.
+Values resolve in two chains, later layers winning in each; the report records which layer supplied every value.
+
+**Session configuration** (engine and engine options, paths, clock, timeouts, logging):
+1. Built-in defaults per engine and profile family.
+2. Project configuration: `devicelab.config.ts`, typed with `defineConfig`.
+3. CLI flags, for CLI commands.
+4. Environment variables (`DEVICELAB_ENGINE`, `DEVICELAB_GRID`, `DEVICELAB_CACHE_DIR`, …), for CI.
+5. `launch()` options.
+
+**Profile values:**
+1. The profile, after composition (parts, then `extends`, then the profile's own values).
+2. The matrix axis values, when running a matrix.
+3. Profile overrides passed to `launch()`.
+4. Runtime updates (`session.update()`), applied with the browser's own change events.
+
+Environment variables set defaults for a whole CI job; an option a test passes to `launch()` still wins, so a suite that CI switches between engines leaves `engine` to the project configuration.
 
 Every layer passes through the Zod schema and the rules engine; a conflict is an error naming both layers.
@@ ### Usage
-DEVICELAB_ENGINE=full npx vitest run          # the same suite, full mode, for one CI job
+DEVICELAB_ENGINE=full npx vitest run          # the same suite, full mode, for one CI job (tests leave `engine` to the config)
```

**Optional follow-up to plans/09.** No edit is proposed here. Its precedence list keeps "5. the profile" between the configuration file and the defaults. To match the two-chain model, that line could be dropped and replaced by a sentence such as: "Profile values resolve separately: profile, matrix axis values, `launch()` overrides, runtime updates."

## Open questions

1. **A forced override.** Is a forced engine override for CI (for example `DEVICELAB_FORCE_ENGINE`, reported as forced) wanted now, or only when a real suite needs it?
2. **CLI flags against environment variables.** Keep environment variables above CLI flags (plans/09 and the code), or put CLI flags above environment variables, as most command-line tools do? Changing it needs a plans/09 edit and the CLI test above.
3. **Environment variable names.** Should plans/02's `DEVICELAB_CACHE_DIR` and `DEVICELAB_GRID` be renamed in the plan to match the code (`DEVICELAB_CACHE` or `DEVICELAB_BROWSERS_PATH`), or added to the code as aliases? Should unknown `DEVICELAB_*` variables produce a warning?
4. **Rule conflicts across layers.** The last plans/02 sentence ("a conflict is an error naming both layers") applies to rule violations between profile layers. Is it also meant for configuration, where precedence settles every overlap and no error arises today?
