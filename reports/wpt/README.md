# web-platform-tests: lite mode against full mode

Generated 2026-12-26 by `devicelab report wpt` (packages/wpt). The first WPT runner of PLAN.md M3 ("spec test runners in both engines"), on a small subset: a step towards the plans/05 L1 acceptance number (WPT `dom/`, `html/syntax/`, `webidl/`, idlharness agreement ≥ 95%) and ADR 6 bar condition 2 (≥ 99%). It is not that measurement yet: see "Not measured".

## Source

- WPT: https://github.com/web-platform-tests/wpt at `c154e12b61df783fb65da501f1b414c4a35db3bb` (the `epochs/weekly` commit research/prior-art.md pins).
- Checkout: blobless, shallow, sparse; only `common/`, `dom/abort/`, `dom/collections/`, `dom/events/`, `dom/lists/`, `dom/nodes/`, `dom/ranges/`, `dom/traversal/`, `domparsing/`, `encoding/resources/`, `encoding/streams/`, `html/dom/`, `html/resources/`, `html/syntax/parsing/`, `html/syntax/parsing-html-fragments/`, `html/syntax/parsing-xml-fragments/`, `html/syntax/serializing-html-fragments/`, `html/syntax/serializing-xml-fragments/`, `interfaces/`, `resources/`, `webidl/` (and the root files git's cone mode adds), under `.cache/sources/wpt/`. No WPT file is in this repository.
- Tests run: `dom/`, `domparsing/`, `encoding/`, `html/dom/`, `html/syntax/`, `webidl/`; tests whose id contains `parsing/html5lib_`, `parsing/adoption-agency-remove-steps.html` are left out (the 173 html5lib tree-construction variants take about 35 s each in lite, which does not fit this run, and plans/05 measures the html5lib-tests suite on its own; adoption-agency-remove-steps.html never returns in lite (a synchronous loop in jsdom that no timeout can stop) and would end the run).
- Profile: `example-win11-edge-rtx5070ti-1440p` in both engines.
- Lite: lite L1 (jsdom 31.3.0, node v24.16.0) presenting edge 159.0.4402.72. Full: edge (Edg/159.0.4402.78) presenting edge 159.0.4402.72.

## Summary

| measure | value |
| --- | --- |
| test files discovered | 1436 |
| skipped by the runner (both engines) | 278 |
| not run in lite | 0 |
| not run in full | 0 |
| compared (ran in both) | 1158 |
| compared subtest rows | 149055 |
| agreement | 88.1% (131340 of 149055) |
| lite-only pass / full-only pass / other | 187 / 17528 / 0 |
| files agreeing on every subtest | 831 of 1158 |
| mean per-file agreement | 79.1% |
| harness status agreement (per file) | 96.1% |
| lite pass rate (all its subtests) | 87.4% (129408 of 148021) |
| full pass rate (all its subtests) | 98.5% (146749 of 149023) |
| lite pass rate (compared rows) | 86.8% |
| full pass rate (compared rows) | 98.5% |

## Per directory

| directory | rows | agree | agreement | lite pass | full pass | lite-only pass | full-only pass |
| --- | --- | --- | --- | --- | --- | --- | --- |
| dom | 2127 | 1438 | 67.6% | 1411 | 2092 | 4 | 685 |
| dom/abort | 37 | 37 | 100.0% | 37 | 37 | 0 | 0 |
| dom/collections | 60 | 59 | 98.3% | 60 | 59 | 1 | 0 |
| dom/events | 770 | 504 | 65.5% | 527 | 721 | 36 | 230 |
| dom/lists | 189 | 186 | 98.4% | 185 | 188 | 0 | 3 |
| dom/nodes | 15370 | 15170 | 98.7% | 14983 | 15011 | 86 | 114 |
| dom/ranges | 44692 | 44479 | 99.5% | 44477 | 44690 | 0 | 213 |
| dom/traversal | 1610 | 1604 | 99.6% | 1604 | 1610 | 0 | 6 |
| domparsing | 3408 | 599 | 17.6% | 475 | 3236 | 24 | 2785 |
| encoding | 11431 | 11400 | 99.7% | 11339 | 11366 | 2 | 29 |
| encoding/streams | 137 | 119 | 86.9% | 118 | 128 | 4 | 14 |
| html/dom | 65452 | 52109 | 79.6% | 50588 | 63893 | 19 | 13324 |
| html/syntax | 3267 | 3202 | 98.0% | 3183 | 3244 | 2 | 63 |
| webidl | 192 | 168 | 87.5% | 168 | 192 | 0 | 24 |
| webidl/ecmascript-binding | 313 | 266 | 85.0% | 253 | 282 | 9 | 38 |

## Largest disagreement causes

Grouped by the failing engine’s status and first message line (numbers and quoted strings folded), over every disagreeing row. `disagreements.json` keeps up to 20 rows per test file.

| fails in | cause | rows | files | example |
| --- | --- | --- | --- | --- |
| lite | FAIL: assert_equals: IDL get expected (boolean) true but got (undefined) undefined | 4484 | 11 | /html/dom/reflection-text.html \| a.autofocus: setAttribute() to "" |
| lite | FAIL: assert_equals: IDL get expected (boolean) true but got (string) "…" | 1180 | 11 | /html/dom/reflection-text.html \| a.autofocus: IDL set to " foo " |
| lite | FAIL: assert_equals: hasAttribute() expected false but got true | 1180 | 11 | /html/dom/reflection-text.html \| a.autofocus: IDL set to "" |
| lite | FAIL: assert_equals: getAttribute() expected "…" but got "…" | 1142 | 8 | /html/dom/reflection-embedded.html \| img.width: IDL set to 2147483648 |
| lite | FAIL: promise_test: Unhandled rejection with value: object "…" | 1125 | 54 | /domparsing/stream-html-sanitizer.html \| element.streamHTML with sanitizer {removeElements} |
| lite | FAIL: assert_equals: IDL get expected (string) "…" but got (undefined) undefined | 1119 | 7 | /html/dom/reflection-embedded.html \| img.referrerPolicy: setAttribute() to "" |
| lite | FAIL: assert_equals: expected (string) "…" but got (undefined) undefined | 859 | 20 | /html/dom/elements/the-innertext-and-outertext-properties/innertext-with-white-spaces.html?white-space=normal \| Leading white-space should not appear if white-spaces are collapsible |
| lite | MISSING: trustedTypes is not defined | 838 | 4 | /domparsing/positional-methods-with-trusted-types.html \| Comment.beforeHTMLUnsafe passes a "Node" sink name to the default policy |
| lite | FAIL: assert_equals: IDL get expected (boolean) true but got (object) object "…" | 708 | 11 | /html/dom/reflection-text.html \| a.autofocus: IDL set to object "[object Object]" |
| lite | FAIL: assert_equals: IDL get expected (boolean) true but got (number) N | 472 | 11 | /html/dom/reflection-text.html \| a.autofocus: IDL set to 7 |
| lite | FAIL: assert_equals: IDL get expected "…" but got "…" | 380 | 6 | /html/dom/reflection-embedded.html \| img.crossOrigin: setAttribute() to "" |
| lite | FAIL: assert_equals: expected "…" but got "…" | 377 | 31 | /html/dom/reflection-text.html \| a.autofocus: typeof IDL attribute |
| lite | FAIL: object[method_name] is not a function | 346 | 1 | /domparsing/positional-methods.html \| Position check: Element.appendHTML (Element) |
| lite | FAIL: assert_equals: innerText expected (string) "…" but got (undefined) undefined | 282 | 4 | /html/dom/elements/the-innertext-and-outertext-properties/getter.html \| Simplest possible test ("<div>abc") |
| lite | FAIL: assert_throws_js: Called with N arguments function "function() { | 278 | 2 | /dom/idlharness.window.html?exclude=Node \| Event interface: calling initEvent(DOMString, optional boolean, optional boolean) on document.createEvent("Event") with too few arguments must throw TypeError |

## Not run, and why

Features found missing in lite: `worker`. Tests that need one are "not run" in lite (not failures) and are left out of the agreement.

| engine | reason | tests |
| --- | --- | --- |

Skipped by the runner in both engines (the parts of wpt serve and wptrunner this runner does not have):

| reason | tests |
| --- | --- |
| needs testdriver.js automation (wptrunner executor) | 111 |
| dedicatedworker scope: this runner runs window tests only | 74 |
| serviceworker scope: this runner runs window tests only | 19 |
| sharedworker scope: this runner runs window tests only | 19 |
| needs wpt serve substitution (.sub.) | 11 |
| needs HTTPS (wpt serve TLS hosts) | 9 |
| needs wpt serve substitution (/trusted-types/support/helper.sub.js) | 8 |
| needs wpt serve substitution (/common/get-host-info.sub.js) | 4 |
| needs a wpt serve Python handler (../support/contenttype_setter.py, loaded by the test's script) | 3 |
| needs /trusted-types/support/csp-violations.js, outside the checked-out subset | 2 |
| needs a wpt serve Python handler (../resources/chunked-html.py, loaded by the test's script) | 2 |
| needs a wpt serve Python handler (encoding.py, loaded by the test's script) | 2 |
| needs a wpt serve Python handler (resources/single-byte-raw.py, loaded by the test's script) | 2 |
| crashtest: this runner runs testharness tests only | 1 |
| needs /fonts/ahem.css, outside the checked-out subset | 1 |
| needs /html/semantics/resources/resource-test-helpers.js, outside the checked-out subset | 1 |
| needs a wpt serve Python handler (/common/redirect.py, loaded by the test's script) | 1 |
| needs a wpt serve Python handler (/html/infrastructure/urls/terminology-0/resources/echo-referrer-text.py, loaded by the test's script) | 1 |
| needs a wpt serve Python handler (/html/semantics/embedded-content/the-img-element/resources/image-and-stash.py, loaded by the test's script) | 1 |
| needs a wpt serve Python handler (image.py, loaded by the test's script) | 1 |
| needs a wpt serve Python handler (resources/chunked-response.py, loaded by the test's script) | 1 |
| needs a wpt serve Python handler (resources/json-charset.py, loaded by the test's script) | 1 |
| needs a wpt serve Python handler (resources/text-html-meta-charset.py, loaded by the test's script) | 1 |
| needs a wpt serve Python handler (resources/text-plain-charset.py, loaded by the test's script) | 1 |
| worker scope: this runner runs window tests only | 1 |

## Not measured

- Tests are found without the WPT manifest (packages/wpt/src/discover.ts): testharness.js tests only; .any.js and .window.js tests in the window scope.
- The checkout is served by a static server on 127.0.0.1 (packages/wpt/src/server.ts) with no wpt serve features: no HTTPS, HTTP/2, WPT host names, .sub. substitution or Python handlers. Tests that need one are skipped in both engines.
- testharnessreport.js is replaced by devicelab’s, which stores every subtest result from the completion callback; testharness.js keeps its own 10 s / 60 s timeouts and the runner adds 5 s (EXTERNAL-TIMEOUT).
- A test that needs a feature an engine lacks (fetch, workers, iframes, window.open; found by a text scan of the test and its scripts) is "not run" in that engine, never a failure, and is left out of the agreement.
- Agreement (plans/08, ADR 6): over tests that ran in both engines, the share of subtests whose normalised status (pass, fail, precondition-failed) is the same. A subtest only one engine reported counts as MISSING (fail). A file with no subtests in either engine is one row from its harness status.
- One run per engine: no retries and no flake baseline yet (plans/08 asks for 2 retries and 10 full-mode runs per new test).
- The subset is small: the checkout holds `common/`, `dom/abort/`, `dom/collections/`, `dom/events/`, `dom/lists/`, `dom/nodes/`, `dom/ranges/`, `dom/traversal/`, `domparsing/`, `encoding/resources/`, `encoding/streams/`, `html/dom/`, `html/resources/`, `html/syntax/parsing/`, `html/syntax/parsing-html-fragments/`, `html/syntax/parsing-xml-fragments/`, `html/syntax/serializing-html-fragments/`, `html/syntax/serializing-xml-fragments/`, `interfaces/`, `resources/`, `webidl/` only. Tests that load a file outside it are skipped (listed above); the CSS, canvas, fetch and other directories of the ADR 6 scope are not checked out.
- Lite failures here are lite phase L1 (jsdom) behaviour; the report does not judge whether a full-mode result is right, only whether the engines agree.

## Files

- `wpt-report.json`: this summary, per-test outcomes per engine, the skipped and not-run lists.
- `disagreements.json`: the disagreement count per test file and up to 20 disagreeing rows per file, with both engines’ statuses and messages (cut at 300 characters).

Regenerate (downloads nothing; needs the checkout under `.cache/sources/wpt/`, see packages/wpt/README.md):

```sh
pnpm turbo run build --filter=@devicelab/cli
node packages/cli/dist/bin.js report wpt --executable-path "<path to msedge.exe>"
```
