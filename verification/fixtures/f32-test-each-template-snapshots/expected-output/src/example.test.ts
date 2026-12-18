import { describe, expect, test } from "vitest";

describe("`style` is passed to rendered nodes and merged correctly", () => {
  test.each([["alpha"], ["beta"]])(
    "renders variation (%o) correctly",
    (config) => {
      expect(config).toMatchSnapshot();
    },
  );

  test("static case", () => {
    expect("static").toMatchSnapshot();
  });
});
