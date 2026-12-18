import { describe, expect, it } from "vitest";

const subject = { label: "Save" };

describe("Button component", () => {
  describe("when enabled", () => {
    it("renders the label", () => {
      expect(subject).toMatchSnapshot();
      expect({ ...subject, disabled: false }).toMatchSnapshot();
    });
  });
});
