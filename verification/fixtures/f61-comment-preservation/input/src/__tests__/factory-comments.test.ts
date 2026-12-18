jest.mock("../factory", () => {
  // requireActual leading
  const actual = /* requireActual call */ jest.requireActual("../factory"); // requireActual trailing
  return { ...actual };
});

jest.mock("../partial", () => ({
  // spread leading
  ...jest.requireActual("../partial"), // spread trailing
  extra: 1,
}));
