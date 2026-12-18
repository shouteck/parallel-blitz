import { expect, test, vi } from "vitest";
import { Button } from "@/components/Button";
import { renderButton } from "@/test/render";

vi.mock("@/components/Button");

test("alias automock", () => {
  vi.mocked(Button).mockReturnValue(null);

  expect(renderButton()).toBeNull();
});
