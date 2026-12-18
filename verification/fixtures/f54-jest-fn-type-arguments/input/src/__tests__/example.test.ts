type Handler = (value: string) => number;

const anyMock = jest.fn<any>();
const anyImplMock = jest.fn<any>(() => "value");
const anyPairMock = jest.fn<any, any>();
const anyArrayPairMock = jest.fn<any, any[]>();
const pairMock = jest.fn<string, [number]>();
const functionMock = jest.fn<(value: number) => string>();
const referenceMock = jest.fn<Handler>();
const untypedMock = jest.fn();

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
