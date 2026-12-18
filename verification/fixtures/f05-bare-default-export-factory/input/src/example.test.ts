import getUser from "./api/getUser";

jest.mock("./api/getUser", () => jest.fn(() => "mocked"));

test("default export factory", () => {
  expect(getUser()).toBe("mocked");
});
