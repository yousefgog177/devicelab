# ADR 0002: Profile composition model

- Status: accepted (owner, 2026-12-25; drafted the same day). Open questions inside take their recommended options
- Records: how parts, `extends`, overrides and matrices combine, and the order in which conflicts resolve (plans/02-architecture.md "ADRs", row 2).

## Context

- **Plan.** plans/03-profiles-and-data.md §2 ("Parts": part file format, `version`, a provenance map keyed by JSON paths) and §3 ("Composition": an 8-step resolution algorithm, a merge-semantics table, matrices with include, exclude, pruning and pairwise sampling, and runtime overrides). plans/02-architecture.md "Conventions" asks for profiles built from reusable parts. "Versioning" asks for a profile `schemaVersion` with migration functions. "Error model" lists `EB_PROFILE_INVALID` and `EB_RULE_VIOLATION`.
- **Code that implements it.**
  - `packages/profiles/src/resolve.ts`: extends linearisation, ref resolution, the layer order, validation and the rules hook.
  - `packages/profiles/src/merge.ts`: merge directives and the provenance recorder.
  - `packages/profiles/src/provenance.ts`: provenance lookup and dataset labels.
  - `packages/profiles/src/matrix.ts`: expansion, pairwise sampling, id templates and pruning.
  - `packages/profiles/src/defaults.ts`: constant and derived defaults.
  - `packages/profiles/src/runtime.ts`: runtime updates.
  - `packages/profiles/src/repository.ts`: the on-disk layout.
  - `packages/schema/src/layer.ts`: the layer form of a schema.
  - `packages/schema/src/profile.ts`: `Profile`, `ProfileLayer`, `ResolvedProfile`, `LAYER_KINDS`, `ProvenanceStep`.
  - `packages/schema/src/matrix.ts`: the `Matrix` schema.
  - `packages/schema/src/common.ts`: ids and provenance labels.
  - `packages/schema/src/migrate.ts`: schema migrations.
  - `packages/schema/src/parts.ts`: part files and `REF_SECTIONS`.
  - Tests: `packages/profiles/test/{compose,matrix,provenance,runtime,repository}.test.ts`.
- **Data rules this model has to carry.** GPU parts are generated from the GPU dataset. Their provenance entries use the dataset labels `measured`, `public` and `inferred` with a confidence band (research/gpu-dataset/phase0-plan.md §3.1 and §3.3). A label never changes in place.

This ADR records what the code does today. Where the code departs from plans/03 or fills a gap in it, the difference is marked **(deviation)** or **(gap filled)**.

## Decision

### 1. Files and repository layout
- `profiles/parts/<kind>/<id>.json` holds core parts: `browser`, `os`, `cpu`, `gpu`, `display`, `fonts`, `theme` and `network`. `profiles/parts/devices/<kind>/<id>.json` holds device parts: `camera`, `mic`, `speaker`, `gamepad`, `usb`, `hid`, `bluetooth` and `xr`. Profiles live at `profiles/composed/**/<id>.json`, and the file name is the id. Matrices live at `profiles/matrices/<name>.json`; `*.pruned.json` files are skipped (`repository.ts` header).
- A part is `{ kind, id, version, data, provenance?, meta? }`. `version` is an integer ≥ 1 that increments on every content change. A GPU part must have at least one provenance entry, and every entry carries a dataset label (`parts.ts`).
- A profile file is a **layer** with the file-only keys `$schema`, `id`, `extends` (an id or a non-empty array of ids), `schemaVersion` and `provenance`. In a layer every key is optional, `null` is allowed and merge directives are allowed (`layer.ts`, `profile.ts`). Ids match `[a-z0-9-]{3,120}`.
- Every object schema is strict, so an unknown key is a schema error (`EB_PROFILE_INVALID`, reason `SCHEMA`). This applies to profile files, matrix axis values, `launch()` overrides and runtime updates alike, because all of them are validated as `ProfileLayer`.

### 2. Resolution order
`resolveProfile()` runs these steps (`resolve.ts`):

1. **Load** the profile by id, or parse an inline object. An older `schemaVersion` is migrated on load. A newer one is rejected with reason `SCHEMA_VERSION`. The current version is 1 and the migration table is empty (`migrate.ts`).
2. **Linearise `extends`.** The walk is depth-first and visits parents left to right. The result is post-order: ancestors furthest first, then the profile itself.
   - An ancestor reached twice is placed once, at its first position.
   - A cycle throws `PROFILE_CYCLE` with the cycle path.
   - A parent at depth 9 or deeper throws `EXTENDS_DEPTH`, so at most 8 ancestor levels are allowed (`MAX_EXTENDS_DEPTH = 8`). **(gap filled:** plans/03 states the limit but not how depth is counted or which error it raises.)
   - A missing parent throws `PROFILE_NOT_FOUND` and names the child.
3. **Resolve refs.** The sections with a `ref` are `browser`, `os`, `cpu`, `gpu`, `display`, `fonts`, `theme` and `network`.
   - Each section uses the `ref` named by the **highest** layer that names one.
   - A `null` section, `"ref": null`, or a `$replace` object without a `ref` drops the part.
   - The part's `data` becomes the **lowest** layer of that section, below every `extends` ancestor.
   - A ref whose part kind differs from the section throws `REF_KIND`, and a missing part throws `PART_NOT_FOUND`.
   - **(deviation)** In plans/03 step 3, every layer's `{ ref, ...fields }` is expanded into part data plus fields before the layers merge, so data from a lower layer's part could survive under a higher layer's part. In the code, changing a ref swaps the part wholesale: only the winning part's data is used.
4. **Merge layers**, lowest precedence first: `part` < `extends` (furthest ancestor first) < `profile` < `matrix` < `override` (`launch()` overrides) < `runtime` (`session.update()`). `LAYER_KINDS` also names `default` and `derived` for provenance. **(gap filled:** plans/03 lists no `runtime` layer.)
5. **Defaults and derived values** (`defaults.ts`). Both fill only keys that are still absent after the merge.
   - Constant defaults are applied first. Defaults never create the `gpu`, `display` or `fonts` section; they only fill keys inside one that already exists (`ifSection`). Other sections, `memory` included, are created by their defaults.
   - Derived values follow, in a fixed order:
     - `browser.channel` from `browser.version`;
     - `browser.settings.languages`, `spellcheckLanguages` and `input.keyboardLayout` from `locale`;
     - `os.arch` from `cpu.arch`;
     - `cpu.hardwareConcurrency` from `cpu.threads`, then `cpu.enforceCores`;
     - `display.orientation`, `performance.refreshRate` and `theme.contrastTheme`.
   - **(deviation)** These are not derived here: `browser.userAgent`, `display.viewport` and `gpu.backend`. Version-alias resolution, zoom snapping and the version-dependent `deviceMemory` sets (research/decisions.md D-009) are not normalised here either. plans/03 steps 5 and 6 place all of them in the resolver; the code leaves them to the packages that own the data.
6. **Device refs given as plain strings** (`gpu.secondary`, `devices.cameras`, `microphones`, `speakers`, `gamepads`, `bluetooth`, `xr`) must name existing parts. They are recorded in `parts` but not merged. **(gap filled.)**
7. **Validate.** The merged value is checked against `ResolvedProfileValue`. The rules engine then runs through the `check` hook. By default that is `@devicelab/rules` through `createRuleCheck()` (`defaultRuleCheck`); a caller may pass its own check, or `false` to skip rules. Error findings throw `EB_RULE_VIOLATION` unless `throwOnRuleErrors` is false; matrices set it to false and prune instead.
8. **Freeze.** The `ResolvedProfile` is deep-frozen. It holds `value`, the sparse `provenance` map, `sources`, `parts` (ref, kind, id, `version`, `usedAt`) and the ordered `layers`.

### 3. Merge semantics (`merge.ts`)

| Value in the higher layer | Result |
|---|---|
| Object over object | Deep merge, key by key |
| Object over a scalar or an array | Replaces it (provenance op `replace`) |
| `{ "$replace": true, ... }` | Replaces the lower object wholesale with the remaining keys. `$replace` must be exactly `true`. It is not accepted in record-typed maps (for example `gpu.webgl2`, keyed by backend) or at the top level of a layer |
| Array | Replaces the lower array |
| `{ "$append": [...] }` | Appends to the lower array, or creates the array when there is none |
| `{ "$remove": [...] }` | Removes the items that are deep-equal to any listed item. With no lower array the result is `[]` |
| Scalar | Higher layer wins |
| `null` | Deletes the key (op `delete`), so a constant or derived default can fill it in step 5 |

- `$append` and `$remove` must be the only key of their object. Over a non-array they throw `DIRECTIVE`. A directive key anywhere else also throws `DIRECTIVE`.
- Array items are never partial: an array is replaced or edited as a whole, and its items keep the resolved schema (`layer.ts`).

### 4. Provenance (`merge.ts`, `provenance.ts`)
- **Storage.** Provenance is sparse: a chain of steps is recorded only at the paths a layer writes, such as leaves, replaced objects and part mount points. A step is `{ layer, source, path, op, from? }`, with `op` one of `set`, `replace`, `append`, `remove`, `delete`, `default` or `derive`. A path without an entry inherits its nearest ancestor's chain, with each step's path extended.
- **Overriding.** When a layer overrides a value, its step goes to the front of the existing chain, so history stays visible. History is kept only if the path held a value, or a recorded deletion, before. Entries below a rewritten path are dropped. Everything inside a `$replace` is attributed to the replace step.
- **Derived values.** The chain of a derived value continues with the chain of its first input.
- **Lookup.** `provenanceAt()` joins each step with the source's own provenance map at the nearest ancestor path: a part's `provenance` keyed `data.*`, or a profile's `provenance` keyed by dotted profile paths. A GPU value therefore shows its dataset label, confidence and inference rule. `formatChain()` renders the chain as `profile x <- part gpu/y v1 (data.webgl2.d3d11, measured 0.9)`.
- **(deviation)** Steps name files but not line numbers. The plans/03 example `profile win11-edge-…:line 12` is not produced.

### 5. Matrices (`matrix.ts`, `schema/src/matrix.ts`)
- A matrix is `{ matrix, base, axes, include?, exclude?, idTemplate, sample? }`.
  - Axes are dotted profile paths. An axis may not target a file-only key, and axis values are validated as a layer.
  - Each combination becomes a `matrix` layer above the base profile's whole `extends` chain. `launch()` overrides sit above it.
- **Expansion order:**
  1. the cartesian product, in axis declaration order;
  2. remove every combination that deep-equals all keys of any `exclude` entry (an empty entry is a schema error);
  3. optional pairwise sampling;
  4. append `include` entries that are not already present.
  - **(gap filled)** `include` entries are not subject to `exclude` or sampling, and they may leave axes out.
- **Pairwise sampling.** The algorithm is greedy and deterministic for a seed (`mulberry32`). It covers every pair of axis values that occurs in the product after exclusion.
- **Id templates.**
  - Placeholders are `{path}`, `{path|basename}` and `{path|lower}`. A placeholder takes the combination's value, else the resolved profile's value at that path, else `none`. A non-scalar value or an unknown filter throws.
  - The rendered id is lower-cased, every run of characters outside `[a-z0-9-]` becomes `-`, and the result must be a valid id.
  - Two combinations that render the same id throw `EB_PROFILE_INVALID` (reason `MATRIX`). **(gap filled.)**
- **Pruning.** A combination with rule `error` findings is dropped and returned in `pruned` with its findings. `prunedReport()` gives the content of `matrices/<name>.pruned.json`. Resolution errors, such as a missing part or an invalid axis value, are authoring mistakes and throw.

### 6. Runtime overrides (`runtime.ts`)
- `applyRuntimeUpdate()` recomposes the profile with the patch as a new `runtime` layer (`runtime:<n>`) and returns the changed leaf fields.
- A patch may write only under the fields in the plans/03 §3 runtime table (`RUNTIME_FIELDS`). Any other path throws `RUNTIME_FIELD`.
- Rule errors always throw for runtime updates.

## Alternatives considered
- **Expand refs per layer, as plans/03 step 3 is written.** Data of a lower layer's part would leak under a higher layer's part when the ref changes, and the provenance would mix two parts in one section. Rejected in code in favour of whole-part swap; needs owner confirmation (open question 2).
- **C3 linearisation for multiple `extends`** (Python's MRO). It guarantees that a parent always comes before its own ancestors' siblings. The simple post-order walk was chosen for predictability. It has one surprising case, listed under Consequences.
- **Line-number provenance.** This needs a position-preserving JSON parser on every load. It was left out for load speed (plans/03 §7 "Performance"), and file plus path is recorded instead.
- **Resolver-side derivation of `userAgent` and `viewport`.** This would make `@devicelab/profiles` depend on browser data (UA reduction rules, window-chrome sizes). The packages that own that data derive them instead.

## Consequences
- **Multiple `extends`.** A later parent's ancestors can override an earlier parent. With `extends: ["a", "b"]` where `b` extends `c`, the order is `a, c, b, self`, so `c` wins over `a`. Authors should keep multi-parent profiles to disjoint sections.
- **Swapping a part.** Changing `gpu.ref` in a variant drops every value of the old part, including keys the new part does not have. Values a profile sets explicitly still apply over the new part.
- **Report.** Every resolved value has a provenance chain that reaches the dataset label of a GPU value. The applied report can therefore carry the value's basis (`measured`, `public`, `inferred`), as ADR 10 proposes.
- **What resolution does not finish.** A resolved profile is not yet a launchable one. `userAgent`, `viewport`, `gpu.backend`, version aliases (`stable`, `stable-1`), zoom snapping and `deviceMemory` sets are still unresolved, and each engine or `@devicelab/rules` must complete them. The `browser.channel` derivation maps `stable-1` to `stable` only.
- **Matrix ids.** Templates must name every axis that varies. Otherwise expansion fails on a duplicate id; there is no silent overwrite.
- **Runtime changes.** Runtime updates cannot change hardware identity. That keeps the GPU, CPU and display parts fixed for a session's lifetime.

## Open questions
1. **Multi-parent `extends` order.** Keep the post-order walk, switch to C3, or allow only a single parent plus parts? The case above is untested and undocumented outside this ADR.
2. **Whole-part swap on a ref change.** Confirm it is the intended semantics, and update plans/03 §3 step 3 and the worked example to match.
3. **Depth limit counting.** 8 ancestor levels below the root. Confirm, or count the root as level 1.
4. **Line numbers in provenance.** Required for `devicelab part show` and for the report, or is file plus path enough?
5. **Where steps 5 and 6 finish.** Which package owns `browser.userAgent`, `display.viewport`, `gpu.backend` defaults, alias resolution and zoom snapping? Should `@devicelab/profiles` expose a second, engine-aware "finalise" pass so that the frozen profile is complete?
6. **`include` and `exclude`.** Should `include` entries be checked against `exclude`, and should sampled matrices always keep the `include` entries? Both are true today.
7. **`$remove` on object arrays.** Deep equality requires listing whole items. Is a keyed removal (`{ "$remove": [{ "id": "x" }] }` matching by key) needed for device lists?
8. **Writing `*.pruned.json`.** `prunedReport()` builds the content, but no CLI writes the file yet. Decide the owner of `devicelab profile matrix`.
