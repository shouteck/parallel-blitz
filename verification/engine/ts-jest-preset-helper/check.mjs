import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, beforeAll, afterAll } from "vitest";
import { readJestConfig } from "../../../dist/engine/internal/jest-config.js";

let base;
let repoIndex = 0;

function writeRepo(configSource) {
  repoIndex += 1;
  const root = path.join(base, `case-${String(repoIndex)}`);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: `ts-jest-preset-helper-${String(repoIndex)}`, private: true, version: "0.0.0", type: "module" }, null, 2)}\n`,
  );
  fs.writeFileSync(path.join(root, "jest.config.mjs"), configSource);
  return root;
}

async function readSource(configSource) {
  return await readJestConfig(writeRepo(configSource));
}

async function errorFor(configSource) {
  try {
    await readSource(configSource);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const cveLiteCliConfig = `import { createDefaultEsmPreset } from "ts-jest";

const preset = createDefaultEsmPreset({
  tsconfig: "./tsconfig.test.json",
});

export default {
  ...preset,
  testEnvironment: "node",
  globalSetup: "<rootDir>/tests/e2e/global-setup.mjs",
  roots: ["<rootDir>/tests"],
  moduleNameMapper: {
    "^(\\\\.{1,2}/.*)\\\\.js$": "$1",
  },
  collectCoverageFrom: [
    "src/**/*.ts",
    "!src/**/*.d.ts",
  ],
};
`;

beforeAll(() => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-ts-jest-preset-helper-")),
  );
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

test("ts-jest-preset-helper: cve-lite-cli helper config reads as the default ESM ts-jest preset", async () => {
  const info = await readSource(cveLiteCliConfig);
  assert.deepEqual(info.raw.transform, {
    "^.+\\.m?tsx?$": [
      "ts-jest",
      { tsconfig: "./tsconfig.test.json", useESM: true },
    ],
  });
  assert.deepEqual(info.raw.extensionsToTreatAsEsm, [".ts", ".tsx", ".mts"]);
  assert.equal(info.raw.testEnvironment, "node");
  assert.equal(info.raw.globalSetup, "<rootDir>/tests/e2e/global-setup.mjs");
  assert.deepEqual(info.raw.roots, ["<rootDir>/tests"]);
  assert.deepEqual(info.raw.moduleNameMapper, {
    "^(\\.{1,2}/.*)\\.js$": "$1",
  });
  assert.deepEqual(info.raw.collectCoverageFrom, [
    "src/**/*.ts",
    "!src/**/*.d.ts",
  ]);
});

test("ts-jest-preset-helper: direct helper spread reads without a binding", async () => {
  const info =
    await readSource(`import { createJsWithBabelEsmPreset } from "ts-jest";
export default {
  ...createJsWithBabelEsmPreset({ isolatedModules: true }),
  testEnvironment: "node",
};
`);
  assert.deepEqual(info.raw.extensionsToTreatAsEsm, [
    ".jsx",
    ".ts",
    ".tsx",
    ".mts",
  ]);
  assert.deepEqual(info.raw.transform, {
    "^.+\\.m?jsx?$": "babel-jest",
    "^.+\\.m?tsx?$": ["ts-jest", { isolatedModules: true, useESM: true }],
  });
});

test("ts-jest-preset-helper: object spread override order is preserved", async () => {
  const before =
    await readSource(`import { createDefaultPreset } from "ts-jest";
export default {
  transform: { "^.+\\\\.ts$": "babel-jest" },
  ...createDefaultPreset(),
  testEnvironment: "node",
};
`);
  assert.deepEqual(before.raw.transform, {
    "^.+\\.tsx?$": ["ts-jest", {}],
  });

  const after = await readSource(`import { createDefaultPreset } from "ts-jest";
export default {
  ...createDefaultPreset(),
  transform: { "^.+\\\\.ts$": "babel-jest" },
  testEnvironment: "node",
};
`);
  assert.deepEqual(after.raw.transform, { "^.+\\.ts$": "babel-jest" });
});

test("ts-jest-preset-helper: helper binding used outside the config spread refuses", async () => {
  assert.equal(
    await errorFor(`import { createDefaultEsmPreset } from "ts-jest";
const preset = createDefaultEsmPreset();
console.log(preset);
export default { ...preset, testEnvironment: "node" };
`),
    "Jest config jest.config.mjs uses a ts-jest preset helper outside the exported config object",
  );
});

test("ts-jest-preset-helper: importing another ts-jest runtime export refuses", async () => {
  assert.equal(
    await errorFor(`import { createDefaultEsmPreset, createJestPreset } from "ts-jest";
export default { ...createDefaultEsmPreset(), testEnvironment: "node" };
`),
    "Jest config jest.config.mjs uses runtime imports that cannot be read statically",
  );
});

test("ts-jest-preset-helper: importing from another package refuses", async () => {
  assert.equal(
    await errorFor(`import { helper } from "./helper.mjs";
export default { testEnvironment: "node" };
`),
    "Jest config jest.config.mjs uses runtime imports that cannot be read statically",
  );
});

test("ts-jest-preset-helper: an unhandled helper option refuses by name", async () => {
  assert.equal(
    await errorFor(`import { createDefaultEsmPreset } from "ts-jest";
export default {
  ...createDefaultEsmPreset({ babelConfig: true }),
  testEnvironment: "node",
};
`),
    "unsupported ts-jest preset helper option: babelConfig",
  );
});
