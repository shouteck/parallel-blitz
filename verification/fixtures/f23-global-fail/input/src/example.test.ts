test("global fail with a message rewrites", () => {
  fail("Should have thrown an error");
});

test("global fail without a message rewrites", () => {
  fail();
});
