import { expect, jest, test } from "@jest/globals";

type Handler = { run(value: string): Promise<number> };

const run: jest.Mock<Handler["run"]> = jest.fn<Handler["run"]>();
const direct: jest.Mock<(value: string) => number> = jest.fn();

test("example", () => {
  expect(run).toBeDefined();
  expect(direct).toBeDefined();
});
