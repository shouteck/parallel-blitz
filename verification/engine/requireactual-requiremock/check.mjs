import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import { transformTestSourceForCheck } from "../../../dist/engine/index.js";

function transform(
  source,
  file = "src/__tests__/example.test.ts",
  options = undefined,
) {
  return transformTestSourceForCheck(source, file, options);
}

function assertModuleApiBlocked(result, label) {
  assert.ok(
    result.blocked.includes("unsupported Jest module API requires repair"),
    `${label} did not stay blocked: ${result.blocked.join("; ")}\n${result.out}`,
  );
}

let crossModuleSource;
let crossModule;
let crossModuleAgain;
let typedRequireMockSource;
let typedRequireMock;
let typedRequireMockAgain;
let describeBodyActual;
let describeBodyExpected;
let describeBodyJs;
let describeBodyAny;
let describeBodyExplicitType;
let describeBodyJsAny;
let nestedTestActualAny;
let nestedTestActual;
let describeBodyReset;
let unmockedRequireMock;
let multiTypeRequireMock;
let typedRequireMockWithAssertion;

beforeAll(async () => {
  crossModuleSource = `jest.mock("virtual-mod", () => ({
  ...jest.requireActual<typeof import("../__mocks__/virtual-mod")>(
    "../__mocks__/virtual-mod",
  ),
  extra: class {},
}));
`;

  crossModule = transform(crossModuleSource);
});

test("requireactual-requiremock: cross-module spread avoids blocking", () => {
  assert.equal(
    crossModule.blocked.length,
    0,
    `cross-module spread was blocked: ${crossModule.blocked.join("; ")}\n${crossModule.out}`,
  );
});

test("requireactual-requiremock: case 2 cross-module spread did become an async parameterless factory", () => {
  assert.ok(
    crossModule.out.includes('vi.mock("virtual-mod", async () => {'),
    `cross-module spread did not become an async parameterless factory:\n${crossModule.out}`,
  );
});

test("requireactual-requiremock: case 3 cross-module spread does not use importOriginal", () => {
  assert.ok(
    !crossModule.out.includes("importOriginal"),
    `cross-module spread does not use importOriginal:\n${crossModule.out}`,
  );
});

test("requireactual-requiremock: case 4 cross-module spread did await vi.importActual for the other module", async () => {
  assert.ok(
    crossModule.out.includes(
      'const actual = await vi.importActual<\n    typeof import("../__mocks__/virtual-mod")\n  >("../__mocks__/virtual-mod");',
    ),
    `cross-module spread did not await vi.importActual for the other module:\n${crossModule.out}`,
  );
});

test("requireactual-requiremock: case 5 cross-module spread did preserve the object properties", () => {
  assert.ok(
    crossModule.out.includes("...actual,") &&
      crossModule.out.includes("extra: class {},"),
    `cross-module spread did not preserve the object properties:\n${crossModule.out}`,
  );
});

test("requireactual-requiremock: case 6 crossModule.out", () => {
  crossModuleAgain = transform(crossModule.out);

  assert.equal(
    crossModuleAgain.out,
    crossModule.out,
    `cross-module spread was not idempotent:\nfirst:\n${crossModule.out}\nsecond:\n${crossModuleAgain.out}`,
  );
});

test("requireactual-requiremock: typed top-level requireMock avoids blocking", () => {
  typedRequireMockSource = `jest.mock("cache-pkg", () => {
  const actual = jest.requireActual<typeof import("cache-pkg")>("cache-pkg");
  const items: string[] = [];
  return { ...actual, items };
});

const { items: mockItems } = jest.requireMock<{
  items: string[];
}>("cache-pkg");
`;

  typedRequireMock = transform(typedRequireMockSource);

  assert.equal(
    typedRequireMock.blocked.length,
    0,
    `typed top-level requireMock was blocked: ${typedRequireMock.blocked.join("; ")}\n${typedRequireMock.out}`,
  );
});

test("requireactual-requiremock: case 8 typed top-level requireMock did emit a namespace import", () => {
  assert.ok(
    typedRequireMock.out.includes(
      'import * as __mock_cachepkg from "cache-pkg";',
    ),
    `typed top-level requireMock did not emit a namespace import:\n${typedRequireMock.out}`,
  );
});

test("requireactual-requiremock: case 9 typed top-level requireMock did preserve its type argument through unknown", () => {
  assert.ok(
    typedRequireMock.out.includes(
      "const { items: mockItems } = __mock_cachepkg as unknown as {\n  items: string[];\n};",
    ),
    `typed top-level requireMock did not preserve its type argument through unknown:\n${typedRequireMock.out}`,
  );
});

test("requireactual-requiremock: case 10 typed top-level requireMock uses unknown", () => {
  assert.ok(
    !typedRequireMock.out.includes(" as any"),
    `typed top-level requireMock used any instead of unknown:\n${typedRequireMock.out}`,
  );
});

test("requireactual-requiremock: case 11 typed top-level requireMock emitted top-level await", async () => {
  assert.ok(
    !/^const \{ items: mockItems \} = await /m.test(typedRequireMock.out),
    `typed top-level requireMock emitted top-level await:\n${typedRequireMock.out}`,
  );
});

test("requireactual-requiremock: case 12 same-module factory requireActual did keep importOriginal", async () => {
  assert.ok(
    typedRequireMock.out.includes(
      'const actual = await importOriginal<typeof import("cache-pkg")>();',
    ),
    `same-module factory requireActual did not keep importOriginal:\n${typedRequireMock.out}`,
  );
});

test("requireactual-requiremock: case 13 typedRequireMock.out", () => {
  typedRequireMockAgain = transform(typedRequireMock.out);

  assert.equal(
    typedRequireMockAgain.out,
    typedRequireMock.out,
    `typed top-level requireMock was not idempotent:\nfirst:\n${typedRequireMock.out}\nsecond:\n${typedRequireMockAgain.out}`,
  );
});

test("requireactual-requiremock: case 14 is refused, not preloaded", () => {
  // f119 preloads a synchronous requireActual inside a test; f122 refuses the
  // preload when the module would load at a different time than under Jest.
  const refusedActual = [
    [
      "env write before requireActual",
      `it("loads", () => {
  process.env.MODE = "x";
  const actual = jest.requireActual("./config");
  expect(actual.mode).toBe("x");
});
`,
      "requireActual preload refused: process.env or a global changes before the call",
    ],
    [
      "global write before requireActual",
      `it("loads", () => {
  globalThis.fetch = jest.fn();
  const actual = jest.requireActual("./client");
  expect(actual).toBeDefined();
});
`,
      "requireActual preload refused: process.env or a global changes before the call",
    ],
    [
      "requireActual with resetModules",
      `beforeEach(() => {
  jest.resetModules();
});
it("loads", () => {
  const actual = jest.requireActual("./config");
  expect(actual).toBeDefined();
});
`,
      "requireActual preload refused: the file resets, isolates or re-mocks modules",
    ],
  ];

  for (const [label, source, reason] of refusedActual) {
    const result = transform(source);
    assertModuleApiBlocked(result, label);
    assert.ok(
      result.blocked.some((entry) => entry.startsWith(reason)) &&
        result.out.includes("jest.requireActual(") &&
        !result.out.includes("vi.importActual"),
      `${label} was preloaded instead of refused: ${result.blocked.join("; ")}\n${result.out}`,
    );
  }
});

test("requireactual-requiremock: describe-body requireActual avoids blocking", async () => {
  describeBodyActual = transform(`describe('client-side helpers', () => {
  const {
    attributeCacheChanged,
    isAttributeOperation,
  } = jest.requireActual('../attribute-write');
  test.each([['x', true]])('%s', (value, expected) => {
    expect(Boolean(value)).toBe(expected);
  });
});
`);

  describeBodyExpected = `import { describe, expect, test, vi } from 'vitest';

describe('client-side helpers', async () => {
  const {
    attributeCacheChanged,
    isAttributeOperation,
  } = await vi.importActual<typeof import('../attribute-write')>('../attribute-write');
  test.each([['x', true]])('%s', (value, expected) => {
    expect(Boolean(value)).toBe(expected);
  });
});
`;

  assert.equal(
    describeBodyActual.blocked.length,
    0,
    `describe-body requireActual was blocked: ${describeBodyActual.blocked.join("; ")}\n${describeBodyActual.out}`,
  );
});

test("requireactual-requiremock: case 16 describeBodyExpected", () => {
  assert.equal(
    describeBodyActual.out,
    describeBodyExpected,
    `describe-body requireActual mismatch:\nactual:\n${describeBodyActual.out}\nexpected:\n${describeBodyExpected}`,
  );
});

test("requireactual-requiremock: case 17 JS describe-body requireActual is untyped", async () => {
  describeBodyJs = transform(
    `describe('module', () => {
  const actual = jest.requireActual('../m');
  test('loads', () => {
    expect(actual).toBeDefined();
  });
});
`,
    "src/__tests__/example.test.js",
  );

  assert.ok(
    describeBodyJs.blocked.length === 0 &&
      describeBodyJs.out.includes(
        "const actual = await vi.importActual('../m');",
      ) &&
      !describeBodyJs.out.includes("vi.importActual<"),
    `JS describe-body requireActual was not untyped:\n${describeBodyJs.out}`,
  );
});

test("requireactual-requiremock: case 18 describe-body requireActual did use any when explicit any is allowed", async () => {
  describeBodyAny = transform(
    `describe('client-side helpers', () => {
  const {
    attributeCacheChanged,
    isAttributeOperation,
  } = jest.requireActual('../attribute-write');
  test.each([['x', true]])('%s', (value, expected) => {
    expect(Boolean(value)).toBe(expected);
  });
});
`,
    "src/__tests__/example.test.ts",
    { explicitAnyAllowed: true },
  );

  assert.ok(
    describeBodyAny.blocked.length === 0 &&
      describeBodyAny.out.includes(
        "} = await vi.importActual<any>('../attribute-write');",
      ) &&
      !describeBodyAny.out.includes("typeof import('../attribute-write')"),
    `describe-body requireActual did not use any when explicit any is allowed:\n${describeBodyAny.out}`,
  );
});

test("requireactual-requiremock: case 19 explicit requireActual type did survive explicit-any mode", async () => {
  describeBodyExplicitType = transform(
    `describe('module', () => {
  const actual = jest.requireActual<typeof import('../m')>('../m');
  test('loads', () => {
    expect(actual).toBeDefined();
  });
});
`,
    "src/__tests__/example.test.ts",
    { explicitAnyAllowed: true },
  );

  assert.ok(
    describeBodyExplicitType.blocked.length === 0 &&
      describeBodyExplicitType.out.includes(
        "const actual = await vi.importActual<typeof import('../m')>('../m');",
      ) &&
      !describeBodyExplicitType.out.includes("vi.importActual<any>"),
    `explicit requireActual type did not survive explicit-any mode:\n${describeBodyExplicitType.out}`,
  );
});

test("requireactual-requiremock: case 20 JS describe-body requireActual gained a type in explicit-any mode", async () => {
  describeBodyJsAny = transform(
    `describe('module', () => {
  const actual = jest.requireActual('../m');
  test('loads', () => {
    expect(actual).toBeDefined();
  });
});
`,
    "src/__tests__/example.test.js",
    { explicitAnyAllowed: true },
  );

  assert.ok(
    describeBodyJsAny.blocked.length === 0 &&
      describeBodyJsAny.out.includes(
        "const actual = await vi.importActual('../m');",
      ) &&
      !describeBodyJsAny.out.includes("vi.importActual<"),
    `JS describe-body requireActual gained a type in explicit-any mode:\n${describeBodyJsAny.out}`,
  );
});

test("requireactual-requiremock: case 21 beforeAll requireActual preload did use any when explicit any is allowed", async () => {
  nestedTestActualAny = transform(
    `describe('module', () => {
  test('loads', () => {
    const actual = jest.requireActual('../m');
    expect(actual).toBeDefined();
  });
});
`,
    "src/__tests__/example.test.ts",
    { explicitAnyAllowed: true },
  );

  assert.ok(
    nestedTestActualAny.blocked.length === 0 &&
      nestedTestActualAny.out.includes("let __actual____m: any;") &&
      nestedTestActualAny.out.includes(
        "__actual____m = await vi.importActual<any>('../m');",
      ),
    `beforeAll requireActual preload did not use any when explicit any is allowed:\n${nestedTestActualAny.out}`,
  );
});

test("requireactual-requiremock: case 22 requireActual inside a test did keep the beforeAll path", () => {
  nestedTestActual = transform(`describe('module', () => {
  test('loads', () => {
    const actual = jest.requireActual('../m');
    expect(actual).toBeDefined();
  });
});
`);

  assert.ok(
    nestedTestActual.blocked.length === 0 &&
      nestedTestActual.out.includes("beforeAll(async () => {") &&
      !nestedTestActual.out.includes("describe('module', async () => {"),
    `requireActual inside a test did not keep the beforeAll path:\n${nestedTestActual.out}`,
  );
});

test("requireactual-requiremock: case 23 matches the expected migration behavior", () => {
  describeBodyReset = transform(`describe('module', () => {
  const actual = jest.requireActual('../m');
  test('loads', () => {
    expect(actual).toBeDefined();
  });
});
jest.resetModules();
`);

  assertModuleApiBlocked(describeBodyReset, "describe-body resetModules");
});

test("requireactual-requiremock: case 24 describe-body resetModules is refused, not preloaded", () => {
  assert.ok(
    describeBodyReset.blocked.some((entry) =>
      entry.startsWith(
        "requireActual preload refused: the file resets, isolates or re-mocks modules",
      ),
    ) &&
      describeBodyReset.out.includes("jest.requireActual('../m')") &&
      !describeBodyReset.out.includes("vi.importActual"),
    `describe-body resetModules was preloaded instead of refused: ${describeBodyReset.blocked.join("; ")}\n${describeBodyReset.out}`,
  );
});

test("requireactual-requiremock: case 25 is refused, not hoisted", () => {
  // f116 hoists requireMock in a test to a namespace import; f122 refuses it
  // when the test writes to the mock, because namespaces are read-only.
  const refusedMock = [
    [
      "requireMock property write",
      `jest.mock("x", () => ({ value: 1 }));

it("loads", () => {
  const mock = jest.requireMock<{ value: number }>("x");
  mock.value = 2;
  expect(mock.value).toBe(2);
});
`,
    ],
    [
      "requireMock spyOn",
      `jest.mock("x", () => ({ read: () => 1 }));

it("loads", () => {
  jest.spyOn(jest.requireMock("x"), "read");
});
`,
    ],
  ];

  for (const [label, source] of refusedMock) {
    const result = transform(source);
    assertModuleApiBlocked(result, label);
    assert.ok(
      result.blocked.includes(
        "requireMock rewrite refused: the mocked module is written to, and Vitest module namespaces are read-only",
      ) &&
        result.out.includes("jest.requireMock") &&
        !result.out.includes("import * as __mock_x"),
      `${label} was hoisted instead of refused: ${result.blocked.join("; ")}\n${result.out}`,
    );
  }
});

test("requireactual-requiremock: case 26 matches the expected migration behavior", () => {
  unmockedRequireMock = transform(
    'const mock = jest.requireMock<{ value: number }>("unmocked");\n',
  );

  assertModuleApiBlocked(
    unmockedRequireMock,
    "typed requireMock without a factory",
  );
});

test("requireactual-requiremock: case 27 typed requireMock without a factory was rewritten", () => {
  assert.ok(
    unmockedRequireMock.out.includes(
      'jest.requireMock<{ value: number }>("unmocked")',
    ) && !unmockedRequireMock.out.includes("import * as __mock_unmocked"),
    `typed requireMock without a factory was rewritten:\n${unmockedRequireMock.out}`,
  );
});

test("requireactual-requiremock: case 28 matches the expected migration behavior", () => {
  multiTypeRequireMock = transform(`jest.mock("pkg", () => ({}));
const mock = jest.requireMock<{ value: number }, string>("pkg");
`);

  assertModuleApiBlocked(multiTypeRequireMock, "multi-type-arg requireMock");
});

test("requireactual-requiremock: case 29 multi-type-arg requireMock was rewritten", () => {
  assert.ok(
    multiTypeRequireMock.out.includes(
      'jest.requireMock<{ value: number }, string>("pkg")',
    ) && !multiTypeRequireMock.out.includes("import * as __mock_pkg"),
    `multi-type-arg requireMock was rewritten:\n${multiTypeRequireMock.out}`,
  );
});

test("requireactual-requiremock: case 30 matches the expected migration behavior", () => {
  typedRequireMockWithAssertion = transform(`jest.mock("pkg", () => ({}));
const mock = jest.requireMock<{ value: number }>("pkg") as { value: number };
`);

  assertModuleApiBlocked(
    typedRequireMockWithAssertion,
    "typed requireMock with an outer assertion",
  );
});

test("requireactual-requiremock: case 31 typed requireMock with an outer assertion was rewritten", () => {
  assert.ok(
    typedRequireMockWithAssertion.out.includes(
      'jest.requireMock<{ value: number }>("pkg") as { value: number }',
    ) && !typedRequireMockWithAssertion.out.includes("import * as __mock_pkg"),
    `typed requireMock with an outer assertion was rewritten:\n${typedRequireMockWithAssertion.out}`,
  );
});
