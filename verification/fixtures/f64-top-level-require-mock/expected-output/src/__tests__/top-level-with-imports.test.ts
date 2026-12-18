import { expect, test, vi } from "vitest";
import { seedValue } from "../seed";
import * as __mock_api2 from "../api";

const __mock_api = "existing binding";

vi.mock("../api", () => ({
  __setDispatchHandler: vi.fn(),
}));

const apiMock = __mock_api2 as any;

test("top-level requireMock with imports", () => {
  expect(apiMock).toBeDefined();
  expect(seedValue).toBeDefined();
  expect(__mock_api).toBe("existing binding");
});
