import { expect, test, vi } from "vitest";

type Handler = (value: string) => number;

const anyMock = vi.fn();
const anyImplMock = vi.fn(() => "value");
const anyPairMock = vi.fn();
const anyArrayPairMock = vi.fn();
const pairMock = vi.fn<(...args: [number]) => string>();
const functionMock = vi.fn<(value: number) => string>();
const referenceMock = vi.fn<Handler>();
const untypedMock = vi.fn();

test("jest.fn type arguments", () => {
  expect(anyMock).toBeDefined();
  expect(anyImplMock).toBeDefined();
  expect(anyPairMock).toBeDefined();
  expect(anyArrayPairMock).toBeDefined();
  expect(pairMock).toBeDefined();
  expect(functionMock).toBeDefined();
  expect(referenceMock).toBeDefined();
  expect(untypedMock).toBeDefined();
});
