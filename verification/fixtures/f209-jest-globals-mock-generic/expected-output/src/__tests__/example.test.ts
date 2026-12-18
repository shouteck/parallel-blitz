import { type Mock, expect, test, vi } from "vitest";

type Handler = { run(value: string): Promise<number> };

const run: Mock<Handler["run"]> = vi.fn<Handler["run"]>();
const direct: Mock<(value: string) => number> = vi.fn();

test("example", () => {
  expect(run).toBeDefined();
  expect(direct).toBeDefined();
});
