import { Button } from "@/components/Button";
import { renderButton } from "@/test/render";

jest.mock("@/components/Button");

test("alias automock", () => {
  jest.mocked(Button).mockReturnValue(null);

  expect(renderButton()).toBeNull();
});
