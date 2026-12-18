// The call is guarded like a UI event handler. The rejection lands after the
// test body, so a missing .catch crashes the Jest worker instead of failing
// this test.
test("tracks a rejected promise", () => {
  const rejected = new Promise((_, reject) => setImmediate(reject));
  let tracked = false;
  try {
    tracked = require("../src/x").track(rejected);
  } catch {}
  expect(tracked).toBe(true);
});
