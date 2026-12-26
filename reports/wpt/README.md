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
| not run in lite | 2 |
| not run in full | 0 |
| compared (ran in both) | 470 |
| compared subtest rows | 18000 |
| agreement | 94.7% (17038 of 18000) |
| lite-only pass / full-only pass / other | 98 / 864 / 0 |
| files agreeing on every subtest | 369 of 470 |
| mean per-file agreement | 85.3% |
| harness status agreement (per file) | 96.6% |
| lite pass rate (all its subtests) | 93.5% (16810 of 17983) |
| full pass rate (all its subtests) | 97.7% (17577 of 17993) |
| lite pass rate (compared rows) | 93.4% |
| full pass rate (compared rows) | 97.6% |

## Per directory

| directory | rows | agree | agreement | lite pass | full pass | lite-only pass | full-only pass |
| --- | --- | --- | --- | --- | --- | --- | --- |
| dom | 2127 | 1438 | 67.6% | 1411 | 2092 | 4 | 685 |
| dom/nodes | 15368 | 15166 | 98.7% | 14978 | 15010 | 85 | 117 |
| webidl | 192 | 168 | 87.5% | 168 | 192 | 0 | 24 |
| webidl/ecmascript-binding | 313 | 266 | 85.0% | 253 | 282 | 9 | 38 |

## Largest disagreement causes

Grouped by the failing engine’s status and first message line (numbers and quoted strings folded). Every row is in `disagreements.json`.

| fails in | cause | rows | files | example |
| --- | --- | --- | --- | --- |
| lite | FAIL: assert_throws_js: Called with N arguments function "function() { | 278 | 2 | /dom/idlharness.window.html?exclude=Node \| Event interface: calling initEvent(DOMString, optional boolean, optional boolean) on document.createEvent("Event") with too few arguments must throw TypeError |
| lite | FAIL: assert_throws_js: calling operation with this = null didn't throw TypeError function "function() { | 174 | 2 | /dom/idlharness.window.html?exclude=Node \| Event interface: operation composedPath() |
| lite | FAIL: assert_throws_js: calling getter on wrong object type must throw TypeError function "…" threw object "…" ("…") expected instance of function "function TypeError | 106 | 3 | /dom/idlharness.window.html?exclude=Node \| Event interface: attribute srcElement |
| full | FAIL: Failed to execute '…' on '…': The target provided ('…') is not a valid name. | 20 | 2 | /dom/nodes/Document-createProcessingInstruction-xhtml.xhtml \| Should get a ProcessingInstruction for target "A‿" and data "x". |
| lite | FAIL: assert_inherits: property "…" not found in prototype chain | 19 | 1 | /dom/idlharness.window.html?exclude=Node \| Document interface: new Document() must inherit property "fullscreenEnabled" with the proper type |
| lite | FAIL: assert_equals: prototype of self's property "…" is not Function.prototype expected function "…" but got function "…" | 17 | 2 | /dom/idlharness.window.html?exclude=Node \| Event interface: existence and properties of interface object |
| lite | MISSING: (no message) | 17 | 3 | /dom/idlharness.window.html?exclude=Node \| Event must be primary interface of document.createEvent("Event") |
| lite | FAIL: assert_true: The prototype object must have a property "…" expected true got false | 15 | 1 | /dom/idlharness.window.html?exclude=Node \| Document interface: attribute fullscreenEnabled |
| lite | FAIL: assert_own_property: self does not have own property "…" expected property "…" missing | 12 | 1 | /dom/idlharness.window.html?exclude=Node \| NodeRange interface: existence and properties of interface object |
| lite | TIMEOUT: Test timed out | 11 | 11 | /dom/nodes/moveBefore/continue-css-animation-left.html \| Node.moveBefore should preserve CSS animation state (left) |
| lite | FAIL: promise_test: Unhandled rejection with value: object "…" | 10 | 9 | /dom/nodes/moveBefore/moveBefore-image-map.html \| An image stops using a map that is moved into a shadow root |
| lite | FAIL: assert_throws_js: interface object didn't throw TypeError when called as a constructor function "function() { | 9 | 2 | /dom/idlharness.window.html?exclude=Node \| AbortSignal interface: existence and properties of interface object |
| lite | FAIL: assert_array_equals: lengths differ, expected array ["…", "…"] length N, got ["…"] length N | 8 | 2 | /dom/nodes/MutationObserver-transient-registered-observers.window.html \| Mutations in a removed subtree are observed until mutation observers are notified |
| lite | FAIL: assert_equals: the img is associated with the form by the parser expected (object) Element node <img id="…" name="…"></img> but got (undefined) undefined | 8 | 1 | /dom/nodes/moveBefore/form-owner-after-move.html \| Moving a table containing both a parser-associated img and its form keeps the association |
| lite | FAIL: assert_equals: the input is associated with the form by the parser expected Element node <form id="…"></form> but got null | 8 | 1 | /dom/nodes/moveBefore/form-owner-after-move.html \| Moving a table containing both a parser-associated input and its form keeps the association |

## Not run, and why

Features found missing in lite: `window-open`, `worker`. Tests that need one are "not run" in lite (not failures) and are left out of the agreement.

| engine | reason | tests |
| --- | --- | --- |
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
