import { type Mock, expect, it, vi } from "vitest";
import { backup } from "../manage";
import * as __mock_tokens from "../tokens";
import * as __mock_manage from "../manage";
import * as __mock_sessionutil from "../session-util";

vi.mock("../tokens", () => ({ __esModule: true, default: vi.fn() }));
vi.mock("../manage", () => ({ backup: vi.fn(), create: vi.fn() }));
vi.mock("../session-util", () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {
      open: vi.fn(),
    };
  }),
}));

const getAllTokens = (__mock_tokens as any).default;
const create = (__mock_manage as any).create as Mock;
const CreateSessionUtil = (__mock_sessionutil as any).default as Mock;

it("reads module-scope mocks", () => {
  expect(getAllTokens).toBeDefined();
  expect(create).toBeDefined();
  expect(CreateSessionUtil).toBeDefined();
  expect(backup).toBeDefined();
});

it("reads scoped mocks", () => {
  const { backup: mockedBackup } = __mock_manage as any;
  const tokens = (__mock_tokens as any).default;
  expect(mockedBackup).toBeDefined();
  expect(tokens).toBeDefined();
});

function mockDate(dateString: string) {
  const date = new Date(dateString);
  vi.spyOn(globalThis, "Date").mockImplementation(function () {
    return date;
  });
}
