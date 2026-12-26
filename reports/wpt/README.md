# web-platform-tests: lite mode against full mode

Generated 2026-12-26 by `devicelab report wpt` (packages/wpt). The first WPT runner of PLAN.md M3 ("spec test runners in both engines"), on a small subset: a step towards the plans/05 L1 acceptance number (WPT `dom/`, `html/syntax/`, `webidl/`, idlharness agreement ≥ 95%) and ADR 6 bar condition 2 (≥ 99%). It is not that measurement yet: see "Not measured".

## Source

- WPT: https://github.com/web-platform-tests/wpt at `c154e12b61df783fb65da501f1b414c4a35db3bb` (the `epochs/weekly` commit research/prior-art.md pins).
- Checkout: blobless, shallow, sparse; only `common/`, `dom/nodes/`, `interfaces/`, `resources/`, `webidl/` (and the root files git's cone mode adds), under `.cache/sources/wpt/`. No WPT file is in this repository.
- Tests run: `dom/`, `webidl/`.
- Profile: `example-win11-edge-rtx5070ti-1440p` in both engines.
- Lite: lite L1 (jsdom 31.3.0, node v24.16.0) presenting edge 159.0.4402.72. Full: edge (Edg/159.0.4402.78) presenting edge 159.0.4402.72.

## Summary

| measure | value |
| --- | --- |
| test files discovered | 512 |
| skipped by the runner (both engines) | 40 |
| not run in lite | 5 |
| not run in full | 0 |
| compared (ran in both) | 467 |
| compared subtest rows | 15855 |
| agreement | 85.7% (13594 of 15855) |
| lite-only pass / full-only pass / other | 81 / 2180 / 0 |
| files agreeing on every subtest | 343 of 467 |
| mean per-file agreement | 78.2% |
| harness status agreement (per file) | 96.4% |
| lite pass rate (all its subtests) | 84.3% (13363 of 15851) |
| full pass rate (all its subtests) | 97.7% (17577 of 17993) |
| lite pass rate (compared rows) | 84.3% |
| full pass rate (compared rows) | 97.5% |

## Per directory

| directory | rows | agree | agreement | lite pass | full pass | lite-only pass | full-only pass |
| --- | --- | --- | --- | --- | --- | --- | --- |
| dom | 141 | 137 | 97.2% | 141 | 137 | 4 | 0 |
| dom/nodes | 15368 | 13176 | 85.7% | 12954 | 15010 | 68 | 2124 |
| webidl | 33 | 15 | 45.5% | 15 | 33 | 0 | 18 |
| webidl/ecmascript-binding | 313 | 266 | 85.0% | 253 | 282 | 9 | 38 |

## Largest disagreement causes

Grouped by the failing engine’s status and first message line (numbers and quoted strings folded). Every row is in `disagreements.json`.

| fails in | cause | rows | files | example |
| --- | --- | --- | --- | --- |
| lite | FAIL: assert_equals: expected N but got N | 1250 | 6 | /dom/nodes/Node-compareDocumentPosition.html \| paras[0].compareDocumentPosition(foreignPara1) |
| lite | FAIL: pi.hasAttributes is not a function | 215 | 2 | /dom/nodes/processing-instruction-attributes.html \| Processing instruction attribute parsing rejects unquoted attributes from html-dom |
| lite | FAIL: pi.setAttribute is not a function | 181 | 3 | /dom/nodes/processing-instruction-attributes.html \| Valid attribute value: "" (source: html-dom) |
| lite | FAIL: assert_throws_dom: function "() => { | 97 | 3 | /dom/nodes/processing-instruction-attributes.html \| Invalid attribute name: "" (source: html-dom) |
| lite | FAIL: pi.getAttributeNames is not a function | 66 | 1 | /dom/nodes/processing-instruction-attributes-clone-and-range.html \| cloneNode() preserves processing instruction attributes (source: html-dom) |
| lite | FAIL: assert_equals: data is preserved verbatim expected "…" but got "…" | 64 | 1 | /dom/nodes/processing-instruction-attributes.html \| Malformed pseudo-attributes "name=\"p\" name=\"q\"" yield no attributes (source: html-parser) |
| lite | FAIL: promise_test: Unhandled rejection with value: object "…" | 35 | 18 | /dom/nodes/moveBefore/custom-element-move-reactions.html \| the disconnected/connected callbacks should be called when no other callback is defined |
| full | FAIL: Failed to execute '…' on '…': The target provided ('…') is not a valid name. | 20 | 2 | /dom/nodes/Document-createProcessingInstruction-xhtml.xhtml \| Should get a ProcessingInstruction for target "A‿" and data "x". |
| full | FAIL: assert_equals: expected "…" but got "…" | 17 | 6 | /dom/nodes/processing-instruction-attributes-clone-and-range.html \| cloneNode() does not normalize whitespace in data (source: html-parser) |
| lite | FAIL: get(...).moveBefore is not a function | 11 | 2 | /dom/nodes/moveBefore/moveBefore-child-list-selector-invalidation.html \| :has(> .marked) on the old and new parents |
| lite | TIMEOUT: Test timed out | 10 | 10 | /dom/nodes/moveBefore/continue-css-animation-left.html \| Node.moveBefore should preserve CSS animation state (left) |
| lite | FAIL: assert_equals: expected (string) "…" but got (undefined) undefined | 9 | 1 | /dom/nodes/processing-instruction-attributes-clone-and-range.html \| cloneNode() preserves processing instruction attributes (source: html-parser) |
| lite | FAIL: newParent.moveBefore is not a function | 9 | 4 | /dom/nodes/moveBefore/moveBefore-shadow-host-id-map.html \| moveBefore() of a shadow host leaves the id map of its shadow tree alone |
| lite | FAIL: assert_array_equals: lengths differ, expected array ["…", "…"] length N, got ["…"] length N | 8 | 2 | /dom/nodes/MutationObserver-transient-registered-observers.window.html \| Mutations in a removed subtree are observed until mutation observers are notified |
| lite | FAIL: assert_equals: the img is associated with the form by the parser expected (object) Element node <img id="…" name="…"></img> but got (undefined) undefined | 8 | 1 | /dom/nodes/moveBefore/form-owner-after-move.html \| Moving a table containing both a parser-associated img and its form keeps the association |

## Not run, and why

Features found missing in lite: `fetch`, `window-open`, `worker`. Tests that need one are "not run" in lite (not failures) and are left out of the agreement.

| engine | reason | tests |
| --- | --- | --- |
| lite | engine lacks fetch | 3 |
| lite | engine lacks window-open | 2 |

Skipped by the runner in both engines (the parts of wpt serve and wptrunner this runner does not have):

| reason | tests |
| --- | --- |
| dedicatedworker scope: this runner runs window tests only | 14 |
| needs testdriver.js automation (wptrunner executor) | 7 |
| needs HTTPS (wpt serve TLS hosts) | 3 |
| needs a wpt serve Python handler (../support/contenttype_setter.py, loaded by the test's script) | 3 |
| serviceworker scope: this runner runs window tests only | 3 |
| sharedworker scope: this runner runs window tests only | 3 |
| needs a wpt serve Python handler (encoding.py, loaded by the test's script) | 2 |
| crashtest: this runner runs testharness tests only | 1 |
| needs a wpt serve Python handler (/common/redirect.py, loaded by the test's script) | 1 |
| needs a wpt serve Python handler (/html/infrastructure/urls/terminology-0/resources/echo-referrer-text.py, loaded by the test's script) | 1 |
| needs wpt serve substitution (.sub.) | 1 |
| needs wpt serve substitution (/common/get-host-info.sub.js) | 1 |

## Not measured

- Tests are found without the WPT manifest (packages/wpt/src/discover.ts): testharness.js tests only; .any.js and .window.js tests in the window scope.
- The checkout is served by a static server on 127.0.0.1 (packages/wpt/src/server.ts) with no wpt serve features: no HTTPS, HTTP/2, WPT host names, .sub. substitution or Python handlers. Tests that need one are skipped in both engines.
- testharnessreport.js is replaced by devicelab’s, which stores every subtest result from the completion callback; testharness.js keeps its own 10 s / 60 s timeouts and the runner adds 5 s (EXTERNAL-TIMEOUT).
- A test that needs a feature an engine lacks (fetch, workers, iframes, window.open; found by a text scan of the test and its scripts) is "not run" in that engine, never a failure, and is left out of the agreement.
- Agreement (plans/08, ADR 6): over tests that ran in both engines, the share of subtests whose normalised status (pass, fail, precondition-failed) is the same. A subtest only one engine reported counts as MISSING (fail). A file with no subtests in either engine is one row from its harness status.
- One run per engine: no retries and no flake baseline yet (plans/08 asks for 2 retries and 10 full-mode runs per new test).
- The subset is small: `dom/` top-level files and `dom/nodes/`, and `webidl/`. `html/syntax/` and the rest of `dom/` are not checked out.
- Lite failures here are lite phase L1 (jsdom) behaviour; the report does not judge whether a full-mode result is right, only whether the engines agree.

## Files

- `wpt-report.json`: this summary, per-test outcomes per engine, the skipped and not-run lists.
- `disagreements.json`: every disagreeing row, with both engines’ statuses and messages (cut at 300 characters).

Regenerate (downloads nothing; needs the checkout under `.cache/sources/wpt/`, see packages/wpt/README.md):

```sh
pnpm turbo run build --filter=@devicelab/cli
node packages/cli/dist/bin.js report wpt --executable-path "<path to msedge.exe>"
```
