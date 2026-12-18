import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  applyDeterministic,
  isSupportedModuleNameMapperEntry,
  moduleNameMapperRegexPattern,
  planMigration,
} from "../../../dist/engine/index.js";
import { isRegexSubpathOfPlainAlias } from "../../../dist/engine/internal/module-name-mapper.js";

function jestResult(key, value, specifier) {
  const match = new RegExp(key).exec(specifier);
  if (match === null) {
    return specifier;
  }
  let result = "";
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== "$") {
      result += value[index];
      continue;
    }
    const digit = value[index + 1];
    if (digit !== undefined && digit >= "1" && digit <= "9") {
      result += match[Number(digit)] ?? "";
      index += 1;
    } else {
      result += value[index];
    }
  }
  return result;
}

function viteResult(key, value, specifier) {
  const wrapped = new RegExp(moduleNameMapperRegexPattern(key));
  return wrapped.test(specifier)
    ? specifier.replace(wrapped, value)
    : specifier;
}

function writeMapperOrderingRepo(root, label, moduleNameMapper) {
  const repo = path.join(root, label);
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(
    path.join(repo, "tsconfig.json"),
    `${JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }, null, 2)}\n`,
  );
  fs.writeFileSync(path.join(repo, "example.test.ts"), "");
  fs.writeFileSync(
    path.join(repo, "package.json"),
    `${JSON.stringify(
      {
        name: `regex-mapper-order-${label}`,
        private: true,
        version: "0.0.0",
        type: "module",
        scripts: { test: "jest" },
        devDependencies: {
          jest: "29.7.0",
          typescript: "6.0.3",
        },
        jest: {
          testEnvironment: "node",
          moduleNameMapper,
        },
      },
      null,
      2,
    )}\n`,
  );
  return repo;
}

function installVitestConfigStub(repo) {
  const packageRoot = path.join(repo, "node_modules", "vitest");
  fs.mkdirSync(packageRoot, { recursive: true });
  fs.writeFileSync(
    path.join(packageRoot, "package.json"),
    `${JSON.stringify(
      {
        name: "vitest",
        private: true,
        version: "0.0.0",
        type: "module",
        exports: { "./config": "./config.js" },
      },
      null,
      2,
    )}\n`,
  );
  fs.writeFileSync(
    path.join(packageRoot, "config.js"),
    "export const configDefaults = {};\nexport function defineConfig(config) { return config; }\n",
  );
}

async function migrateMapperOrderingRepo(root, label, moduleNameMapper) {
  const repo = writeMapperOrderingRepo(root, label, moduleNameMapper);
  const plan = await planMigration(repo);
  await applyDeterministic(repo, plan);
  const emittedConfig = fs.readFileSync(
    path.join(repo, "vitest.config.mjs"),
    "utf8",
  );
  installVitestConfigStub(repo);
  const imported = await import(
    pathToFileURL(path.join(repo, "vitest.config.mjs")).href
  );
  return {
    repo,
    emittedConfig,
    aliases: imported.default.resolve.alias,
  };
}

function viteAliasResolution(aliases, specifier) {
  for (const entry of aliases) {
    if (typeof entry.find === "string") {
      if (specifier === entry.find || specifier.startsWith(`${entry.find}/`)) {
        return specifier.replace(entry.find, entry.replacement);
      }
      continue;
    }
    if (entry.find instanceof RegExp && entry.find.test(specifier)) {
      return specifier.replace(entry.find, entry.replacement);
    }
  }
  return specifier;
}

const cases = [
  {
    key: "^#/(.*)\\.js$",
    value: "src/$1",
    specifiers: ["#/util/math.js", "#/a/b/c.js", "./x.js"],
  },
  {
    key: "\\.(s?css)$",
    value: "stub.js",
    specifiers: ["./a.css", "../b/c.scss", "pkg/d.css", "./e.ts"],
  },
  {
    key: "(.+)\\.js",
    value: "$1",
    specifiers: ["./foo.js", "./foo.json", "lib/x.js"],
  },
  {
    key: "^(\\.{1,2}/.*)\\.js$",
    value: "$1",
    specifiers: ["./a.js", "../b/c.js", "pkg.js"],
  },
  {
    key: "^@x/(a)?(.*)$",
    value: "$1-$2",
    specifiers: ["@x/abc", "@x/zzz"],
  },
];

test("regex-mapper: supported regex mapper entries match Jest", () => {
  for (const testCase of cases) {
    assert.ok(
      isSupportedModuleNameMapperEntry(testCase.key, testCase.value),
      `expected ${testCase.key} to be accepted`,
    );
    for (const specifier of testCase.specifiers) {
      const jest = jestResult(testCase.key, testCase.value, specifier);
      const vite = viteResult(testCase.key, testCase.value, specifier);
      assert.equal(
        jest,
        vite,
        `${testCase.key} on ${specifier}: Jest ${JSON.stringify(jest)} != Vite ${JSON.stringify(vite)}`,
      );
    }
  }
});

const refusalCases = [
  {
    name: "array value",
    key: "^x/(.*)$",
    value: ["x/$1"],
  },
  {
    name: "$0",
    key: "^x/(.*)$",
    value: "x/$0",
  },
  {
    name: "$&",
    key: "^x/(.*)$",
    value: "x/$&",
  },
  {
    name: "$10",
    key: "^x/(.*)$",
    value: "x/$10",
  },
  {
    name: "missing group",
    key: "^x/(.*)$",
    value: "x/$2",
  },
  {
    name: "relative value",
    key: "\\.css$",
    value: "./stub.js",
  },
  {
    name: "invalid regex",
    key: "(",
    value: "x/$1",
  },
];

test("regex-mapper: unsupported regex mapper entries are not plain aliases", () => {
  for (const testCase of refusalCases) {
    assert.ok(
      !isSupportedModuleNameMapperEntry(testCase.key, testCase.value),
      `expected ${testCase.name} to be refused`,
    );
  }
});

const subpathRegexCases = [
  ["^topola/(.*)$", "topola", true],
  ["^topola/(.*)\\.js$", "topola", true],
  ["^@scope/pkg/(.*)$", "@scope/pkg", true],
  ["^foo\\.bar/(.*)$", "foo.bar", true],
  ["\\.(css|less)$", "@", false],
  ["^(\\.{1,2}/.*)\\.js$", "topola", false],
];
test("regex-mapper: regex subpaths of plain aliases are classified", () => {
  for (const [regexKey, plainFind, expected] of subpathRegexCases) {
    assert.equal(
      isRegexSubpathOfPlainAlias(regexKey, plainFind),
      expected,
      `subpath classification for ${regexKey} under ${plainFind}: expected ${expected}`,
    );
  }
});

const tempRoot = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "pb-regex-mapper-")),
);

let plan;
let emittedConfig;
let orderingRoot;
let topola;
let topolaRegexTextIndex;
let topolaPlainTextIndex;
let d3PlainTextIndex;
let topolaRegexIndex;
let topolaPlainIndex;
let d3PlainIndex;
let exactTopola;
let expectedExactTopola;
let subpathTopola;
let expectedSubpathTopola;
let multiple;
let fooBarRegexIndex;
let fooSubpathRegexIndex;
let fooPlainIndex;
let preserved;
let prefixCaptureIndex;
let styleRegexIndex;
let captureKey;
let captureValue;
let capture;
let captureEntry;

beforeAll(async () => {
  fs.writeFileSync(
    path.join(tempRoot, "tsconfig.json"),
    `${JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }, null, 2)}\n`,
  );

  fs.writeFileSync(path.join(tempRoot, "example.test.ts"), "");
});

test("regex-mapper: unsupported mapper entries are left out of the plan", async () => {
  for (const testCase of refusalCases) {
    fs.writeFileSync(
      path.join(tempRoot, "package.json"),
      `${JSON.stringify(
        {
          name: "regex-mapper-refusal",
          private: true,
          version: "0.0.0",
          type: "module",
          scripts: { test: "jest" },
          devDependencies: {
            jest: "29.7.0",
            typescript: "6.0.3",
          },
          jest: {
            testEnvironment: "node",
            moduleNameMapper: {
              [testCase.key]: testCase.value,
            },
          },
        },
        null,
        2,
      )}\n`,
    );
    let detail;
    try {
      const plan = await planMigration(tempRoot);
      detail = (plan.configGaps ?? []).map(
        (gap) => `${gap.setting}: ${gap.reason}`,
      );
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error);
    }
    const expected = [
      `moduleNameMapper ${JSON.stringify(testCase.key)}: not a plain alias`,
    ];
    assert.deepEqual(
      detail,
      expected,
      `${testCase.name}: expected the entry to be left out, got ${JSON.stringify(detail)}`,
    );
  }
});

test("regex-mapper: regex-mapped bare specifiers do not produce module directory aliases", async () => {
  fs.mkdirSync(path.join(tempRoot, "src", "pkg"), { recursive: true });

  fs.writeFileSync(path.join(tempRoot, "src", "pkg", "d.css"), "");

  fs.writeFileSync(
    path.join(tempRoot, "example.test.ts"),
    'import "pkg/d.css";\n',
  );

  fs.writeFileSync(
    path.join(tempRoot, "package.json"),
    `${JSON.stringify(
      {
        name: "regex-mapper-module-directories",
        private: true,
        version: "0.0.0",
        type: "module",
        scripts: { test: "jest" },
        devDependencies: {
          jest: "29.7.0",
          typescript: "6.0.3",
        },
        jest: {
          testEnvironment: "node",
          moduleDirectories: ["node_modules", "src"],
          moduleNameMapper: {
            "\\.css$": "stub.js",
          },
        },
      },
      null,
      2,
    )}\n`,
  );

  plan = await planMigration(tempRoot);

  await applyDeterministic(tempRoot, plan);

  emittedConfig = fs.readFileSync(
    path.join(tempRoot, "vitest.config.mjs"),
    "utf8",
  );

  assert.ok(
    !emittedConfig.includes('{ find: "pkg"'),
    `regex-mapped bare specifier incorrectly produced a module directory alias:\n${emittedConfig}`,
  );
});

test("regex-mapper: case 3 module-only regex aliases do not import node:path", () => {
  assert.ok(
    !emittedConfig.includes('import path from "node:path";'),
    `module-only regex aliases should not import node:path:\n${emittedConfig}`,
  );
});

test("regex-mapper: case 4 topola subpath regex alias is emitted before the plain alias", async () => {
  orderingRoot = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-regex-mapper-order-")),
  );

  topola = await migrateMapperOrderingRepo(orderingRoot, "topola-shape", {
    "^topola$": "<rootDir>/node_modules/topola/dist/index.js",
    "^topola/(.*)$": "<rootDir>/node_modules/topola/dist/$1/index.js",
    "d3-array": "<rootDir>/node_modules/d3-array/dist/d3-array.js",
  });

  topolaRegexTextIndex = topola.emittedConfig.indexOf("/^topola\\/(.*)$/");

  topolaPlainTextIndex = topola.emittedConfig.indexOf('{ find: "topola"');

  d3PlainTextIndex = topola.emittedConfig.indexOf('{ find: "d3-array"');

  assert.ok(
    topolaRegexTextIndex !== -1 &&
      topolaPlainTextIndex !== -1 &&
      topolaRegexTextIndex < topolaPlainTextIndex,
    `topola subpath regex alias was not emitted before the plain alias:\n${topola.emittedConfig}`,
  );
});

test("regex-mapper: d3-array stays after topola", () => {
  assert.ok(
    topolaPlainTextIndex !== -1 &&
      d3PlainTextIndex !== -1 &&
      topolaPlainTextIndex < d3PlainTextIndex,
    `d3-array did not stay after topola:\n${topola.emittedConfig}`,
  );
});

test("regex-mapper: topola subpath regex alias comes before the plain alias", () => {
  topolaRegexIndex = topola.aliases.findIndex(
    (entry) =>
      entry.find instanceof RegExp &&
      entry.replacement.includes("node_modules/topola/dist/$1/index.js"),
  );

  topolaPlainIndex = topola.aliases.findIndex(
    (entry) => entry.find === "topola",
  );

  d3PlainIndex = topola.aliases.findIndex((entry) => entry.find === "d3-array");

  assert.ok(
    topolaRegexIndex !== -1 &&
      topolaPlainIndex !== -1 &&
      topolaRegexIndex < topolaPlainIndex,
    `topola subpath regex alias is not before the plain alias: ${JSON.stringify(topola.aliases)}`,
  );
});

test("regex-mapper: d3-array comes after topola", () => {
  assert.ok(
    topolaPlainIndex !== -1 &&
      d3PlainIndex !== -1 &&
      topolaPlainIndex < d3PlainIndex,
    `d3-array is not after topola: ${JSON.stringify(topola.aliases)}`,
  );
});

test("regex-mapper: topola resolves to its exact alias target", () => {
  exactTopola = viteAliasResolution(topola.aliases, "topola");

  expectedExactTopola = path.join(
    topola.repo,
    "node_modules/topola/dist/index.js",
  );

  assert.equal(
    exactTopola,
    expectedExactTopola,
    `topola resolved to ${JSON.stringify(exactTopola)}, expected ${JSON.stringify(expectedExactTopola)}`,
  );
});

test("regex-mapper: topola subpath resolves to its regex alias target", () => {
  subpathTopola = viteAliasResolution(topola.aliases, "topola/gedcom");

  expectedSubpathTopola = path.join(
    topola.repo,
    "node_modules/topola/dist/gedcom/index.js",
  );

  assert.equal(
    subpathTopola,
    expectedSubpathTopola,
    `topola/gedcom resolved to ${JSON.stringify(subpathTopola)}, expected ${JSON.stringify(expectedSubpathTopola)}`,
  );
});

test("regex-mapper: foo subpath regex aliases come before the plain alias", async () => {
  multiple = await migrateMapperOrderingRepo(
    orderingRoot,
    "multiple-subpaths",
    {
      "^foo$": "<rootDir>/node_modules/foo/index.js",
      "^foo/bar/(.*)$": "<rootDir>/node_modules/foo/bar/$1/index.js",
      "^foo/(.*)$": "<rootDir>/node_modules/foo/dist/$1/index.js",
    },
  );

  fooBarRegexIndex = multiple.aliases.findIndex(
    (entry) =>
      entry.find instanceof RegExp &&
      entry.replacement.includes("node_modules/foo/bar/$1/index.js"),
  );

  fooSubpathRegexIndex = multiple.aliases.findIndex(
    (entry) =>
      entry.find instanceof RegExp &&
      entry.replacement.includes("node_modules/foo/dist/$1/index.js"),
  );

  fooPlainIndex = multiple.aliases.findIndex((entry) => entry.find === "foo");

  assert.ok(
    fooBarRegexIndex !== -1 &&
      fooSubpathRegexIndex !== -1 &&
      fooPlainIndex !== -1 &&
      fooBarRegexIndex < fooSubpathRegexIndex &&
      fooSubpathRegexIndex < fooPlainIndex,
    `foo subpath regexes are not ordered before the plain alias: ${JSON.stringify(multiple.aliases)}`,
  );
});

test("regex-mapper: case 11 prefix-capture alias order stays unchanged", async () => {
  preserved = await migrateMapperOrderingRepo(
    orderingRoot,
    "prefix-capture-preserved",
    {
      "^@/(.*)$": "<rootDir>/src/$1",
      "\\.(css|less)$": "stub.js",
    },
  );

  prefixCaptureIndex = preserved.aliases.findIndex(
    (entry) => entry.find === "@",
  );

  styleRegexIndex = preserved.aliases.findIndex(
    (entry) => entry.find instanceof RegExp && entry.replacement === "stub.js",
  );

  assert.ok(
    prefixCaptureIndex !== -1 &&
      styleRegexIndex !== -1 &&
      prefixCaptureIndex < styleRegexIndex,
    `prefix-capture alias order changed: ${JSON.stringify(preserved.aliases)}`,
  );
});

test("regex-mapper: capture mapper produces a regex alias", async () => {
  captureKey = "(\\w+)\\.css$";

  captureValue = "<rootDir>/mocks/$1.js";

  capture = await migrateMapperOrderingRepo(
    orderingRoot,
    "capture-group-lazy-prefix",
    {
      [captureKey]: captureValue,
    },
  );

  captureEntry = capture.aliases.find(
    (entry) =>
      entry.find instanceof RegExp && entry.replacement.includes("mocks/$1.js"),
  );

  assert.ok(
    captureEntry !== undefined,
    `capture mapper did not produce a regex alias: ${JSON.stringify(capture.aliases)}`,
  );
});

test("regex-mapper: capture mapper resolves like Jest with a lazy prefix", () => {
  if (captureEntry !== undefined) {
    const actual = viteAliasResolution(capture.aliases, "./button.css");
    const expected = jestResult(
      captureKey,
      captureValue,
      "./button.css",
    ).replace("<rootDir>", capture.repo);
    assert.equal(
      actual,
      expected,
      `capture mapper on ./button.css: generated regex gave ${JSON.stringify(actual)}, Jest mapping gives ${JSON.stringify(expected)}`,
    );
    assert.ok(
      captureEntry.find.source.startsWith("^.*?"),
      `capture mapper regex should use a lazy prefix: ${String(captureEntry.find)}`,
    );
  }
});

afterAll(() => {
  if (orderingRoot) fs.rmSync(orderingRoot, { recursive: true, force: true });
});
