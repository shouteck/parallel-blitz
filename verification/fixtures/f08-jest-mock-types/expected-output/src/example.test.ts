import { type Mock, type MockedFunction, expect, test, vi } from "vitest";

function getUser(id: number) {
  return { id };
}

const mockGetUser = vi.fn(getUser);
const byType = mockGetUser as MockedFunction<typeof getUser>;
const standalone: Mock = vi.fn();

test("typed mocks", () => {
  vi.mocked(mockGetUser).mockReturnValue({ id: 2 });
  standalone.mockReturnValue("ok");

  expect(byType(1)).toEqual({ id: 2 });
});
