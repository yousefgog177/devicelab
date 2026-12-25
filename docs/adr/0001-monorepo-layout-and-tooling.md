# ADR 0001: Monorepo layout and tooling

- Status: accepted (2026-12-25), licence pending
- Context: plans/02-architecture.md "Tech stack" and "Folder tree".

## Decision
- pnpm workspaces (`packages/*`), pinned through `packageManager` (pnpm 12.30.1), run through corepack (`corepack pnpm …`; `corepack enable` is optional and needs admin on Windows).
- Turborepo task graph: `build`, `typecheck`, `test`.
- TypeScript strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, ES2024 target, NodeNext modules, project references (`composite`).
- Vitest for unit and contract tests; Biome for lint and format; Zod 4 for the profile schema with JSON Schema export.
- Node.js 24 or newer.
- TypeScript is pinned to 5.9.x for now; TypeScript 7 (the native compiler, 7.1.2 on npm) is to be evaluated before adopting, despite the plan's "latest stable" policy.
- Rust crates (`crates/`) and native packages come later with the lite engine (plans/05); not part of this skeleton.

## Licence
Undecided (MIT or Apache-2.0), by owner decision on 2026-12-25 to choose at the end. Until then every package is `"private": true`, `"license": "UNLICENSED"`, and nothing is published.

## Consequences
- Packages are created only when work on them starts. The first ones: `@devicelab/schema`, `@devicelab/profiles`, `@devicelab/rules`, `@devicelab/graphics`, `@devicelab/full`.
- Research tooling stays in `tools/collectors/` (plain ESM JavaScript, its own `package.json`), outside the workspace.
