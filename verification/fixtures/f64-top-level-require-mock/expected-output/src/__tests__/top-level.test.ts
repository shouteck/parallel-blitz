import { expect, test, vi } from "vitest";
import * as __mock_api from "../api";

vi.mock("../api", () => ({
  __setDispatchHandler: vi.fn(),
}));

const { __setDispatchHandler } = __mock_api as any;
const apiMock = __mock_api as any;

test("top-level requireMock", () => {
  expect(__setDispatchHandler).toBeDefined();
  expect(apiMock).toBeDefined();
});
