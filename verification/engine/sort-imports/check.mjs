import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { transformTestSourceForCheck } from "../../../dist/engine/index.js";
import {
  repoAllowsExplicitAny,
  repoEnablesDefaultSortImports,
} from "../../../dist/engine/internal/sort-imports.js";

function importLines(out) {
  return out.split("\n").filter((line) => line.startsWith("import "));
}
function importInfo(line) {
  if (/^import\s*["']/.test(line))
    return { group: 0, name: undefined, members: [] };
  if (/^import\s+\*/.test(line))
    return { group: 1, name: undefined, members: [] };
  let spec = line.replace(/^import\s+/, "").replace(/\s+from\s+.*$/, "");
  if (spec.startsWith("type ")) spec = spec.slice(5);
  const brace = /{([^}]*)}/.exec(spec)?.[1];
  const members =
    brace === undefined
      ? []
      : brace
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean)
          .map((x) => x.split(/\s+as\s+/).pop())
          .map((x) => (x.startsWith("type ") ? x.slice(5) : x));
  const beforeBrace = spec.split("{")[0].replace(/,/g, "").trim();
  const count = members.length + (beforeBrace === "" ? 0 : 1);
  const name = beforeBrace === "" ? members[0] : beforeBrace;
  return { group: count === 1 ? 3 : 2, name, members };
}
function assertRuleValid(out, label) {
  const imports = importLines(out).map(importInfo);
  for (let index = 0; index < imports.length; index += 1) {
    const current = imports[index];
    for (let member = 1; member < current.members.length; member += 1) {
      assert.ok(
        current.members[member] >= current.members[member - 1],
        `${label}: unsorted members in ${importLines(out)[index]}`,
      );
    }
    if (index === 0) continue;
    const previous = imports[index - 1];
    assert.ok(
      current.group >= previous.group,
      `${label}: import group order violation at ${importLines(out)[index]}`,
    );
    if (
      current.group === previous.group &&
      current.name !== undefined &&
      previous.name !== undefined
    ) {
      assert.ok(
        current.name >= previous.name,
        `${label}: import name order violation at ${importLines(out)[index]}`,
      );
    }
  }
}
function assertImportOrder(out, expected, label) {
  const actual = importLines(out);
  assert.equal(
    actual.length,
    expected.length,
    `${label}: expected imports ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );
  for (let index = 0; index < expected.length; index += 1) {
    assert.equal(
      actual[index],
      expected[index],
      `${label}: import ${index} expected ${expected[index]}, got ${actual[index]}; all ${JSON.stringify(actual)}`,
    );
  }
}

const activeInput = `import { ALWAYS_ACTIVE_HOURS, isActive } from "./activeHours";

test("x", () => {
  expect(isActive()).toBe(true);
});
`;
const settingsInput = `import Settings, { SETTINGS_DEFAULTS } from "./settings";

let mock: jest.Mock;
beforeEach(() => {
  vi.fn();
});
test("x", () => {
  expect(Settings).toBe(SETTINGS_DEFAULTS);
});
`;

let active;
let settings;
let unsorted;
let activeDefault;
let settingsDefault;
let license;
let tempRoot;
let outside;
let bounded;
let shaped;
let shapedPackage;
let legacyEslint;
let pluginPackage;

beforeAll(async () => {
  active = transformTestSourceForCheck(activeInput, "activeHours.test.ts", {
    sortImports: true,
  }).out;
});

test("sort-imports: case 1 matches the expected migration behavior", () => {
  assertImportOrder(
    active,
    [
      'import { ALWAYS_ACTIVE_HOURS, isActive } from "./activeHours";',
      'import { expect, test } from "vitest";',
    ],
    "activeHours placement",
  );
});

test("sort-imports: case 2 matches the expected migration behavior", () => {
  assertRuleValid(active, "activeHours");
});

test("sort-imports: case 3 matches the expected migration behavior", () => {
  settings = transformTestSourceForCheck(settingsInput, "settings.test.ts", {
    sortImports: true,
  }).out;

  assertImportOrder(
    settings,
    [
      'import { type Mock, beforeEach, expect, test, vi } from "vitest";',
      'import Settings, { SETTINGS_DEFAULTS } from "./settings";',
    ],
    "settings placement",
  );
});

test("sort-imports: case 4 matches the expected migration behavior", () => {
  assertRuleValid(settings, "settings");
});

test('sort-imports: case 5 import { expect, test } from "vitest"', () => {
  unsorted = transformTestSourceForCheck(
    `import { z } from "./z";
import { A } from "./a";

test("x", () => {
  expect(z).toBe(A);
});
`,
    "unsorted.test.ts",
    { sortImports: true },
  ).out;

  assert.equal(
    importLines(unsorted)[0],
    'import { expect, test } from "vitest";',
    `unsorted input: vitest import is not first:\n${unsorted}`,
  );
});

test('sort-imports: case 6 import { expect, test } from "vitest"', () => {
  activeDefault = transformTestSourceForCheck(
    activeInput,
    "activeHours.test.ts",
  ).out;

  assert.equal(
    importLines(activeDefault)[0],
    'import { expect, test } from "vitest";',
    `without option activeHours import is not first:\n${activeDefault}`,
  );
});

test('sort-imports: case 7 import { type Mock, beforeEach, expect, test, vi } from "vitest"', () => {
  settingsDefault = transformTestSourceForCheck(
    settingsInput,
    "settings.test.ts",
  ).out;

  assert.equal(
    importLines(settingsDefault)[0],
    'import { type Mock, beforeEach, expect, test, vi } from "vitest";',
    `without option settings import is not first:\n${settingsDefault}`,
  );
});

test("sort-imports: license header stays first", () => {
  license = transformTestSourceForCheck(
    `// license
${activeInput}`,
    "license.test.ts",
    { sortImports: true },
  ).out;

  assert.ok(
    license.startsWith("// license\nimport { ALWAYS_ACTIVE_HOURS"),
    `license header did not stay first:\n${license}`,
  );
});

test("sort-imports: case 9 matches the expected migration behavior", () => {
  assertRuleValid(license, "license header");
});

test("sort-imports: case 10 true", async () => {
  tempRoot = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-sort-imports-")),
  );

  fs.writeFileSync(
    path.join(tempRoot, ".eslintrc.js"),
    'module.exports = { rules: { "sort-imports": "error" } };\n',
  );

  assert.equal(
    await repoEnablesDefaultSortImports(tempRoot),
    true,
    "sort-imports error config was not detected",
  );
});

test("sort-imports: case 11 false", async () => {
  fs.writeFileSync(
    path.join(tempRoot, ".eslintrc.js"),
    'module.exports = { rules: { "sort-imports": ["error", { ignoreCase: true }] } };\n',
  );

  assert.equal(
    await repoEnablesDefaultSortImports(tempRoot),
    false,
    "sort-imports options array was incorrectly detected",
  );
});

test("sort-imports: case 12 false", async () => {
  fs.writeFileSync(
    path.join(tempRoot, ".eslintrc.js"),
    'module.exports = { rules: { "sort-imports": "off" } };\n',
  );

  assert.equal(
    await repoEnablesDefaultSortImports(tempRoot),
    false,
    "sort-imports off was incorrectly detected",
  );
});

test("sort-imports: case 13 false", async () => {
  fs.rmSync(path.join(tempRoot, ".eslintrc.js"));

  assert.equal(
    await repoEnablesDefaultSortImports(tempRoot),
    false,
    "missing config was incorrectly detected",
  );
});

test("sort-imports: case 14 false", async () => {
  assert.equal(
    await repoAllowsExplicitAny(tempRoot),
    false,
    "missing config allowed explicit any",
  );
});

test("sort-imports: case 15 true", async () => {
  fs.writeFileSync(
    path.join(tempRoot, "biome.json"),
    '{ "linter": { "rules": { "suspicious": { "noExplicitAny": "off" } } } }\n',
  );

  assert.equal(
    await repoAllowsExplicitAny(tempRoot),
    true,
    "biome noExplicitAny off was not detected",
  );
});

test("sort-imports: case 16 true", async () => {
  fs.writeFileSync(
    path.join(tempRoot, "biome.json"),
    '{ "linter": { "rules": { "suspicious": { "noExplicitAny": { "level": "warn" } } } } }\n',
  );

  assert.equal(
    await repoAllowsExplicitAny(tempRoot),
    true,
    "biome noExplicitAny warn was not detected",
  );
});

test("sort-imports: case 17 false", async () => {
  fs.writeFileSync(
    path.join(tempRoot, "biome.json"),
    '{ "linter": { "rules": { "suspicious": {} } } }\n',
  );

  assert.equal(
    await repoAllowsExplicitAny(tempRoot),
    false,
    "biome without noExplicitAny was incorrectly detected",
  );
});

test("sort-imports: case 18 true", async () => {
  fs.rmSync(path.join(tempRoot, "biome.json"));

  fs.writeFileSync(
    path.join(tempRoot, ".eslintrc.js"),
    'module.exports = { rules: { "@typescript-eslint/no-explicit-any": "off" } };\n',
  );

  assert.equal(
    await repoAllowsExplicitAny(tempRoot),
    true,
    "eslint no-explicit-any off was not detected",
  );
});

test("sort-imports: case 19 false", async () => {
  fs.writeFileSync(
    path.join(tempRoot, ".eslintrc.js"),
    'module.exports = { rules: { "@typescript-eslint/no-explicit-any": "error" } };\n',
  );

  assert.equal(
    await repoAllowsExplicitAny(tempRoot),
    false,
    "eslint no-explicit-any error was incorrectly detected",
  );
});

test("sort-imports: case 20 true", async () => {
  fs.rmSync(path.join(tempRoot, ".eslintrc.js"));

  fs.writeFileSync(
    path.join(tempRoot, "pnpm-workspace.yaml"),
    "packages:\n  - packages/*\n",
  );

  fs.mkdirSync(path.join(tempRoot, "packages/a"), { recursive: true });

  fs.writeFileSync(
    path.join(tempRoot, "biome.json"),
    '{ "linter": { "rules": { "suspicious": { "noExplicitAny": "off" } } } }\n',
  );

  assert.equal(
    await repoAllowsExplicitAny(path.join(tempRoot, "packages/a")),
    true,
    "workspace root biome config was not found from a package",
  );
});

test("sort-imports: case 21 false", async () => {
  fs.writeFileSync(
    path.join(tempRoot, "packages/a/biome.json"),
    '{ "linter": { "rules": { "suspicious": {} } } }\n',
  );

  assert.equal(
    await repoAllowsExplicitAny(path.join(tempRoot, "packages/a")),
    false,
    "nearest package biome config did not win",
  );
});

test("sort-imports: case 22 true", async () => {
  fs.rmSync(path.join(tempRoot, "packages/a/biome.json"));

  fs.rmSync(path.join(tempRoot, "biome.json"));

  fs.writeFileSync(
    path.join(tempRoot, ".eslintrc.json"),
    '{ "rules": { "sort-imports": "error" } }\n',
  );

  assert.equal(
    await repoEnablesDefaultSortImports(path.join(tempRoot, "packages/a")),
    true,
    "workspace root eslint config was not found from a package",
  );
});

test("sort-imports: case 23 false", async () => {
  fs.rmSync(path.join(tempRoot, ".eslintrc.json"));

  outside = path.join(tempRoot, "outside-boundary");

  bounded = path.join(outside, "repo");

  fs.mkdirSync(path.join(bounded, "packages/a"), { recursive: true });

  fs.writeFileSync(
    path.join(outside, "biome.json"),
    '{ "linter": { "rules": { "suspicious": { "noExplicitAny": "off" } } } }\n',
  );

  fs.mkdirSync(path.join(bounded, ".git"));

  assert.equal(
    await repoAllowsExplicitAny(path.join(bounded, "packages/a")),
    false,
    "lint config above the repository boundary was read",
  );
});

test("sort-imports: case 24 true", async () => {
  shaped = path.join(tempRoot, "usertour-shape");

  shapedPackage = path.join(shaped, "packages/a");

  fs.mkdirSync(shapedPackage, { recursive: true });

  fs.writeFileSync(
    path.join(shaped, "pnpm-workspace.yaml"),
    "packages:\n  - packages/*\n",
  );

  fs.writeFileSync(
    path.join(shaped, "biome.json"),
    '{ "linter": { "rules": { "suspicious": { "noExplicitAny": "off" } } } }\n',
  );

  legacyEslint = `module.exports = {
  env: { es2020: true },
  extends: ['eslint:recommended', 'plugin:@typescript-eslint/recommended'],
  parser: '@typescript-eslint/parser',
  parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  plugins: [],
  rules: {},
};
`;

  fs.writeFileSync(path.join(shapedPackage, ".eslintrc.cjs"), legacyEslint);

  pluginPackage = path.join(
    shapedPackage,
    "node_modules/@typescript-eslint/eslint-plugin/package.json",
  );

  fs.mkdirSync(path.dirname(pluginPackage), { recursive: true });

  fs.writeFileSync(pluginPackage, '{"version":"5.62.0"}\n');

  assert.equal(
    await repoAllowsExplicitAny(shapedPackage),
    true,
    "biome off plus typescript-eslint v5 recommended was not allowed",
  );
});

test("sort-imports: case 25 false", async () => {
  fs.writeFileSync(pluginPackage, '{"version":"6.0.0"}\n');

  assert.equal(
    await repoAllowsExplicitAny(shapedPackage),
    false,
    "typescript-eslint v6 recommended was incorrectly allowed",
  );
});

test("sort-imports: case 26 false", async () => {
  fs.writeFileSync(pluginPackage, '{"version":"5.62.0"}\n');

  fs.writeFileSync(
    path.join(shaped, "biome.json"),
    '{ "linter": { "rules": { "suspicious": {} } } }\n',
  );

  assert.equal(
    await repoAllowsExplicitAny(shapedPackage),
    false,
    "root biome without noExplicitAny was incorrectly allowed",
  );
});

test("sort-imports: case 27 false", async () => {
  fs.writeFileSync(
    path.join(shaped, "biome.json"),
    '{ "linter": { "rules": { "suspicious": { "noExplicitAny": "off" } } } }\n',
  );

  fs.writeFileSync(
    path.join(shapedPackage, ".eslintrc.cjs"),
    'module.exports = { rules: { "@typescript-eslint/no-explicit-any": "error" } };\n',
  );

  assert.equal(
    await repoAllowsExplicitAny(shapedPackage),
    false,
    "explicit eslint error was incorrectly allowed",
  );
});

test("sort-imports: case 28 false", async () => {
  fs.writeFileSync(
    path.join(shapedPackage, ".eslintrc.cjs"),
    'module.exports = { extends: ["plugin:@typescript-eslint/strict"] };\n',
  );

  assert.equal(
    await repoAllowsExplicitAny(shapedPackage),
    false,
    "typescript-eslint strict was incorrectly allowed",
  );
});

afterAll(() => {
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});
