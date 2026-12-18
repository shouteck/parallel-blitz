import { expect, test, vi } from "vitest";

test("generated empty implementations", () => {
  const plain = vi.fn().mockImplementation(() => {});
  const once = vi.fn().mockImplementationOnce(() => {});
  const MockClient = vi.fn().mockImplementation(function () {});
  const customer = vi.fn().mockImplementation(() => {});
  const resettable = vi.fn().mockImplementation(() => {});
  resettable.mockReset();
  expect(plain).toBeDefined();
  expect(once).toBeDefined();
  expect(MockClient).toBeDefined();
  expect(customer).toBeDefined();
});
