import { expect, test, vi } from "vitest";
import * as __mock_api from "../api";

vi.mock("../api", () => ({
  __setDispatchHandler: vi.fn(),
}));

const apiMock = __mock_api;

test("top-level requireMock in JavaScript", () => {
  expect(apiMock).toBeDefined();
});
