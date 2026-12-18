import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findUndeclaredPackages } from "../../../dist/engine/index.js";

const base = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "pb-undeclared-types-")),
);

const writeRepo = (
  name,
  {
    testSource,
    tsconfig,
    typesNodeDeclared = false,
    typesJsdomDeclared = false,
    jestEnvironmentJsdom = false,
  },
) => {
  const work = path.join(base, name);
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(
    path.join(work, "package.json"),
    `${JSON.stringify(
      {
        name: `undeclared-types-${name}`,
        private: true,
        version: "0.0.0",
        type: "module",
        devDependencies: {
          ...(typesNodeDeclared ? { "@types/node": "20.19.43" } : {}),
          ...(typesJsdomDeclared ? { "@types/jsdom": "21.1.7" } : {}),
          ...(jestEnvironmentJsdom
            ? { "jest-environment-jsdom": "29.7.0" }
            : {}),
          jest: "29.7.0",
          "ts-jest": "29.1.2",
        },
      },
      null,
      2,
    )}\n`,
  );
  if (tsconfig !== undefined) {
    fs.writeFileSync(
      path.join(work, "tsconfig.json"),
      `${JSON.stringify(tsconfig, null, 2)}\n`,
    );
  }
  if (jestEnvironmentJsdom) {
    const environmentPackage = path.join(
      work,
      "node_modules",
      "jest-environment-jsdom",
    );
    fs.mkdirSync(environmentPackage, { recursive: true });
    fs.writeFileSync(
      path.join(environmentPackage, "package.json"),
      `${JSON.stringify(
        {
          name: "jest-environment-jsdom",
          version: "29.7.0",
          dependencies: {
            "@types/jsdom": "21.1.7",
            "@types/node": "20.19.43",
            "@jest/types": "29.6.3",
            jsdom: "24.1.3",
          },
        },
        null,
        2,
      )}\n`,
    );
  }
  fs.writeFileSync(path.join(work, "a.test.ts"), testSource);
  return work;
};

let caseA;
let resultA;
let caseB;
let resultB;
let caseC;
let resultC;
let caseD;
let resultD;
let caseE;
let resultE;
let caseF;
let resultF;
let caseG;
let resultG;
let caseH;
let resultH;

beforeAll(async () => {
  caseA = writeRepo("builtin", {
    testSource: 'import { createHash } from "crypto";\n\nvoid createHash;\n',
  });

  resultA = await findUndeclaredPackages(caseA);
});

test("undeclared-types: case 1 (a)", () => {
  assert.ok(
    resultA.includes("@types/node"),
    `(a) expected @types/node, got ${JSON.stringify(resultA)}`,
  );
});

test("undeclared-types: case 2 (b)", async () => {
  caseB = writeRepo("tsconfig-types", {
    testSource: 'test("example", () => {\n  expect(true).toBe(true);\n});\n',
    tsconfig: { compilerOptions: { types: ["node", "jest"] } },
  });

  resultB = await findUndeclaredPackages(caseB);

  assert.ok(
    resultB.includes("@types/node"),
    `(b) expected @types/node, got ${JSON.stringify(resultB)}`,
  );
});

test("undeclared-types: case 3 (b) did expect @types/jest", () => {
  assert.ok(
    !resultB.includes("@types/jest"),
    `(b) did not expect @types/jest, got ${JSON.stringify(resultB)}`,
  );
});

test("undeclared-types: case 4 (c) did expect declared @types/node", async () => {
  caseC = writeRepo("types-node-declared", {
    testSource: 'import { createHash } from "crypto";\n\nvoid createHash;\n',
    typesNodeDeclared: true,
  });

  resultC = await findUndeclaredPackages(caseC);

  assert.ok(
    !resultC.includes("@types/node"),
    `(c) did not expect declared @types/node, got ${JSON.stringify(resultC)}`,
  );
});

test("undeclared-types: case 5 (d)", async () => {
  caseD = writeRepo("scoped-types", {
    testSource: 'test("example", () => {\n  expect(true).toBe(true);\n});\n',
    tsconfig: {
      compilerOptions: { types: ["@testing-library/jest-dom"] },
    },
  });

  resultD = await findUndeclaredPackages(caseD);

  assert.ok(
    resultD.includes("@types/testing-library__jest-dom"),
    `(d) expected @types/testing-library__jest-dom, got ${JSON.stringify(resultD)}`,
  );
});

test("undeclared-types: case 6 (e)", async () => {
  caseE = writeRepo("jest-environment-auto-types", {
    testSource: 'test("example", () => {\n  expect(true).toBe(true);\n});\n',
    tsconfig: { compilerOptions: { strict: true } },
    jestEnvironmentJsdom: true,
  });

  resultE = await findUndeclaredPackages(caseE);

  assert.ok(
    resultE.includes("@types/jsdom"),
    `(e) expected @types/jsdom, got ${JSON.stringify(resultE)}`,
  );
});

test("undeclared-types: case 7 (e)", () => {
  assert.ok(
    resultE.includes("@types/node"),
    `(e) expected @types/node, got ${JSON.stringify(resultE)}`,
  );
});

test("undeclared-types: case 8 (e) did expect @jest/types", () => {
  assert.ok(
    !resultE.includes("@jest/types"),
    `(e) did not expect @jest/types, got ${JSON.stringify(resultE)}`,
  );
});

test("undeclared-types: case 9 (e) did expect jsdom", () => {
  assert.ok(
    !resultE.includes("jsdom"),
    `(e) did not expect jsdom, got ${JSON.stringify(resultE)}`,
  );
});

test("undeclared-types: case 10 (f) did expect @types/jsdom", async () => {
  caseF = writeRepo("jest-environment-explicit-types", {
    testSource: 'test("example", () => {\n  expect(true).toBe(true);\n});\n',
    tsconfig: { compilerOptions: { types: ["node"] } },
    jestEnvironmentJsdom: true,
  });

  resultF = await findUndeclaredPackages(caseF);

  assert.ok(
    !resultF.includes("@types/jsdom"),
    `(f) did not expect @types/jsdom, got ${JSON.stringify(resultF)}`,
  );
});

test("undeclared-types: case 11 (f)", () => {
  assert.ok(
    resultF.includes("@types/node"),
    `(f) expected @types/node, got ${JSON.stringify(resultF)}`,
  );
});

test("undeclared-types: case 12 (g) did expect declared @types/jsdom", async () => {
  caseG = writeRepo("jest-environment-types-declared", {
    testSource: 'test("example", () => {\n  expect(true).toBe(true);\n});\n',
    tsconfig: { compilerOptions: { strict: true } },
    typesJsdomDeclared: true,
    jestEnvironmentJsdom: true,
  });

  resultG = await findUndeclaredPackages(caseG);

  assert.ok(
    !resultG.includes("@types/jsdom"),
    `(g) did not expect declared @types/jsdom, got ${JSON.stringify(resultG)}`,
  );
});

test("undeclared-types: case 13 (h) did expect @types/jsdom without tsconfig.json", async () => {
  caseH = writeRepo("jest-environment-no-tsconfig", {
    testSource: 'test("example", () => {\n  expect(true).toBe(true);\n});\n',
    jestEnvironmentJsdom: true,
  });

  resultH = await findUndeclaredPackages(caseH);

  assert.ok(
    !resultH.includes("@types/jsdom"),
    `(h) did not expect @types/jsdom without tsconfig.json, got ${JSON.stringify(resultH)}`,
  );
});
