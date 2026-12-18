import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import { transformTestSourceForCheck } from "../../../dist/engine/index.js";

function transform(source, file = "src/__tests__/example.test.ts") {
  return transformTestSourceForCheck(source, file);
}

function assertIdempotent(result, file, label) {
  const again = transform(result.out, file);
  assert.equal(
    again.out,
    result.out,
    `${label} was not idempotent:\nfirst:\n${result.out}\nsecond:\n${again.out}`,
  );
}

let shadowedSource;
let shadowed;
let resetModulesSource;
let resetModules;
let inlineJson;
let singleArgMock;
let requireActualSource;
let requireActual;
let typedRequireActual;
let javascriptRequireActual;
let existingVitestImport;
let doMockCapture;
let factoryRequireActual;
let topLevelRequireActual;
let nonAsyncBeforeEach;
let asyncWithoutImport;

beforeAll(async () => {
  shadowedSource = `jest.mock("../../debug", () => {
  const debug = jest.fn();
  return { base: { extend: () => debug } };
});

const debug = base.extend("test") as unknown as jest.Mock;

test("uses the top-level debug binding", () => {
  expect(debug).toBeDefined();
});
`;

  shadowed = transform(shadowedSource);
});

test("reset-modules-beforeeach-mocks: case 1 0", () => {
  assert.equal(
    shadowed.blocked.length,
    0,
    `shadowed factory-local debug was blocked: ${shadowed.blocked.join("; ")}\n${shadowed.out}`,
  );
});

test("reset-modules-beforeeach-mocks: case 2 shadowed factory-local debug did preserve both bindings", () => {
  assert.ok(
    shadowed.out.includes("const debug = vi.fn();") &&
      shadowed.out.includes(
        'const debug = base.extend("test") as unknown as Mock;',
      ),
    `shadowed factory-local debug did not preserve both bindings:\n${shadowed.out}`,
  );
});

test("reset-modules-beforeeach-mocks: shadowed factory-local debug avoids outer-capture hoisting", () => {
  assert.ok(
    !shadowed.out.includes("vi.hoisted"),
    `shadowed factory-local debug was treated as an outer capture:\n${shadowed.out}`,
  );
});

test("reset-modules-beforeeach-mocks: case 4 matches the expected migration behavior", () => {
  assertIdempotent(
    shadowed,
    "src/__tests__/example.test.ts",
    "shadowed factory-local debug",
  );
});

test("reset-modules-beforeeach-mocks: case 5 0", async () => {
  resetModulesSource = `const mockManifest = {
  name: "guidepup",
  version: "1.0.0",
};

beforeEach(async () => {
  jest.clearAllMocks();
  jest.resetModules();

  jest.mock("node:fs", () => ({ existsSync: jest.fn() }));
  jest.mock("../../../manifest.json", () => mockManifest);
  jest.mock("../../resolveCachePath", () => ({ resolveCachePath: jest.fn() }));

  ({ existsSync } = await import("node:fs"));
  ({ resolveCachePath } = await import("../../resolveCachePath"));
  ({ getOrcaInstallationPath } = await import("./getOrcaInstallationPath"));
});
`;

  resetModules = transform(resetModulesSource);

  assert.equal(
    resetModules.blocked.length,
    0,
    `resetModules beforeEach mocks were blocked: ${resetModules.blocked.join("; ")}\n${resetModules.out}`,
  );
});

test("reset-modules-beforeeach-mocks: case 6 case is converted to vi.doMock", () => {
  for (const specifier of [
    "node:fs",
    "../../../manifest.json",
    "../../resolveCachePath",
  ]) {
    assert.ok(
      resetModules.out.includes(`vi.doMock(\"${specifier}\"`) ||
        resetModules.out.includes(`vi.doMock('${specifier}'`),
      `${specifier} was not converted to vi.doMock:\n${resetModules.out}`,
    );
    assert.ok(
      !resetModules.out.includes(`vi.mock(\"${specifier}\"`) &&
        !resetModules.out.includes(`vi.mock('${specifier}'`),
      `${specifier} remained a hoisted vi.mock:\n${resetModules.out}`,
    );
  }
});

test("reset-modules-beforeeach-mocks: case 7 JSON mock factory did gain a default export wrapper", () => {
  assert.ok(
    resetModules.out.includes("...mockManifest,") &&
      resetModules.out.includes("default: mockManifest,"),
    `JSON mock factory did not gain a default export wrapper:\n${resetModules.out}`,
  );
});

test("reset-modules-beforeeach-mocks: case 8 resetModules mockManifest capture was hoisted even after doMock conversion", () => {
  assert.ok(
    !resetModules.out.includes("vi.hoisted"),
    `resetModules mockManifest capture was hoisted even after doMock conversion:\n${resetModules.out}`,
  );
});

test("reset-modules-beforeeach-mocks: case 9 matches the expected migration behavior", () => {
  assertIdempotent(
    resetModules,
    "src/__tests__/example.test.ts",
    "resetModules beforeEach mocks",
  );
});

test("reset-modules-beforeeach-mocks: case 10 inline JSON object and scalar factories are wrapped correctly", async () => {
  inlineJson = transform(`beforeEach(async () => {
  vi.resetModules();
  vi.mock("./data.json", () => ({ answer: 42 }));
  vi.mock("./scalar.json", () => null);
  const mod = await import("./mod");
});
`);

  assert.ok(
    inlineJson.blocked.length === 0 &&
      inlineJson.out.includes('vi.doMock("./data.json"') &&
      (inlineJson.out.match(/answer: 42/g) ?? []).length === 2 &&
      inlineJson.out.includes("default: null,"),
    `inline JSON object and scalar factories were not wrapped correctly:\n${inlineJson.out}\nblocked: ${inlineJson.blocked.join("; ")}`,
  );
});

test("reset-modules-beforeeach-mocks: case 11 matches the expected migration behavior", () => {
  assertIdempotent(
    inlineJson,
    "src/__tests__/example.test.ts",
    "inline JSON factories",
  );
});

test("reset-modules-beforeeach-mocks: case 12 single-argument mock in the resetModules import sequence is converted", async () => {
  singleArgMock = transform(`beforeEach(async () => {
  jest.resetModules();
  jest.mock("./api");
  const mod = await import("./api");
});
`);

  assert.ok(
    singleArgMock.out.includes('vi.doMock("./api");') &&
      !singleArgMock.out.includes('vi.mock("./api");'),
    `single-argument mock in the resetModules import sequence was not converted:\n${singleArgMock.out}`,
  );
});

test("reset-modules-beforeeach-mocks: case 13 matches the expected migration behavior", () => {
  assertIdempotent(
    singleArgMock,
    "src/__tests__/example.test.ts",
    "single-argument resetModules mock",
  );
});

test("reset-modules-beforeeach-mocks: case 14 0", () => {
  requireActualSource = `jest.mock("fs", () => ({ existsSync: jest.fn(), readFileSync: jest.fn() }));

describe("NVDAClient", () => {
  beforeEach(() => {
    jest.mocked(readFileSync).mockImplementation((path, ...args) => {
      if (path === "server.pem") return "pem";
      return jest.requireActual("fs").readFileSync(path, ...args);
    });
  });
});
`;

  requireActual = transform(requireActualSource);

  assert.equal(
    requireActual.blocked.length,
    0,
    `synchronous nested requireActual was blocked: ${requireActual.blocked.join("; ")}\n${requireActual.out}`,
  );
});

test("reset-modules-beforeeach-mocks: case 15 synchronous requireActual did declare a typed actual binding", () => {
  assert.ok(
    requireActual.out.includes('let __actual_fs: typeof import("fs");'),
    `synchronous requireActual did not declare a typed actual binding:\n${requireActual.out}`,
  );
});

test("reset-modules-beforeeach-mocks: case 16 synchronous requireActual did initialize through beforeAll importActual", async () => {
  assert.ok(
    requireActual.out.includes("beforeAll(async () => {") &&
      requireActual.out.includes(
        '__actual_fs = await vi.importActual<typeof import("fs")>("fs");',
      ),
    `synchronous requireActual did not initialize through beforeAll importActual:\n${requireActual.out}`,
  );
});

test("reset-modules-beforeeach-mocks: case 17 synchronous requireActual call is replaced with the actual binding", () => {
  assert.ok(
    requireActual.out.includes("__actual_fs.readFileSync(path, ...args)") &&
      !requireActual.out.includes('jest.requireActual("fs")'),
    `synchronous requireActual call was not replaced with the actual binding:\n${requireActual.out}`,
  );
});

test('reset-modules-beforeeach-mocks: case 18 /import \\{[^}]*beforeAll[^}]*\\} from "vitest";/', () => {
  assert.match(
    requireActual.out,
    /import \{[^}]*beforeAll[^}]*\} from "vitest";/,
    `beforeAll was not added to the vitest imports:\n${requireActual.out}`,
  );
});

test("reset-modules-beforeeach-mocks: case 19 matches the expected migration behavior", () => {
  assertIdempotent(
    requireActual,
    "src/__tests__/example.test.ts",
    "synchronous nested requireActual",
  );
});

test("reset-modules-beforeeach-mocks: case 20 explicit requireActual type parameter is preserved", () => {
  typedRequireActual = transform(`type FsLike = typeof import("fs");

describe("typed", () => {
  beforeEach(() => {
    jest.mocked(readFileSync).mockImplementation((path, ...args) =>
      jest.requireActual<FsLike>("fs").readFileSync(path, ...args),
    );
  });
});
`);

  assert.ok(
    typedRequireActual.blocked.length === 0 &&
      typedRequireActual.out.includes("let __actual_fs: FsLike;") &&
      typedRequireActual.out.includes('vi.importActual<FsLike>("fs")'),
    `explicit requireActual type parameter was not preserved:\n${typedRequireActual.out}\nblocked: ${typedRequireActual.blocked.join("; ")}`,
  );
});

test("reset-modules-beforeeach-mocks: case 21 matches the expected migration behavior", () => {
  assertIdempotent(
    typedRequireActual,
    "src/__tests__/example.test.ts",
    "typed synchronous requireActual",
  );
});

test("reset-modules-beforeeach-mocks: case 22 JavaScript requireActual rewrite emitted TypeScript types", () => {
  javascriptRequireActual = transform(
    `describe("js", () => {
  beforeEach(() => {
    jest.mocked(readFileSync).mockImplementation(() => jest.requireActual("fs"));
  });
});
`,
    "src/__tests__/example.test.js",
  );

  assert.ok(
    javascriptRequireActual.blocked.length === 0 &&
      javascriptRequireActual.out.includes("let __actual_fs;") &&
      javascriptRequireActual.out.includes('vi.importActual("fs")') &&
      !javascriptRequireActual.out.includes("typeof import"),
    `JavaScript requireActual rewrite emitted TypeScript types:\n${javascriptRequireActual.out}\nblocked: ${javascriptRequireActual.blocked.join("; ")}`,
  );
});

test("reset-modules-beforeeach-mocks: case 23 matches the expected migration behavior", () => {
  assertIdempotent(
    javascriptRequireActual,
    "src/__tests__/example.test.js",
    "JavaScript synchronous requireActual",
  );
});

test("reset-modules-beforeeach-mocks: case 24 beforeAll is merged into an existing vitest import", () => {
  existingVitestImport =
    transform(`import { beforeEach, describe, vi } from "vitest";

jest.mock("fs", () => ({}));
describe("imported", () => {
  beforeEach(() => {
    vi.mocked(readFileSync).mockImplementation(() => jest.requireActual("fs"));
  });
});
`);

  assert.ok(
    existingVitestImport.blocked.length === 0 &&
      (existingVitestImport.out.match(/from "vitest"/g) ?? []).length === 1 &&
      /import \{[^}]*beforeAll[^}]*beforeEach[^}]*describe[^}]*vi[^}]*\} from "vitest";/.test(
        existingVitestImport.out,
      ),
    `beforeAll was not merged into an existing vitest import:\n${existingVitestImport.out}\nblocked: ${existingVitestImport.blocked.join("; ")}`,
  );
});

test("reset-modules-beforeeach-mocks: vi.doMock factories avoid hoisted capture analysis", () => {
  doMockCapture = transform(`const state = makeState();
vi.doMock("x", () => ({ read: () => state.value }));
`);

  assert.ok(
    !doMockCapture.blocked.includes(
      "mock factory capture could not be hoisted safely",
    ),
    `vi.doMock was incorrectly included in hoisted factory capture analysis:\n${doMockCapture.out}\nblocked: ${doMockCapture.blocked.join("; ")}`,
  );
});

test("reset-modules-beforeeach-mocks: case 26 real outer capture still blocks", () => {
  // An eager read of an outer binding still refuses. A read only inside a
  // deferred closure is allowed since f119 (deferred-closure-captures check).
  const unhoistableCapture = transform(`const state = makeState();
jest.mock("x", () => ({ value: state.value }));
`);

  assert.ok(
    unhoistableCapture.blocked.includes(
      "mock factory capture could not be hoisted safely",
    ),
    `real outer capture no longer blocks: ${unhoistableCapture.blocked.join("; ")}\n${unhoistableCapture.out}`,
  );
});

test("reset-modules-beforeeach-mocks: case 27 requireActual inside a mock factory was rewritten through beforeAll", () => {
  factoryRequireActual = transform(`describe("factory", () => {
  beforeEach(() => {
    jest.mock("x", () => ({ read: () => jest.requireActual("fs") }));
  });
});
`);

  assert.ok(
    factoryRequireActual.blocked.includes(
      "unsupported Jest module API requires repair",
    ) && !factoryRequireActual.out.includes("__actual_fs"),
    `requireActual inside a mock factory was rewritten through beforeAll:\n${factoryRequireActual.out}\nblocked: ${factoryRequireActual.blocked.join("; ")}`,
  );
});

test("reset-modules-beforeeach-mocks: case 28 top-level synchronous requireActual is rewritten", () => {
  topLevelRequireActual = transform(
    'const actual = jest.requireActual("fs");\n',
  );

  assert.ok(
    topLevelRequireActual.blocked.includes(
      "unsupported Jest module API requires repair",
    ) &&
      topLevelRequireActual.out.includes('jest.requireActual("fs")') &&
      !topLevelRequireActual.out.includes("beforeAll(async") &&
      !topLevelRequireActual.out.includes("vi.importActual"),
    `top-level synchronous requireActual was rewritten instead of blocked:\n${topLevelRequireActual.out}\nblocked: ${topLevelRequireActual.blocked.join("; ")}`,
  );
});

test("reset-modules-beforeeach-mocks: case 29 mock in a non-async beforeEach without await import became doMock", async () => {
  nonAsyncBeforeEach = transform(`beforeEach(() => {
  jest.resetModules();
  jest.mock("x", () => ({ value: 1 }));
});
`);

  assert.ok(
    nonAsyncBeforeEach.out.includes('vi.mock("x", () => ({ value: 1 }));') &&
      !nonAsyncBeforeEach.out.includes("vi.doMock"),
    `mock in a non-async beforeEach without await import became doMock:\n${nonAsyncBeforeEach.out}`,
  );
});

test("reset-modules-beforeeach-mocks: case 30 mock in an async beforeEach without await import became doMock", async () => {
  asyncWithoutImport = transform(`beforeEach(async () => {
  jest.resetModules();
  jest.mock("x", () => ({ value: 1 }));
});
`);

  assert.ok(
    asyncWithoutImport.out.includes('vi.mock("x", () => ({ value: 1 }));') &&
      !asyncWithoutImport.out.includes("vi.doMock"),
    `mock in an async beforeEach without await import became doMock:\n${asyncWithoutImport.out}`,
  );
});
