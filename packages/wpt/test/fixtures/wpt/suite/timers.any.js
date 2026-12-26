// META: title=devicelab fixture: timers and globals
// META: timeout=long
// META: global=window,dedicatedworker
// META: script=/suite/sub/meta-helper.js

test(() => {
  assert_true(self.GLOBAL.isWindow(), 'window scope');
}, 'GLOBAL in the window scope');
var t = async_test('setTimeout fires');
setTimeout(
  t.step_func(() => {
    assert_equals(metaHelper(), 'meta');
    t.done();
  }),
  10,
);
