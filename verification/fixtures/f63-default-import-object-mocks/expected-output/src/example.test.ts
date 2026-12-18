import { expect, test, vi } from "vitest";
import axios from "axios";
import createOAuthURL from "./createOAuthURL";
import settings from "./settings";

vi.mock("axios", () => {
  const mod = {
    get: vi.fn(),
    post: vi.fn(),
  };

  return {
    ...mod,
    default: mod,
  };
});

vi.mock("./createOAuthURL", () => ({
  __esModule: true,
  createOAuthURL: vi.fn(),
}));

vi.mock("./settings", () => ({
  get enabled() {
    return true;
  },
}));

test("mock bindings", () => {
  expect(axios.get).toBeDefined();
  expect(createOAuthURL).toBeDefined();
  expect(settings.enabled).toBe(true);
});
