import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import {
  addVitestConfigIgnoreToEslintFlatConfig,
  eslintConfigNeedsVitestConfigIgnore,
} from "../../../dist/engine/index.js";

const expressLrsEslint = `export default tseslint.config(
  { ignores: ['eslint.config.mjs'] },
  { languageOptions: { parserOptions: { projectService: true } } },
);
`;
const multilineEslint = `export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'eslint.config.mjs',
    ],
  },
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
      },
    },
  },
);
`;
const alreadyIgnoredCases = [
  ["exact vitest.config.mjs", "vitest.config.mjs"],
  ["*.mjs", "*.mjs"],
  ["**/*.mjs", "**/*.mjs"],
];
const negativeCases = [
  [
    "without projectService",
    "export default [{ ignores: ['eslint.config.mjs'] }];",
  ],
  [
    "projectService false",
    "export default [{ ignores: ['eslint.config.mjs'] }, { languageOptions: { parserOptions: { projectService: false } } }];",
  ],
  [
    "no global ignores object",
    "export default [{ files: ['**/*.ts'], ignores: ['eslint.config.mjs'] }, { languageOptions: { parserOptions: { projectService: true } } }];",
  ],
  ["unparseable config", "export default [{ ignores: [;"],
];
let expressLrsIgnoreAdded;
let expressNeedsAfter;
let expressSecondInsert;
let multilineIgnoreAdded;
let doubleQuoted;
let alreadyIgnored;
let negatives;

beforeAll(() => {
  expressLrsIgnoreAdded =
    addVitestConfigIgnoreToEslintFlatConfig(expressLrsEslint);
  expressNeedsAfter =
    expressLrsIgnoreAdded !== null &&
    eslintConfigNeedsVitestConfigIgnore(expressLrsIgnoreAdded);
  expressSecondInsert =
    expressLrsIgnoreAdded === null
      ? undefined
      : addVitestConfigIgnoreToEslintFlatConfig(expressLrsIgnoreAdded);
  multilineIgnoreAdded =
    addVitestConfigIgnoreToEslintFlatConfig(multilineEslint);
  doubleQuoted = addVitestConfigIgnoreToEslintFlatConfig(
    'export default [{ ignores: ["eslint.config.mjs"] }, { languageOptions: { parserOptions: { projectService: true } } }];',
  );
  alreadyIgnored = alreadyIgnoredCases.map(([label, ignored]) => {
    const source = `export default [{ ignores: ['${ignored}'] }, { languageOptions: { parserOptions: { projectService: true } } }];`;
    return [
      label,
      eslintConfigNeedsVitestConfigIgnore(source),
      addVitestConfigIgnoreToEslintFlatConfig(source),
    ];
  });
  negatives = negativeCases.map(([label, source]) => [
    label,
    eslintConfigNeedsVitestConfigIgnore(source),
    addVitestConfigIgnoreToEslintFlatConfig(source),
  ]);
});

test("eslint-projectservice-ignore: ExpressLRS-style config is detected", () => {
  assert.ok(
    eslintConfigNeedsVitestConfigIgnore(expressLrsEslint),
    "ExpressLRS-style ESLint config was not detected",
  );
});

test("eslint-projectservice-ignore: insertion matches the existing quote style", () => {
  assert.ok(
    expressLrsIgnoreAdded?.includes(
      "'eslint.config.mjs', 'vitest.config.mjs'",
    ) === true,
    `ExpressLRS-style ignore insertion did not match quote style:\n${expressLrsIgnoreAdded}`,
  );
});

test("eslint-projectservice-ignore: rewritten config no longer needs the ignore", () => {
  assert.equal(
    expressNeedsAfter,
    false,
    "rewritten ExpressLRS-style ESLint config still needs the ignore",
  );
});

test("eslint-projectservice-ignore: insertion is idempotent", () => {
  assert.equal(
    expressSecondInsert,
    null,
    "ExpressLRS-style ESLint insertion is not idempotent",
  );
});

test("eslint-projectservice-ignore: multiline insertion preserves indentation and trailing commas", () => {
  assert.ok(
    multilineIgnoreAdded?.includes(
      "      'eslint.config.mjs',\n      'vitest.config.mjs',\n",
    ) === true,
    `multiline ignore insertion did not preserve indentation and trailing-comma style:\n${multilineIgnoreAdded}`,
  );
});

test("eslint-projectservice-ignore: double-quoted arrays keep their quote style", () => {
  assert.ok(
    doubleQuoted?.includes('"vitest.config.mjs"') === true &&
      !doubleQuoted.includes("'vitest.config.mjs'"),
    `double-quoted ignore array did not keep its quote style:\n${doubleQuoted}`,
  );
});

test("eslint-projectservice-ignore: existing Vitest ignores already satisfy the helper", () => {
  for (const [label, needs, inserted] of alreadyIgnored) {
    assert.ok(
      !needs && inserted === null,
      `${label} ignore should already satisfy the helper`,
    );
  }
});

test("eslint-projectservice-ignore: configs outside the projectService shape are not rewritten", () => {
  for (const [label, needs, inserted] of negatives) {
    assert.ok(
      !needs && inserted === null,
      `${label} ESLint config should not be rewritten`,
    );
  }
});
