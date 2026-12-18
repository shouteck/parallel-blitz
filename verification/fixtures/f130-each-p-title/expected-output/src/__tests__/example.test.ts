import { expect, it } from "vitest";

it.each([
  ["string", "x", false, "x"],
  ["number", 1, false, 1],
  ["infinity", Infinity, false, Infinity],
  ["false", false, false, false],
] as const)(
  "validates %s value %j with key=%j and escaped %%p",
  (type, value, isKey, expected) => {
    expect(value).toBe(expected);
  },
);
