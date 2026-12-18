import { expect, test, vi } from "vitest";
import * as __mock_api from "../api";

vi.mock("../api", () => ({
  __setDispatchHandler: vi.fn(),
}));

test("requireMock inside a function", () => {
  const { __setDispatchHandler } = __mock_api as any;
  expect(__setDispatchHandler).toBeDefined();
});
