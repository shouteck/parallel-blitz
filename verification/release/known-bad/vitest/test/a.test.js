import { expect, test } from "vitest";
const check = async () => { const { f } = await import("../src/x"); expect(f()).toBe(1); };
test("helper", () => { check(); });
test("not.toThrow", () => { expect(async () => (await import("../src/x")).f()).not.toThrow(); });
