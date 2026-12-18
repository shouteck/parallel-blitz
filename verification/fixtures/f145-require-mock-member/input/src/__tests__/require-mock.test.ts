import { backup } from "../manage";

jest.mock("../tokens", () => ({ __esModule: true, default: jest.fn() }));
jest.mock("../manage", () => ({ backup: jest.fn(), create: jest.fn() }));
jest.mock("../session-util", () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({ open: jest.fn() })),
}));

const getAllTokens = jest.requireMock("../tokens").default;
const create = jest.requireMock("../manage").create as jest.Mock;
const CreateSessionUtil = jest.requireMock("../session-util")
  .default as jest.Mock;

it("reads module-scope mocks", () => {
  expect(getAllTokens).toBeDefined();
  expect(create).toBeDefined();
  expect(CreateSessionUtil).toBeDefined();
  expect(backup).toBeDefined();
});

it("reads scoped mocks", () => {
  const { backup: mockedBackup } = jest.requireMock("../manage");
  const tokens = jest.requireMock("../tokens").default;
  expect(mockedBackup).toBeDefined();
  expect(tokens).toBeDefined();
});

function mockDate(dateString: string) {
  const date = new Date(dateString);
  jest.spyOn(globalThis, "Date").mockImplementation(() => date);
}
