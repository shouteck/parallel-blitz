import assert from "node:assert/strict";
import { test, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeExec } from "../../../dist/runner/exec.js";
import { applyStyle, captureStyle } from "../../../dist/runner/style.js";

const plugin = String.raw`const group = (source) => (source.startsWith(".") ? 1 : 0);
const compare = (left, right) => {
  const groupDiff = group(left.source.value) - group(right.source.value);
  if (groupDiff !== 0) return groupDiff;
  return left.source.value < right.source.value
    ? -1
    : left.source.value > right.source.value
      ? 1
      : 0;
};
const expectedGap = (left, right) =>
  group(left.source.value) === group(right.source.value) ? "\n" : "\n\n";
export default {
  rules: {
    order: {
      meta: { type: "layout", fixable: "code", schema: [{ type: "object" }] },
      create(context) {
        return {
          Program(node) {
            const imports = node.body.filter(
              (part) => part.type === "ImportDeclaration",
            );
            if (imports.length < 2) return;
            const desired = [...imports].sort(compare);
            const ordered = imports.every(
              (part, index) => part === desired[index],
            );
            const spaced = imports.every((part, index) => {
              if (index === 0) return true;
              const previous = imports[index - 1];
              return (
                context.sourceCode.text.slice(
                  previous.range[1],
                  part.range[0],
                ) === expectedGap(previous, part)
              );
            });
            if (ordered && spaced) return;
            context.report({
              node: imports[0],
              message: "imports out of order",
              fix(fixer) {
                const text = (ordered ? "" : "\n") + desired
                  .map((part, index) => {
                    const next = desired[index + 1];
                    const gap =
                      next === undefined ? "" : expectedGap(part, next);
                    return context.sourceCode.getText(part) + gap;
                  })
                  .join("");
                return fixer.replaceTextRange(
                  [imports[0].range[0], imports[imports.length - 1].range[1]],
                  text,
                );
              },
            });
          },
        };
      },
    },
  },
};
`;
let root;
let file;
let baseline;
let styled;
let expected;
let actual;
beforeAll(async () => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-style-hoisted-")),
  );
  const packageRoot = path.join(root, "packages", "cli");
  fs.mkdirSync(path.join(packageRoot, "src"), { recursive: true });
  fs.mkdirSync(path.join(root, ".git"));
  fs.mkdirSync(path.join(root, "node_modules"));
  for (const name of ["eslint", "prettier"]) {
    fs.symlinkSync(
      path.resolve("node_modules", name),
      path.join(root, "node_modules", name),
      "dir",
    );
  }
  fs.writeFileSync(path.join(root, "import-order-plugin.mjs"), plugin);
  fs.writeFileSync(
    path.join(root, "eslint.config.mjs"),
    `import importOrder from './import-order-plugin.mjs';\nexport default [{plugins:{import:importOrder},files:['**/*.ts'],rules:{'import/order':['error',{groups:['builtin','external','internal','parent','sibling','index'],'newlines-between':'always',alphabetize:{order:'asc'}}],'no-multiple-empty-lines':['error',{max:1,maxBOF:0}]}}];\n`,
  );
  fs.writeFileSync(
    path.join(packageRoot, "package.json"),
    `${JSON.stringify(
      {
        name: "cli",
        private: true,
        devDependencies: { eslint: "10.15.0", prettier: "3.10.1" },
      },
      null,
      2,
    )}\n`,
  );

  file = "src/example.test.ts";
  const baselineText = `import { jest } from '@jest/globals';\nimport axios from 'axios';\n\nimport { helper } from './helper';\n\ntest('x', () => {});\n`;
  fs.writeFileSync(path.join(packageRoot, file), baselineText);
  const plan = {
    editable: { tests: [file], setup: [], config: [], meta: [] },
  };
  const exec = makeExec();
  const env = { env: {} };
  baseline = await captureStyle(packageRoot, plan, exec, env);

  const migratedText = `import { vi } from 'vitest';\nimport axios from 'axios';\n\nimport { helper } from './helper';\n\ntest('x', () => {});\n`;
  fs.writeFileSync(path.join(packageRoot, file), migratedText);
  styled = await applyStyle({
    repoRoot: packageRoot,
    plan,
    exec,
    env,
    baseline,
    changedFiles: [file],
    stopped: [],
    secretValues: [],
  });
  expected = `import axios from 'axios';\nimport { vi } from 'vitest';\n\nimport { helper } from './helper';\n\ntest('x', () => {});\n`;
  actual = fs.readFileSync(path.join(packageRoot, file), "utf8");
});

afterAll(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

test("style-hoisted-workspace: (a) eslint hoisted to the git root is detected", () => {
  assert.ok(
    baseline.eslintActive,
    "(a) eslint hoisted to the git root was not detected",
  );
});

test("style-hoisted-workspace: (b) prettier hoisted to the git root is detected", () => {
  assert.ok(
    baseline.prettierActive,
    "(b) prettier hoisted to the git root was not detected",
  );
});

test("style-hoisted-workspace: (c) targeted lint fixes produce the expected output", () => {
  assert.equal(
    actual,
    expected,
    `(c) targeted lint fixes produced:\n${actual}`,
  );
});

test("style-hoisted-workspace: (d) the file is not stopped after fixable new lint rules", () => {
  assert.equal(
    styled.stopped.length,
    0,
    `(d) file was stopped after fixable new lint rules: ${JSON.stringify(styled.stopped)}`,
  );
});

test("style-hoisted-workspace: (e) targeted lint fixes are reported as style changes", () => {
  assert.ok(
    styled.byteChanged,
    "(e) targeted lint fixes were not reported as style changes",
  );
});
