import getUser, { fetchUser, formatUser } from "./api/users";

jest.mock("./api/users", () => ({
  __esModule: true,
  ...jest.requireActual("./api/users"),
  default: jest.fn(),
  fetchUser: jest.fn(),
}));

test("partial module mock", () => {
  expect(getUser).toBeDefined();
  expect(fetchUser).toBeDefined();
  expect(formatUser).toBeDefined();
});
