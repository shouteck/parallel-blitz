import { type Mock, expect, test, vi } from "vitest";

const promiseMock: Mock<(...args: any[]) => Promise<Response>> = vi.fn();
const typedMock: Mock<(...args: [string]) => number> = vi.fn();
const alreadyTyped: Mock<(value: string) => number> = vi.fn();

test("example", () => {
  expect(promiseMock).toBeDefined();
  expect(typedMock).toBeDefined();
  expect(alreadyTyped).toBeDefined();
});
