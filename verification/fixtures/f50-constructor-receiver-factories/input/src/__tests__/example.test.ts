declare const createArtifactClient: () => object;
declare const createService: () => object;
declare const createThing: () => object;
declare const DefaultArtifactClientMock: {
  mockImplementation: (fn: () => object) => void;
};
declare const mockService: {
  mockImplementationOnce: (fn: () => object) => void;
};
declare const artifactClientMock: {
  mockImplementation: (fn: () => object) => void;
};

test("constructor receiver factories", () => {
  DefaultArtifactClientMock.mockImplementation(() => createArtifactClient());
  mockService.mockImplementationOnce(() => createService());
  artifactClientMock.mockImplementation(() => createThing());
  const plugin = jest.fn(() =>
    jest.fn(() => ({ rest: {} })),
  );
  expect(plugin).toBeDefined();
});

test("assigned mock results keep their arrows", () => {
  const mockFetch = jest.spyOn(global, "fetch").mockImplementation(() =>
    Promise.resolve(1 as any),
  );
  const svc = { m: jest.fn() };
  const MockM = svc.m.mockImplementation(() => 1);
  expect(mockFetch).toBeDefined();
  expect(MockM).toBeDefined();
});
