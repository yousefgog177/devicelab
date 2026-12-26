/**
 * devicelab's `/resources/testharnessreport.js`, served in place of the checkout's (wptrunner does the same with its
 * own). It turns off the result table and, from testharness.js's completion callback, stores the harness status and
 * every subtest's name, status and message on `self.__devicelabWpt` for the runner to read. Nothing else changes:
 * harness timeouts (10 s, or 60 s for `long` tests) stay testharness.js's own.
 */
export const RESULT_GLOBAL = '__devicelabWpt';

export const TESTHARNESS_REPORT_JS = `/* devicelab testharnessreport.js: results for the devicelab WPT runner */
(function () {
  "use strict";
  var str = function (v) { return v === null || v === undefined ? null : String(v); };
  setup({ output: false });
  add_completion_callback(function (tests, harness) {
    var out = {
      href: String(location.href),
      harness: { status: harness.status, message: str(harness.message) },
      tests: []
    };
    for (var i = 0; i < tests.length; i++) {
      out.tests.push({ name: String(tests[i].name), status: tests[i].status, message: str(tests[i].message) });
    }
    self.${RESULT_GLOBAL} = out;
  });
})();
`;

/** The expression an engine evaluates in the test page: the stored results as JSON, or `null` while running. */
export const READ_RESULTS_EXPRESSION = `(function () { var r = self.${RESULT_GLOBAL}; return r ? JSON.stringify(r) : null; })()`;
