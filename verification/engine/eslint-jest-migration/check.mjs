import {
  ESLINT_JEST_RULE_REGISTRY,
  migrateEslintJestFlatConfigForCheck,
  VITEST_ESLINT_PLUGIN_VERSION,
  VITEST_ESLINT_RULE_NAMES,
} from "../../../dist/engine/index.js";
import assert from "node:assert/strict";
import { test } from "vitest";

// Mismatches found while the cases are set up; the last test reports them.
const failures = [];
const fail = (message) => {
  failures.push(message);
};
const assertJsonEqual = (actual, expected, label) => {
  const actualJson = JSON.stringify(actual);
  const expectedJson = JSON.stringify(expected);
  test("eslint-jest-migration: case 1 produces the expected migration behavior", () => {
    assert.ok(
      actualJson === expectedJson,
      `${label}: expected ${expectedJson}, got ${actualJson}`,
    );
  });
};
const assertTextEqual = (actual, expected, label) => {
  if (actual === expected) return;
  let index = 0;
  while (actual[index] === expected[index] && index < actual.length) index += 1;
  fail(
    `${label}: output differs at character ${index}\nactual:\n${actual}\nexpected:\n${expected}`,
  );
};

const file = "eslint.config.mjs";
const jestPresets = {
  "flat/recommended": {
    "jest/expect-expect": "warn",
    "jest/no-alias-methods": "error",
    "jest/no-commented-out-tests": "warn",
    "jest/no-conditional-expect": "error",
    "jest/no-deprecated-functions": "error",
    "jest/no-disabled-tests": "warn",
    "jest/no-done-callback": "error",
    "jest/no-export": "error",
    "jest/no-focused-tests": "error",
    "jest/no-identical-title": "error",
    "jest/no-interpolation-in-snapshots": "error",
    "jest/no-jasmine-globals": "error",
    "jest/no-mocks-import": "error",
    "jest/no-standalone-expect": "error",
    "jest/no-test-prefixes": "error",
    "jest/valid-describe-callback": "error",
    "jest/valid-expect": "error",
    "jest/valid-expect-in-promise": "error",
    "jest/valid-title": "error",
  },
  "flat/style": {
    "jest/prefer-to-be": "error",
    "jest/prefer-to-contain": "error",
    "jest/prefer-to-have-length": "error",
  },
};

const migrate = (source) =>
  migrateEslintJestFlatConfigForCheck({ file, source, jestPresets });

const expectRefusal = (label, source, expected) => {
  let detail = null;
  try {
    migrate(source);
  } catch (error) {
    detail = error instanceof Error ? error.message : String(error);
  }
  test("eslint-jest-migration: case 2 produces the expected migration behavior", () => {
    assert.ok(
      detail === expected,
      `${label}: expected refusal ${JSON.stringify(expected)}, got ${JSON.stringify(detail)}`,
    );
  });
};

try {
  test("eslint-jest-migration: case 3 produces the expected migration behavior", () => {
    assert.ok(
      VITEST_ESLINT_PLUGIN_VERSION === "1.6.27",
      `registry version is ${VITEST_ESLINT_PLUGIN_VERSION}`,
    );
  });
  assertJsonEqual(
    VITEST_ESLINT_RULE_NAMES,
    [...VITEST_ESLINT_RULE_NAMES].sort(),
    "vitest rule registry is sorted",
  );
  test("eslint-jest-migration: case 4 produces the expected migration behavior", () => {
    assert.ok(
      ESLINT_JEST_RULE_REGISTRY.renames["prefer-importing-jest-globals"] ===
        "prefer-importing-vitest-globals" &&
        ESLINT_JEST_RULE_REGISTRY.renames["prefer-jest-mocked"] ===
          "prefer-vi-mocked" &&
        Object.keys(ESLINT_JEST_RULE_REGISTRY.noEquivalent).length === 12,
      "rule registry does not contain the required renames and 12 no-equivalent entries",
    );
  });
  const convertUnitsInput = `// @ts-check

import eslint from '@eslint/js';
import eslintConfigPrettier from 'eslint-config-prettier';
import eslintPluginJest from 'eslint-plugin-jest';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.strict,
  ...tseslint.configs.stylistic,
  eslintPluginPrettierRecommended,
  eslintConfigPrettier,
  eslintPluginJest.configs['flat/recommended'],
  {
    rules: {
      'prettier/prettier': 2,
      // Typescript will warn if an import is unable to be resolved
      'import/no-unresolved': 0,
      'jest/expect-expect': [
        'warn',
        {
          assertFunctionNames: ['expect', 'expectTypeOf'],
        },
      ],
    },
  }
);
`;
  const convertUnitsExpected = `// @ts-check

import eslint from '@eslint/js';
import eslintConfigPrettier from 'eslint-config-prettier';
import vitest from '@vitest/eslint-plugin';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.strict,
  ...tseslint.configs.stylistic,
  eslintPluginPrettierRecommended,
  eslintConfigPrettier,
  { plugins: { vitest }, languageOptions: { globals: vitest.configs.env.languageOptions.globals }, rules: { 'vitest/expect-expect': "warn", 'vitest/no-alias-methods': "error", 'vitest/no-commented-out-tests': "warn", 'vitest/no-conditional-expect': "error", 'vitest/no-disabled-tests': "warn", 'vitest/no-done-callback': "error", 'vitest/no-focused-tests': "error", 'vitest/no-identical-title': "error", 'vitest/no-interpolation-in-snapshots': "error", 'vitest/no-mocks-import': "error", 'vitest/no-standalone-expect': "error", 'vitest/no-test-prefixes': "error", 'vitest/valid-describe-callback': "error", 'vitest/valid-expect': "error", 'vitest/valid-expect-in-promise': "error", 'vitest/valid-title': "error" } },
  {
    rules: {
      'prettier/prettier': 2,
      // Typescript will warn if an import is unable to be resolved
      'import/no-unresolved': 0,
      'vitest/expect-expect': [
        'warn',
        {
          assertFunctionNames: ['expect', 'expectTypeOf'],
        },
      ],
    },
  }
);
`;
  const converted = migrate(convertUnitsInput);
  test("eslint-jest-migration: case 5 produces the expected migration behavior", () => {
    assert.ok(converted !== null, "convert-units config returned null");
  });
  if (converted !== null) {
    assertTextEqual(
      converted.source,
      convertUnitsExpected,
      "convert-units config",
    );
    assertJsonEqual(
      converted.carried,
      [
        "vitest/expect-expect",
        "vitest/no-alias-methods",
        "vitest/no-commented-out-tests",
        "vitest/no-conditional-expect",
        "vitest/no-disabled-tests",
        "vitest/no-done-callback",
        "vitest/no-focused-tests",
        "vitest/no-identical-title",
        "vitest/no-interpolation-in-snapshots",
        "vitest/no-mocks-import",
        "vitest/no-standalone-expect",
        "vitest/no-test-prefixes",
        "vitest/valid-describe-callback",
        "vitest/valid-expect",
        "vitest/valid-expect-in-promise",
        "vitest/valid-title",
      ],
      "convert-units carried rules",
    );
    assertJsonEqual(
      converted.dropped,
      [
        {
          rule: "no-deprecated-functions",
          reason: "checks Jest API deprecations; Vitest has its own API",
        },
        {
          rule: "no-export",
          reason: "no @vitest/eslint-plugin equivalent",
        },
        {
          rule: "no-jasmine-globals",
          reason: "Jasmine globals do not exist in Vitest",
        },
      ],
      "convert-units dropped rules",
    );
    test("eslint-jest-migration: case 6 produces the expected migration behavior", () => {
      assert.ok(
        migrate(converted.source) === null,
        "second migration run did not return null",
      );
    });
  }

  const ravigerInput = `import jest from 'eslint-plugin-jest';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  {
    plugins: { jest, 'react-hooks': reactHooks },
  },
];
`;
  const ravigerExpected = `import vitest from '@vitest/eslint-plugin';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  {
    plugins: { vitest, 'react-hooks': reactHooks },
  },
];
`;
  const raviger = migrate(ravigerInput);
  test("eslint-jest-migration: case 7 produces the expected migration behavior", () => {
    assert.ok(raviger !== null, "raviger shape returned null");
  });
  if (raviger !== null) {
    assertTextEqual(raviger.source, ravigerExpected, "raviger shape");
    assertJsonEqual(raviger.carried, [], "raviger carried rules");
    assertJsonEqual(raviger.dropped, [], "raviger dropped rules");
  }

  const styleInput = `import eslintPluginJest from "eslint-plugin-jest";
export default [
  eslintPluginJest.configs["flat/style"],
];
`;
  const styleExpected = `import vitest from "@vitest/eslint-plugin";
export default [
  { plugins: { vitest }, languageOptions: { globals: vitest.configs.env.languageOptions.globals }, rules: { 'vitest/prefer-to-be': "error", 'vitest/prefer-to-contain': "error", 'vitest/prefer-to-have-length': "error" } },
];
`;
  const style = migrate(styleInput);
  test("eslint-jest-migration: case 8 produces the expected migration behavior", () => {
    assert.ok(style !== null, "flat/style migration returned null");
  });
  if (style !== null) {
    assertTextEqual(style.source, styleExpected, "flat/style migration");
  }

  const requireInput = `const eslintPluginJest = require('eslint-plugin-jest');
module.exports = [
  eslintPluginJest.configs['flat/style'],
];
`;
  const requireExpected = `const vitest = require('@vitest/eslint-plugin');
module.exports = [
  { plugins: { vitest }, languageOptions: { globals: vitest.configs.env.languageOptions.globals }, rules: { 'vitest/prefer-to-be': "error", 'vitest/prefer-to-contain': "error", 'vitest/prefer-to-have-length': "error" } },
];
`;
  const required = migrate(requireInput);
  test("eslint-jest-migration: case 9 produces the expected migration behavior", () => {
    assert.ok(required !== null, "require migration returned null");
  });
  if (required !== null) {
    assertTextEqual(required.source, requireExpected, "require migration");
  }

  const explicitPluginInput = `import eslintPluginJest from 'eslint-plugin-jest';
export default { plugins: { jest: eslintPluginJest } };
`;
  const explicitPluginExpected = `import vitest from '@vitest/eslint-plugin';
export default { plugins: { vitest: vitest } };
`;
  const explicitPlugin = migrate(explicitPluginInput);
  test("eslint-jest-migration: case 10 produces the expected migration behavior", () => {
    assert.ok(
      explicitPlugin !== null,
      "explicit jest plugin property returned null",
    );
  });
  if (explicitPlugin !== null) {
    assertTextEqual(
      explicitPlugin.source,
      explicitPluginExpected,
      "explicit jest plugin property",
    );
  }

  const settingsInput = `import eslintPluginJest from 'eslint-plugin-jest';
export default [
  eslintPluginJest.configs['flat/style'],
  {
    settings: {
      jest: { version: 29 },
      // keep this comment
      react: { version: 'detect' },
    },
  },
];
`;
  const settingsExpected = `import vitest from '@vitest/eslint-plugin';
export default [
  { plugins: { vitest }, languageOptions: { globals: vitest.configs.env.languageOptions.globals }, rules: { 'vitest/prefer-to-be': "error", 'vitest/prefer-to-contain': "error", 'vitest/prefer-to-have-length': "error" } },
  {
    settings: {
      // keep this comment
      react: { version: 'detect' },
    },
  },
];
`;
  const settings = migrate(settingsInput);
  test("eslint-jest-migration: case 11 produces the expected migration behavior", () => {
    assert.ok(settings !== null, "settings migration returned null");
  });
  if (settings !== null) {
    assertTextEqual(settings.source, settingsExpected, "settings migration");
  }

  const emptySettingsInput = `import eslintPluginJest from 'eslint-plugin-jest';
export default [
  eslintPluginJest.configs['flat/style'],
  { settings: { jest: { version: 29 } }, rules: {} },
];
`;
  const emptySettingsExpected = `import vitest from '@vitest/eslint-plugin';
export default [
  { plugins: { vitest }, languageOptions: { globals: vitest.configs.env.languageOptions.globals }, rules: { 'vitest/prefer-to-be': "error", 'vitest/prefer-to-contain': "error", 'vitest/prefer-to-have-length': "error" } },
  { rules: {} },
];
`;
  const emptySettings = migrate(emptySettingsInput);
  test("eslint-jest-migration: case 12 produces the expected migration behavior", () => {
    assert.ok(emptySettings !== null, "empty settings migration returned null");
  });
  if (emptySettings !== null) {
    assertTextEqual(
      emptySettings.source,
      emptySettingsExpected,
      "empty settings migration",
    );
  }

  expectRefusal(
    "J.rules use",
    `import eslintPluginJest from 'eslint-plugin-jest';
console.log(eslintPluginJest.rules);
`,
    `${file}: unsupported use of eslint-plugin-jest`,
  );
  expectRefusal(
    "spread preset use",
    `import eslintPluginJest from 'eslint-plugin-jest';
export default [{ ...eslintPluginJest.configs['flat/recommended'] }];
`,
    `${file}: unsupported use of eslint-plugin-jest`,
  );
  expectRefusal(
    "explicit no-equivalent rule",
    `import eslintPluginJest from 'eslint-plugin-jest';
export default [
  eslintPluginJest.configs['flat/style'],
  { rules: { 'jest/no-export': 'error' } },
];
`,
    `${file}: jest/no-export has no @vitest/eslint-plugin equivalent`,
  );
  expectRefusal(
    "unsupported settings.jest key",
    `import eslintPluginJest from 'eslint-plugin-jest';
export default [
  eslintPluginJest.configs['flat/style'],
  { settings: { jest: { globalAliases: {} } } },
];
`,
    `${file}: settings.jest.globalAliases has no Vitest equivalent`,
  );
  expectRefusal(
    "existing vitest binding",
    `import vitest from '@vitest/eslint-plugin';
import eslintPluginJest from 'eslint-plugin-jest';
export default [eslintPluginJest.configs['flat/style']];
`,
    `${file}: an identifier named vitest is already bound`,
  );
  expectRefusal(
    "template rule key",
    "import eslintPluginJest from 'eslint-plugin-jest';\nexport default [\n  { plugins: { jest: eslintPluginJest }, rules: { [`jest/valid-title`]: 'error' } },\n];\n",
    `${file}: template rule key jest/valid-title is not supported`,
  );
  test("eslint-jest-migration: case 13 produces the expected migration behavior", () => {
    assert.ok(
      migrate(`import vitest from '@vitest/eslint-plugin';
export default [];
`) === null,
      "config without eslint-plugin-jest did not return null",
    );
  });
} catch (error) {
  fail(error instanceof Error ? (error.stack ?? error.message) : String(error));
}

test("eslint-jest-migration: every text comparison matches", () => {
  assert.deepEqual(failures, []);
});
