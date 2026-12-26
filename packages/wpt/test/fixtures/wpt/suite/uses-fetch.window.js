// META: variant=?a
// META: variant=?b
promise_test(
  () =>
    fetch('/suite/data.txt')
      .then((r) => r.text())
      .then((t) => {
        assert_equals(t.trim(), 'data');
      }),
  `fetch a support file ${location.search}`,
);
