import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "node_modules/**",
      "action/index.js",
      "verification/fixtures/**",
      "verification/**/fixtures/**",
      "verification/release/known-bad/**",
    ],
  },
  {
    // Scripts and black-box checks: plain Node ESM, linted without type info.
    files: ["**/*.mjs", "action/*.js", "eslint.config.js"],
    plugins: { "@typescript-eslint": tseslint.plugin },
    languageOptions: { parser: tseslint.parser, sourceType: "module" },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", caughtErrors: "none" },
      ],
      eqeqeq: ["error", "smart"],
      "no-var": "error",
      "prefer-const": "error",
      "no-debugger": "error",
      "no-dupe-keys": "error",
      "no-unreachable": "error",
    },
  },
  {
    files: ["src/**/*.ts"],
    extends: [...tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ["src/**/*.ts"],
    ignores: ["src/security/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "TSAsExpression[typeAnnotation.typeName.name='Payload']",
          message:
            "Payload values may be constructed only inside src/security.",
        },
        {
          selector: "TSTypeAssertion[typeAnnotation.typeName.name='Payload']",
          message:
            "Payload values may be constructed only inside src/security.",
        },
      ],
    },
  },
);
