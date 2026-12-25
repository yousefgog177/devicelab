# CI coverage

The workflow is `.github/workflows/ci.yml`. It runs on every push and pull request, on `ubuntu-latest` and `windows-latest` with Node 24.

**What CI covers:** `pnpm install --frozen-lockfile` (pnpm pinned through corepack and `packageManager`), `pnpm turbo run build test typecheck` across `packages/*`, `pnpm exec biome check .`, and the GPU dataset schema checks (`node tools/collectors/gpu-dataset/validate.mjs`) after `npm ci --ignore-scripts` in `tools/collectors`. The pnpm store, the npm cache for the collectors and `.turbo/cache` are cached between runs.

**What CI does not cover:** browser-based captures (the GPU dataset pilot captures and harvest runs) and the devicelab Chromium build. Both need a GPU host or a large build machine, so they run on self-hosted hardware. CI only checks the captures and records already committed under `research/`. The other collector validators, the dependency-cruiser rules, Rust/C++ components and the Node LTS matrix from plans/02-architecture.md are not wired up yet.
