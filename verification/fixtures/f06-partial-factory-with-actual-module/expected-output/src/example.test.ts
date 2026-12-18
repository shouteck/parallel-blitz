import { expect, test, vi } from "vitest";
import getUser, { fetchUser, formatUser } from "./api/users";

vi.mock("./api/users", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api/users")>();

  return {
    ...actual,
    default: vi.fn(),
    fetchUser: vi.fn(),
  };
});

test("partial module mock", () => {
  expect(getUser).toBeDefined();
  expect(fetchUser).toBeDefined();
  expect(formatUser).toBeDefined();
});
