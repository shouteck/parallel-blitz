jest.mock("../src/configured", () => {
  let actual = jest.requireActual("../src/configured");
  const other = jest.requireActual<typeof import("../src/other")>("../src/other");
  actual = { ...actual, extra: true };
  return { ...actual, other };
});
