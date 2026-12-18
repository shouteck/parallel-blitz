import axios from "axios";
import createOAuthURL from "./createOAuthURL";
import settings from "./settings";

jest.mock("axios", () => ({
  get: jest.fn(),
  post: jest.fn(),
}));

jest.mock("./createOAuthURL", () => ({
  __esModule: true,
  createOAuthURL: jest.fn(),
}));

jest.mock("./settings", () => ({
  get enabled() {
    return true;
  },
}));

test("mock bindings", () => {
  expect(axios.get).toBeDefined();
  expect(createOAuthURL).toBeDefined();
  expect(settings.enabled).toBe(true);
});
