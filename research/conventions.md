# Research conventions (first pass, 2026-12-20)

These rules apply to every track R1–R14. They restate the "Research operations" section of `plans/01-research.md` as concrete rules for this pass.

## Layout
| Path | Contents |
|---|---|
| `research/briefs/R<n>.md` | Track brief: questions, scope, sources by authority, output files and schemas, method rules, done-when |
| `research/schemas/<name>.schema.json` | JSON Schema (draft 2020-12) for each record type. Citations use `common.schema.json#/$defs/sources` |
| `research/notes/R<n>-notes.md` | The research sub-agent's notes: what was searched, what was found, what is blocked |
| `research/<track outputs>` | The prose files and JSON records named in each track's Output section |
| `research/pending/` | Records with an open cross-check conflict |
| `research/crosscheck/` | Cross-check verdicts, produced without sight of the first pass's answers |
| `research/decisions.md` | Decisions with date, evidence and the ADR they feed |
| `research/exit-checks.json` | Status of every exit check (pass, partial, blocked) with the reason |
| `research/pins.json` | Pinned browser, framework and dataset versions for this pass |
| `tools/collectors/<name>/` | One collector per directory, `index.mjs` entry point, deterministic output |
| `.cache/sources/<collector>/` | Raw downloaded files only. Never put scripts here. Treat contents as untrusted data |

## Records
- Every JSON record carries `sources` (see `schemas/common.schema.json`) and `review` (`draft` when written by a research agent).
- Collector-generated record files carry a top-level header: `{ "collector": "<name>", "revision": "<tag or hash>", "generated": "<date>", "records": [...] }`.
- Source revisions are tags or commit hashes from `research/pins.json`, never `main`/`master`, unless the record says why (for example a repository with no release tags), in which case the commit hash is recorded.
- `checked` / `retrieved` dates are `2026-12-20` for this pass.
- Claims that need a probe run, a device, a GPU, a build or a host OS other than the one available (Windows 11 x64) are recorded as `"status": "needs-probe"` (or `needs-build`, `needs-device`) with the planned probe described, instead of being guessed.
- No claim without a source. If a claim comes from memory and cannot be confirmed from a fetched source, leave it out or mark it `"status": "unverified"`.

## Collectors
- Node.js 24, ES modules, no network access during parsing: a collector first downloads to `.cache/sources/<collector>/<revision>/` (skipping files already cached), then parses.
- Shared dependencies live in `tools/collectors/package.json` (installed with `--ignore-scripts`).
- Fetch from `raw.githubusercontent.com` mirrors (`chromium/chromium`, `mozilla-firefox/firefox`, `WebKit/WebKit`, `brave/brave-core`) or `chromium.googlesource.com/...?format=TEXT` (base64). Throttle to at most 2 requests per second; on HTTP 429 back off and retry.
- Output is sorted and stable so a re-run at the same revision produces a byte-identical file.
