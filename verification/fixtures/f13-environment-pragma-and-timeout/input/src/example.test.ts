/**
 * @jest-environment jsdom
 */

jest.setTimeout(10_000);

test("dom timeout", () => {
  expect(document.body).toBeDefined();
});
