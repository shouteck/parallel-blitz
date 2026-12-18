import { expect, test, vi } from "vitest";

declare const go: (callback: () => void) => void;

// before hoisted
const { mockA } = vi.hoisted(() => ({
  mockA: vi.fn(),
})); // after hoisted
vi.mock("../module", () => ({ a: mockA }));

// before navigator
Object.defineProperty(globalThis, "navigator", {
  value: { a: 1 } as any,
  writable: true,
  configurable: true,
}); // after navigator

test("done callback", () => {
  return new Promise<void>((resolve, reject) => {
    const done = (error?: unknown) => {
      if (error !== undefined) {
        reject(error);
      } else {
        resolve();
      }
    };

    // callback body
    go(() => {
      done(); // nested done
    });
  });
});

const FooMock = vi.fn();
FooMock.mockImplementation(function () {
  return (
    /* constructor return */ {
      a: 1,
    }
  );
});

test("require import", async () => {
  // before require
  const helper = await import("../helper"); // after require
  expect(helper).toBeDefined();
});
