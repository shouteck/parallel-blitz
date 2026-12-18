import fs from "node:fs";
import assert from "node:assert/strict";
import { test } from "vitest";
import os from "node:os";
import path from "node:path";
import {
  applyDeterministic,
  planMigration,
} from "../../../dist/engine/index.js";

const countOccurrences = (output, needle) => output.split(needle).length - 1;

function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function createRepo(repo, files) {
  fs.mkdirSync(repo, { recursive: true });
  writeJson(path.join(repo, "package.json"), {
    name: "default-import-local-mocks-case",
    private: true,
    version: "0.0.0",
    type: "module",
    scripts: {
      test: "jest",
    },
    devDependencies: {
      "@types/jest": "29.5.14",
      jest: "29.7.0",
      "ts-jest": "29.1.2",
      typescript: "5.5.4",
    },
  });
  fs.writeFileSync(
    path.join(repo, "jest.config.js"),
    'export default { testEnvironment: "node" };\n',
  );
  writeJson(path.join(repo, "tsconfig.json"), {
    compilerOptions: { types: ["node", "jest"] },
  });
  for (const [relative, contents] of Object.entries(files)) {
    const target = path.join(repo, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  }
}

async function migrate(repo) {
  const plan = await planMigration(repo);
  await applyDeterministic(repo, plan);
  return plan;
}

function readRepoFile(repo, relative) {
  return fs.readFileSync(path.join(repo, relative), "utf8");
}

async function assertIdempotent(repo, plan, relative, first, label) {
  await applyDeterministic(repo, plan);
  const second = readRepoFile(repo, relative);
  test("default-import-local-mocks: case 1 produces the expected migration behavior", () => {
    assert.ok(
      second === first,
      `${label}: second applyDeterministic run changed the test:\nfirst:\n${first}\nsecond:\n${second}`,
    );
  });
}

try {
  const tempRoot = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-default-import-local-mocks-")),
  );
  const positive = path.join(tempRoot, "default-imported-local");
  createRepo(positive, {
    "src/utils/logger.ts": `const logger = {
  info: (message: string) => console.log(message),
};

export default logger;
`,
    "src/middlewares/authConfig.ts": `import logger from "../utils/logger";

export function authConfig() {
  logger.info("auth");
}
`,
    "src/locales/en.json": `{"fallback_key":"Fallback Value","nested":{"hello":"Hello"}}
`,
    "src/use-locale.ts": `import en from "./locales/en.json";

export function localeText() {
  return en.fallback_key;
}
`,
    "__tests__/authConfig.test.ts": `const mockInfo = jest.fn();

jest.mock("../src/utils/logger", () => ({ info: mockInfo }));

test("auth config", () => {
  expect(true).toBe(true);
});
`,
    "__tests__/locale.test.ts": `jest.mock("../src/locales/en.json", () => ({
  fallback_key: "Fallback Value",
  nested: { hello: "Hello" },
}));

test("locale", () => {
  expect(true).toBe(true);
});
`,
  });
  const positivePlan = await migrate(positive);
  const positiveFirst = readRepoFile(positive, "__tests__/authConfig.test.ts");
  test("default-import-local-mocks: case 2 produces the expected migration behavior", () => {
    assert.ok(
      positiveFirst.includes("...mod,") &&
        positiveFirst.includes("default: mod"),
      `positive: factory object is not exposed as default:\n${positiveFirst}`,
    );
  });
  test("default-import-local-mocks: case 3 produces the expected migration behavior", () => {
    assert.ok(
      countOccurrences(positiveFirst, "default: mod") === 1,
      `positive: factory should expose exactly one generated default:\n${positiveFirst}`,
    );
  });
  await assertIdempotent(
    positive,
    positivePlan,
    "__tests__/authConfig.test.ts",
    positiveFirst,
    "positive",
  );
  const jsonFirst = readRepoFile(positive, "__tests__/locale.test.ts");
  test("default-import-local-mocks: case 4 produces the expected migration behavior", () => {
    assert.ok(
      jsonFirst.includes("...mod,") && jsonFirst.includes("default: mod"),
      `json positive: factory object is not exposed as default:\n${jsonFirst}`,
    );
  });
  const noDefaultExport = path.join(tempRoot, "no-default-export");
  createRepo(noDefaultExport, {
    "src/utils/named.ts": `export const info = (message: string) => message;
`,
    "src/middlewares/useNamed.ts": `import namedLogger from "../utils/named";

export function useNamed() {
  return namedLogger.info("named");
}
`,
    "__tests__/named.test.ts": `const mockInfo = jest.fn();

jest.mock("../src/utils/named", () => ({ info: mockInfo }));

test("named", () => {
  expect(true).toBe(true);
});
`,
  });
  await migrate(noDefaultExport);
  const noDefaultExportFirst = readRepoFile(
    noDefaultExport,
    "__tests__/named.test.ts",
  );
  test("default-import-local-mocks: case 5 produces the expected migration behavior", () => {
    assert.ok(
      !noDefaultExportFirst.includes("default:"),
      `no default export: factory unexpectedly exposes default:\n${noDefaultExportFirst}`,
    );
  });
  const notDefaultImported = path.join(tempRoot, "not-default-imported");
  createRepo(notDefaultImported, {
    "src/utils/dual.ts": `export const info = (message: string) => message;

export default { info };
`,
    "src/middlewares/useDual.ts": `import { info } from "../utils/dual";

export function useDual() {
  return info("dual");
}
`,
    "__tests__/dual.test.ts": `const mockInfo = jest.fn();

jest.mock("../src/utils/dual", () => ({ info: mockInfo }));

test("dual", () => {
  expect(true).toBe(true);
});
`,
  });
  await migrate(notDefaultImported);
  const notDefaultImportedFirst = readRepoFile(
    notDefaultImported,
    "__tests__/dual.test.ts",
  );
  test("default-import-local-mocks: case 6 produces the expected migration behavior", () => {
    assert.ok(
      !notDefaultImportedFirst.includes("default:"),
      `not default imported: factory unexpectedly exposes default:\n${notDefaultImportedFirst}`,
    );
  });
  const alreadyDefaulted = path.join(tempRoot, "already-defaulted");
  createRepo(alreadyDefaulted, {
    "src/utils/already.ts": `const logger = {
  info: (message: string) => console.log(message),
};

export default logger;
`,
    "src/middlewares/useAlready.ts": `import logger from "../utils/already";

export function useAlready() {
  logger.info("already");
}
`,
    "__tests__/already.test.ts": `const mockInfo = jest.fn();

jest.mock("../src/utils/already", () => ({
  default: { info: mockInfo },
}));

test("already", () => {
  expect(true).toBe(true);
});
`,
  });
  await migrate(alreadyDefaulted);
  const alreadyDefaultedFirst = readRepoFile(
    alreadyDefaulted,
    "__tests__/already.test.ts",
  );
  test("default-import-local-mocks: case 7 produces the expected migration behavior", () => {
    assert.ok(
      countOccurrences(alreadyDefaultedFirst, "default:") === 1 &&
        !alreadyDefaultedFirst.includes("...mod,"),
      `already defaulted: factory was rewritten again:\n${alreadyDefaultedFirst}`,
    );
  });
} catch (error) {
  console.error(
    error instanceof Error ? (error.stack ?? error.message) : String(error),
  );
  process.exitCode = 1;
}
