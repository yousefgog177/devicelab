# Releases

> Nothing is published. Every package is `"private": true`, and no version has been tagged. This page describes how a release is prepared and checked. The last step, publishing to npm, is not wired up: it needs an owner decision (below).

The target process is in [plans/09](../plans/09-developer-experience-and-release.md#release-engineering): changesets, a "version packages" pull request, a protected release workflow with an 8-target native build, signing, SBOMs, provenance and npm trusted publishing. What exists today is the part that needs no new dependencies and publishes nothing:

| Piece | File | Root script |
|---|---|---|
| Version bump | [`tools/release/version.mjs`](../tools/release/version.mjs) | `pnpm release:version` |
| Changelog | [`tools/release/changelog.mjs`](../tools/release/changelog.mjs) writes [`CHANGELOG.md`](../CHANGELOG.md) | `pnpm release:changelog` |
| Release check | [`tools/release/check.mjs`](../tools/release/check.mjs) | `pnpm release:check` |
| Workflow | [`.github/workflows/release.yml`](../.github/workflows/release.yml) | runs on a manual dispatch or a `v*` tag |

## Versioning rules

- **Code packages move in lockstep.** Every workspace package except the two data packages has the same semver version, and every code release bumps all of them. plans/09 asks that `devicelab` "pins a tested set of `@devicelab/*` versions, so users install one version number": internal dependencies are `workspace:*`, which `pnpm pack` and `pnpm publish` replace with the exact version of the dependency, so a lockstep release gives `devicelab@0.4.0` exact pins on `@devicelab/*@0.4.0`. The script refuses to bump when the code packages are not in lockstep or an internal range is anything other than `workspace:*` (`workspace:^` would publish a range, not a pin).
- **Data packages carry date versions.** `@devicelab/profiles` and `@devicelab/surface` are "versioned by date and released on their own schedule, so data updates don't force code releases" (plans/09). plans/09 writes the date as `2027.03.02`; npm does not accept leading zeros, so `package.json` holds `2027.3.2`, the same date. The changelog shows the padded form. One data release per date; a second one the same day is refused. Before their first data release they stay at the `0.0.0` placeholder.
- **What a change bumps.** The bump is named by the kind of change, and the meaning depends on whether 1.0 has shipped:

  | Change | Before 1.0 (0.x) | From 1.0 |
  |---|---|---|
  | `breaking` (removes or changes a public API, a CLI flag, a schema field, an error code) | minor | major |
  | `feature` (new API, command, option, profile field) | minor | minor |
  | `fix` (bug fix, documentation, internal change) | patch | patch |

  `patch`, `minor` and `major` can be named directly, and an explicit `X.Y.Z` is accepted when it is newer. Before 1.0 a `major` bump is refused: the public API is not stable yet (plans/09: "stable APIs follow semver"), breaking changes bump the minor, and `1.0.0` is a decision passed explicitly, not a bump. After 1.0, plans/09's deprecation rule applies: an API warns for at least two minor releases and 12 weeks before it is removed in a major release.
- **Cadence.** The scheduled code release every 4 weeks, aligned with Chromium's release cycle, is a minor release. Patch releases ship in between as needed. Data releases follow browser stable releases (plans/09: within 72 hours).
- **Tags.** `v<version>` for a code release (`v0.1.0`), `data-<YYYY.M.D>` for a data release (`data-2027.3.2`). The release workflow runs on `v*` tags.
- **Unchanged by a bump.** Only the `"version"` field of each `package.json` changes; the rest of the file stays byte-for-byte the same, including `"private": true` and the `workspace:*` ranges.
- **Not used yet: changesets.** plans/09 has every pull request carry a changeset. That needs the changesets dependency; until it is added, the person cutting the release picks the change kind from the "Unreleased" section of the changelog.

```sh
pnpm release:version --show                        # current versions and invariant check
pnpm release:version feature --dry-run             # code release: prints every package.json it would change
pnpm release:version fix                           # writes the new version into every code package
pnpm release:version data --date 2027-03-02 --dry-run
```

## Changelog

`CHANGELOG.md` is generated from the git history; regenerate it rather than editing it (`pnpm release:changelog`, or `--stdout` to preview).

- One section per release tag, newest first, titled with the version (`## 0.1.0 (2027-01-20)`) or, for a data release, `## Data 2027.03.02 (…)`. A commit belongs to the oldest release tag that contains it. Commits after the last tag form `## Unreleased`.
- Commit subjects in this repository are plain sentences, not conventional-commit prefixes, so entries are grouped by area from the files each commit touches: a workspace package by its package name (`devicelab` first, then `@devicelab/*` by name), then profile data, research data, reports, documentation, plans, tools, CI and the rest of the repository. A commit appears once, under the area it touches most (packages before the other areas), and lists the other areas it touches.
- Each entry is the commit subject, a link to the commit and its date. Commit bodies and trailers are not copied.
- Before tagging, `pnpm release:changelog --release <version>` turns the unreleased commits into the section for `<version>` dated today, so the release commit carries its own entry. Once the tag exists, later regenerations build the section from the tag, which then also lists the release commit itself.

## Release check

`pnpm release:check` runs every gate and prints PASS, FAIL or SKIP with the reason for each; it exits 1 when any gate fails. It never bumps, commits, tags or publishes.

| Gate | What it checks |
|---|---|
| `working-tree` | `git status` shows no uncommitted or untracked files |
| `versions` | code packages in lockstep with a semver version; data packages on a date version or `0.0.0`; every internal dependency `workspace:*`; every package `"private": true` |
| `tag` | the tag being released (`--tag`, or the pushed tag in the workflow) matches the package versions; skipped without a tag |
| `changelog` | `CHANGELOG.md` has a section for the version (the code version, or `Data <date>` for a data tag). `0.0.0` fails: it is the never-released placeholder |
| `package-metadata` | no `UNLICENSED` and no missing `license` in any `package.json`; a package that is not private has a README and a LICENSE (its own, or the root LICENSE that `pnpm pack` adds) |
| `machine-paths` | no text file that git tracks or would add (untracked, not ignored) contains a Windows, Git Bash, macOS or Linux user-profile path for a real user, or this machine's host or user name from the environment. Placeholder users in tests (`someone`, `alice`, `example-user`, `<name>` and the like) are allowed; names shorter than 5 characters are not searched on their own |
| `build-test-typecheck` | `pnpm turbo run build test typecheck` |
| `biome` | `pnpm exec biome check .` |
| `pack-check` | `pnpm run pack:check` (needs the build) |
| `docs-cli` | `node tools/docs/cli-reference.mjs --check` (needs the build) |
| `docs-errors` | `node tools/docs/error-reference.mjs --check` (needs the build) |
| `gpu-dataset` | `node tools/collectors/gpu-dataset/validate.mjs` (needs `npm ci --ignore-scripts` in `tools/collectors`) |

Options: `--list`, `--only a,b`, `--skip a,b`, `--tag <tag>`, `--verbose` (full command output instead of the tail of a failing command).

**Current state (2026-12-26).** On the working tree of that day the build, tests, typecheck, Biome, `pack:check`, both docs checks, the GPU dataset validation, `versions` and `package-metadata` pass. Three gates fail, as expected before a first release:

- `changelog`: the code packages are still at `0.0.0`.
- `machine-paths`: a local checkout path is committed in the accessibility probe captures under `research/accessibility/probes/dev-win11-local/`, in `research/notes/R3-probes/dev-host-edge159-angle-backends.json`, in `research/gpu-dataset/chromium-patches/README.md`, and as hard-coded paths in `tools/collectors/timing-records/index.mjs` (which therefore only runs on the machine that wrote it). These need to be rewritten as relative paths or placeholders before a release.
- `working-tree`: whenever there is work in progress.

## Cutting a release

1. Start from a clean `main` that passes CI.
2. Read `## Unreleased` in a fresh `pnpm release:changelog --stdout` and pick the change kind (`breaking`, `feature` or `fix`; `feature` for the scheduled 4-weekly release).
3. `pnpm release:version <kind> --dry-run`, then without `--dry-run`. For a data release: `pnpm release:version data`.
4. `pnpm release:changelog --release <new version>`.
5. Review the diff, commit it (`Release v<version>`), and run `pnpm release:check --tag v<version>` (or `data-<date>`). Every gate must pass.
6. Tag the commit (`git tag v<version>`) and push the tag. The release workflow runs the check again and builds the tarballs. Tagging and pushing are done by a maintainer; no tool here does it.

## Release workflow

[`.github/workflows/release.yml`](../.github/workflows/release.yml) runs on a manual dispatch (with an optional tag to check) or on a pushed `v*` tag, on `ubuntu-latest` with Node 24. It checks out the full history, installs the workspace and the collector dependencies, makes sure OpenSSL 3.4 or newer is available for the netlab tests (as in CI), runs `pnpm release:check`, builds, packs every package with `pnpm -r pack`, and uploads the tarballs as a workflow artifact for 14 days. Then it stops.

The publish step is left commented out at the end of the file. Publishing needs:

- **an owner decision to make the packages public**: remove `"private": true` (npm refuses to publish a private package), after which the `package-metadata` gate requires a README and a LICENSE for each;
- **npm credentials from the owner**: an npm token as a repository secret, or, as plans/09 asks, npm trusted publishing over GitHub Actions OIDC (`id-token: write`, packages registered on npmjs.com), with provenance;
- the rest of plans/09's release security before the first publish: third-party actions pinned by commit SHA, a protected release environment with two maintainer approvals, signed binaries and archives, and SBOMs.
