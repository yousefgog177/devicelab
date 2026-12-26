/*
 * A tiny stand-in for WPT's testharness.js, written for devicelab's unit tests (not from WPT). It implements the
 * part of the API the fixture tests and devicelab's testharnessreport.js use: test(), async_test() with step_func()
 * and done(), promise_test(), assert_equals(), assert_true(), setup() and add_completion_callback(). Subtests run in
 * order after the load event; status numbers follow testharness.js (PASS 0, FAIL 1, TIMEOUT 2, NOTRUN 3).
 */
(() => {
  const queue = [];
  const results = [];
  const callbacks = [];
  let harnessError = null;
  const fail = (message) => {
    const e = new Error(message);
    e.name = 'AssertionError';
    return e;
  };
  const prefix = (description) => (description ? `${description} ` : '');
  self.assert_equals = (actual, expected, description) => {
    if (actual !== expected)
      throw fail(`assert_equals: ${prefix(description)}expected ${String(expected)} but got ${String(actual)}`);
  };
  self.assert_true = (actual, description) => {
    if (actual !== true) throw fail(`assert_true: ${prefix(description)}expected true got ${String(actual)}`);
  };
  const record = (name, error) => {
    results.push({ name, status: error ? 1 : 0, message: error ? String(error.message || error) : null });
  };
  self.setup = () => {};
  self.add_completion_callback = (cb) => {
    callbacks.push(cb);
  };
  self.test = (fn, name) => {
    queue.push({ kind: 'sync', fn, name });
  };
  self.promise_test = (fn, name) => {
    queue.push({ kind: 'promise', fn, name });
  };
  self.async_test = (name) => {
    let finish;
    const t = { kind: 'async', name, finished: new Promise((resolve) => (finish = resolve)) };
    t.step_func =
      (f) =>
      (...args) => {
        try {
          return f(...args);
        } catch (e) {
          finish(e);
        }
      };
    t.done = () => finish(null);
    queue.push(t);
    return t;
  };
  self.addEventListener('error', (e) => {
    harnessError = e.message;
  });
  const run = async () => {
    for (const q of queue) {
      try {
        if (q.kind === 'sync') {
          q.fn();
          record(q.name, null);
        } else if (q.kind === 'promise') {
          await q.fn();
          record(q.name, null);
        } else {
          record(q.name, await q.finished);
        }
      } catch (e) {
        record(q.name, e);
      }
    }
    const status = harnessError ? { status: 1, message: harnessError } : { status: 0, message: null };
    for (const cb of callbacks) cb(results, status, []);
  };
  self.addEventListener('load', () => {
    setTimeout(run, 0);
  });
})();
