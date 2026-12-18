import { transformTestSourceForCheck } from "../../../dist/engine/index.js";
import assert from "node:assert/strict";
import { test } from "vitest";

const transform = (source) =>
  transformTestSourceForCheck(source, "src/example.test.ts");
const assertOrder = (output, parts, label) => {
  let previous = -1;
  for (const part of parts) {
    const index = output.indexOf(part);
    const expectedAfter = previous;
    test("isolate-modules: case 1 produces the expected migration behavior", () => {
      assert.ok(index !== -1, `${label} is missing ${part}:\n${output}`);
    });
    test("isolate-modules: case 2 produces the expected migration behavior", () => {
      assert.ok(
        index > expectedAfter,
        `${label} has ${part} out of order:\n${output}`,
      );
    });
    previous = index;
  }
};
const assertPositive = (source, label) => {
  const result = transform(source);
  test("isolate-modules: case 3 produces the expected migration behavior", () => {
    assert.ok(
      result.blocked.length === 0,
      `${label} was blocked: ${result.blocked.join("; ")}\n${result.out}`,
    );
  });
  test("isolate-modules: case 4 produces the expected migration behavior", () => {
    assert.ok(
      !result.out.includes("jest."),
      `${label} still uses jest:\n${result.out}`,
    );
  });
  test("isolate-modules: case 5 produces the expected migration behavior", () => {
    assert.ok(
      !result.out.includes("require("),
      `${label} still uses require:\n${result.out}`,
    );
  });
  return result.out;
};
const assertAsyncPositive = (source, label) => {
  const output = assertPositive(source, label);
  assertOrder(output, ["vi.resetModules();", "await import("], label);
  return output;
};
const validBody = `    jest.isolateModules(() => {
      jest.doMock("./x", () => ({ a: 1 }));
      const m = require("./x");
      expect(m.a).toBe(1);
    });`;
const wrapTest = (inner, header = 'it("x", () =>') => `${header} {
${inner}
});
`;
const assertNegative = (source, label, requiredReason) => {
  const result = transform(source);
  test("isolate-modules: case 6 produces the expected migration behavior", () => {
    assert.ok(
      result.blocked.length !== 0,
      `${label} unexpectedly converted cleanly:\n${result.out}`,
    );
  });
  test("isolate-modules: case 7 produces the expected migration behavior", () => {
    assert.ok(
      result.blocked.some((reason) => reason.includes(requiredReason)),
      `${label} did not report ${requiredReason}: ${result.blocked.join("; ")}\n${result.out}`,
    );
  });
  return result;
};
const assertAsyncNegative = (
  source,
  label,
  requiredReason = "unsupported Jest module API requires repair",
) => {
  const result = assertNegative(source, label, requiredReason);
  test("isolate-modules: case 8 produces the expected migration behavior", () => {
    assert.ok(
      result.out.includes("isolateModulesAsync"),
      `${label} did not leave isolateModulesAsync in place:\n${result.out}`,
    );
  });
  return result;
};

const googleAdsApi = `import { decamelizeKeys } from "./parserRest";

describe("parserRest", () => {
  it("keeps the raw value of an enum field whose enum it cannot resolve", () => {
    jest.isolateModules(() => {
      jest.doMock("./protos/autogen/fields", () => ({
        fields: { enumFields: {} },
        fieldDataTypes: JSON.stringify({ campaign: { status: "ENUM" } }),
      }));
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const isolated = require("./parserRest");
      expect(
        isolated.decamelizeKeys({ campaign: { status: "ENABLED" } })
      ).toEqual({
        campaign: { status: "ENABLED" },
      });
    });
  });
});
`;
const convertedGoogleAdsApi = assertPositive(
  googleAdsApi,
  "google-ads-api case",
);
assertOrder(
  convertedGoogleAdsApi,
  [
    "async () => {",
    "vi.resetModules();",
    'vi.doMock("./protos/autogen/fields"',
    'const isolated = await import("./parserRest");',
  ],
  "google-ads-api case",
);
test("isolate-modules: case 9 produces the expected migration behavior", () => {
  assert.ok(
    convertedGoogleAdsApi.includes(
      "// eslint-disable-next-line @typescript-eslint/no-var-requires",
    ),
    `google-ads-api case dropped the eslint-disable comment:\n${convertedGoogleAdsApi}`,
  );
});
test("isolate-modules: case 10 produces the expected migration behavior", () => {
  assert.ok(
    convertedGoogleAdsApi.includes(
      'import { decamelizeKeys } from "./parserRest";',
    ),
    `google-ads-api case changed the top-level import:\n${convertedGoogleAdsApi}`,
  );
});
test("isolate-modules: case 11 produces the expected migration behavior", () => {
  assert.ok(
    /import \{[^}]*\bvi\b[^}]*\} from "vitest";/.test(convertedGoogleAdsApi),
    `google-ads-api case did not import vi from vitest:\n${convertedGoogleAdsApi}`,
  );
});
const destructured = assertPositive(
  wrapTest(`    jest.isolateModules(() => {
      jest.doMock("./mod", () => ({ a: 1 }));
      const { a } = require("./mod");
      expect(a).toBe(1);
    });`),
  "destructured require case",
);
test("isolate-modules: case 12 produces the expected migration behavior", () => {
  assert.ok(
    destructured.includes('const { a } = await import("./mod");'),
    `destructured require case did not keep destructuring:\n${destructured}`,
  );
});
const repeatedName = assertPositive(
  `it("x", () => {
  jest.isolateModules(() => {
    jest.doMock("./x", () => ({ a: 1 }));
    const m = require("./x");
    expect(m.a).toBe(1);
  });
  jest.isolateModules(() => {
    jest.doMock("./x", () => ({ a: 2 }));
    const m = require("./x");
    expect(m.a).toBe(2);
  });
});
`,
  "repeated-name case",
);
test("isolate-modules: case 13 produces the expected migration behavior", () => {
  assert.ok(
    (repeatedName.match(/\{\s*\n\s*vi\.resetModules\(\);/g) ?? []).length === 2,
    `repeated-name case did not emit two bare blocks:\n${repeatedName}`,
  );
});
test("isolate-modules: case 14 produces the expected migration behavior", () => {
  assert.ok(
    (repeatedName.match(/const m = await import\("\.\/x"\);/g) ?? []).length ===
      2,
    `repeated-name case did not convert both requires:\n${repeatedName}`,
  );
});
const alreadyAsync = assertPositive(
  wrapTest(validBody, 'it("x", async () =>'),
  "already-async case",
);
test("isolate-modules: case 15 produces the expected migration behavior", () => {
  assert.ok(
    (alreadyAsync.match(/async \(\) => \{/g) ?? []).length === 1,
    `already-async case did not keep exactly one async callback:\n${alreadyAsync}`,
  );
});
const tabwrangler = assertAsyncPositive(
  `test("loads titles ...", async () => {
  await jest.isolateModulesAsync(async () => {
    const { default: tabGroupTitles } = await import("./tabGroupTitles");
    const listener = jest.fn();
    tabGroupTitles.subscribe(listener);
    await tabGroupTitles.init();
    expect(tabGroupTitles.get(1)).toBe("Work");
  });
});
`,
  "tabwrangler async case",
);
test("isolate-modules: case 16 produces the expected migration behavior", () => {
  assert.ok(
    tabwrangler.includes(
      'const { default: tabGroupTitles } = await import("./tabGroupTitles");',
    ),
    `tabwrangler async case did not keep the default destructuring:\n${tabwrangler}`,
  );
});
const asyncIdentifier = assertAsyncPositive(
  `test("identifier binding", async () => {
  await jest.isolateModulesAsync(async () => {
    const m = await import("./mod");
    expect(m.value).toBe(1);
  });
});
`,
  "async identifier binding case",
);
test("isolate-modules: case 17 produces the expected migration behavior", () => {
  assert.ok(
    asyncIdentifier.includes('const m = await import("./mod");'),
    `async identifier binding case did not keep the binding:\n${asyncIdentifier}`,
  );
});
const asyncDoMock = assertAsyncPositive(
  `test("mocked async import", async () => {
  await jest.isolateModulesAsync(async () => {
    jest.doMock("./dep", () => ({ x: 1 }));
    const m = await import("./mod");
    expect(m.x).toBe(1);
  });
});
`,
  "async doMock case",
);
assertOrder(
  asyncDoMock,
  ["vi.resetModules();", 'vi.doMock("./dep"', 'await import("./mod")'],
  "async doMock case",
);

const twoAsyncTests = assertAsyncPositive(
  `test("one", async () => {
  const m = { a: 0 };
  await jest.isolateModulesAsync(async () => {
    const m = await import("./one");
    expect(m.a).toBe(1);
  });
  expect(m.a).toBe(0);
});
test("two", async () => {
  const m = { a: 0 };
  await jest.isolateModulesAsync(async () => {
    const m = await import("./two");
    expect(m.a).toBe(2);
  });
  expect(m.a).toBe(0);
});
`,
  "two async tests case",
);
test("isolate-modules: case 18 produces the expected migration behavior", () => {
  assert.ok(
    (twoAsyncTests.match(/\{\s*\n\s*vi\.resetModules\(\);/g) ?? []).length ===
      2,
    `two async tests case did not emit two bare blocks:\n${twoAsyncTests}`,
  );
});
test("isolate-modules: case 19 produces the expected migration behavior", () => {
  assert.ok(
    (twoAsyncTests.match(/await import\("\.\/(?:one|two)"\);/g) ?? [])
      .length === 2,
    `two async tests case did not convert both imports:\n${twoAsyncTests}`,
  );
});
const negativeCases = [
  [
    "function callback",
    wrapTest(validBody.replace("() => {", "function () {")),
    "unsupported Jest module API requires repair",
  ],
  [
    "expression-bodied arrow",
    wrapTest('    jest.isolateModules(() => require("./x"));'),
    "unsupported Jest module API requires repair",
  ],
  [
    "no doMock",
    wrapTest(`    jest.isolateModules(() => {
      const m = require("./x");
      expect(m.a).toBe(1);
    });`),
    "unsupported Jest module API requires repair",
  ],
  [
    "doMock without a factory",
    wrapTest(`    jest.isolateModules(() => {
      jest.doMock("./x");
      const m = require("./x");
      expect(m.a).toBe(1);
    });`),
    "unsupported Jest module API requires repair",
  ],
  [
    "doMock of a bare package",
    wrapTest(`    jest.isolateModules(() => {
      jest.doMock("lodash", () => ({ a: 1 }));
      const m = require("./x");
      expect(m.a).toBe(1);
    });`),
    "unsupported Jest module API requires repair",
  ],
  [
    "assignment to an outer variable",
    `let m;
it("x", () => {
  jest.isolateModules(() => {
    jest.doMock("./x", () => ({ a: 1 }));
    m = require("./x");
  });
});
`,
    "unsupported Jest module API requires repair",
  ],
  [
    "return inside the callback",
    wrapTest(`    jest.isolateModules(() => {
      jest.doMock("./x", () => ({ a: 1 }));
      const m = require("./x");
      if (m.a) return;
    });`),
    "unsupported Jest module API requires repair",
  ],
  [
    "inside an if",
    wrapTest(`    if (true) {
      jest.isolateModules(() => {
        jest.doMock("./x", () => ({ a: 1 }));
        const m = require("./x");
        expect(m.a).toBe(1);
      });
    }`),
    "unsupported Jest module API requires repair",
  ],
  [
    "inside beforeEach",
    wrapTest(validBody, "beforeEach(() =>"),
    "unsupported Jest module API requires repair",
  ],
  [
    "inside it.each",
    `it.each([1])("x", () => {
  jest.isolateModules(() => {
    jest.doMock("./x", () => ({ a: 1 }));
    const m = require("./x");
    expect(m.a).toBe(1);
  });
});
`,
    "unsupported Jest module API requires repair",
  ],
  [
    "test with a done parameter",
    wrapTest(validBody, 'it("x", (done) =>'),
    "unsupported Jest module API requires repair",
  ],
  [
    "identifier called as a function",
    wrapTest(`    jest.isolateModules(() => {
      jest.doMock("./x", () => ({ a: 1 }));
      const m = require("./x");
      m();
    });`),
    "unsupported Jest module API requires repair",
  ],
  [
    "default property read",
    wrapTest(`    jest.isolateModules(() => {
      jest.doMock("./x", () => ({ a: 1 }));
      const m = require("./x");
      expect(m.default).toBe(1);
    });`),
    "unsupported Jest module API requires repair",
  ],
  [
    "same path mocked at top level",
    `jest.mock("./x");
${wrapTest(validBody)}`,
    "unsupported Jest module API requires repair",
  ],
];
for (const [label, source, reason] of negativeCases) {
  assertNegative(source, label, reason);
}

const validAsyncBody = `    await jest.isolateModulesAsync(async () => {
      const m = await import("./x");
      expect(m.a).toBe(1);
    });`;
const wrapAsyncTest = (inner, header = 'it("x", async () =>') =>
  wrapTest(inner, header);
const asyncNegativeCases = [
  [
    "async isolate with a non-async callback",
    wrapAsyncTest(`    await jest.isolateModulesAsync(() => {
      const m = import("./x");
      expect(m.a).toBe(1);
    });`),
    "unsupported Jest module API requires repair",
  ],
  [
    "async isolate without await",
    wrapAsyncTest(`    jest.isolateModulesAsync(async () => {
      const m = await import("./x");
      expect(m.a).toBe(1);
    });`),
    "unsupported Jest module API requires repair",
  ],
  [
    "async isolate with a second import in the tail",
    wrapAsyncTest(`    await jest.isolateModulesAsync(async () => {
      const m = await import("./x");
      const n = await import("./y");
      expect(m.a).toBe(1);
      expect(n.b).toBe(2);
    });`),
    "unsupported Jest module API requires repair",
  ],
  [
    "async isolate with an import elsewhere in the file",
    `${wrapAsyncTest(validAsyncBody)}
it("other", async () => {
  const y = await import("./y");
  expect(y).toBeTruthy();
});
`,
    "isolateModules conversion needs every dynamic module load in the file to be inside an isolateModules block",
  ],
  [
    "async isolate with resetModules in the tail",
    wrapAsyncTest(`    await jest.isolateModulesAsync(async () => {
      const m = await import("./x");
      jest.resetModules();
      expect(m.a).toBe(1);
    });`),
    "unsupported Jest module API requires repair",
  ],
  [
    "async isolate inside beforeEach",
    wrapAsyncTest(validAsyncBody, "beforeEach(async () =>"),
    "unsupported Jest module API requires repair",
  ],
  [
    "async isolate inside test.concurrent",
    wrapAsyncTest(validAsyncBody, 'test.concurrent("x", async () =>'),
    "unsupported Jest module API requires repair",
  ],
  [
    "async isolate callback with a parameter",
    wrapAsyncTest(`    await jest.isolateModulesAsync(async (unused) => {
      const m = await import("./x");
      expect(m.a).toBe(1);
    });`),
    "unsupported Jest module API requires repair",
  ],
  [
    "async test callback with a parameter",
    wrapAsyncTest(validAsyncBody, 'it("x", async (done) =>'),
    "unsupported Jest module API requires repair",
  ],
  [
    "async isolate with a non-literal import specifier",
    `const specifier = "./x";
${wrapAsyncTest(`    await jest.isolateModulesAsync(async () => {
      const m = await import(specifier);
      expect(m.a).toBe(1);
    });`)}`,
    "unsupported Jest module API requires repair",
  ],
];
for (const [label, source, reason] of asyncNegativeCases) {
  assertAsyncNegative(source, label, reason);
}

const secondRequire = assertNegative(
  `${wrapTest(validBody)}
it("other", () => {
  const x = require("./x");
  expect(x).toBeTruthy();
});
`,
  "second require in the file",
  "isolateModules conversion needs every dynamic module load in the file to be inside an isolateModules block",
);
test("isolate-modules: case 20 produces the expected migration behavior", () => {
  assert.ok(
    secondRequire.out.includes("jest.isolateModules"),
    `second require case converted an isolateModules block:\n${secondRequire.out}`,
  );
});
const isolateModulesAsync = assertNegative(
  wrapTest(`    jest.isolateModulesAsync(async () => {
      jest.doMock("./x", () => ({ a: 1 }));
      const m = require("./x");
      expect(m.a).toBe(1);
    });`),
  "isolateModulesAsync",
  "unsupported Jest module API requires repair",
);
test("isolate-modules: case 21 produces the expected migration behavior", () => {
  assert.ok(
    isolateModulesAsync.out.includes("jest.isolateModulesAsync") &&
      !isolateModulesAsync.out.includes("vi.isolateModulesAsync"),
    `isolateModulesAsync was renamed:\n${isolateModulesAsync.out}`,
  );
});
