declare const go: (callback: () => void) => void;

// before hoisted
const mockA = jest.fn(); // after hoisted
jest.mock("../module", () => ({ a: mockA }));

// before navigator
global.navigator = { a: 1 } as any; // after navigator

test("done callback", (done) => {
  // callback body
  go(() => {
    done(); // nested done
  });
});

const FooMock = jest.fn();
FooMock.mockImplementation(() => /* constructor return */ ({ a: 1 }));

test("require import", async () => {
  // before require
  const helper = require("../helper"); // after require
  expect(helper).toBeDefined();
});
