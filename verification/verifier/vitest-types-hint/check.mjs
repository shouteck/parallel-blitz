import assert from "node:assert/strict";
import { test } from "vitest";
import { vitestTypesHint } from "../../../dist/verifier/gate-details.js";

const row = (file, code = 2307) => ({
  file,
  code,
  message: "[tsconfig.json] Cannot find module",
  line: 1,
  column: 1,
});

test("vitest-types-hint: errors only in Vitest's type files get the node10 hint", () => {
  const hint = vitestTypesHint([
    row("node_modules/@vitest/expect/dist/index.d.ts"),
    row("node_modules/vitest/dist/chunks/evaluatedModules.d.ts"),
  ]);
  assert.match(hint ?? "", /node10 module resolution/);
  assert.match(hint ?? "", /"skipLibCheck": true/);
});

test("vitest-types-hint: a hoisted install in a workspace package also gets it", () => {
  assert.notEqual(
    vitestTypesHint([
      row("../../node_modules/@vitest/spy/dist/index.d.ts", 2304),
    ]),
    null,
  );
});

test("vitest-types-hint: an error in the project's own files gets no hint", () => {
  assert.equal(
    vitestTypesHint([
      row("node_modules/@vitest/expect/dist/index.d.ts"),
      row("test/cart.test.ts", 2345),
    ]),
    null,
  );
  assert.equal(vitestTypesHint([row("node_modules/other/index.d.ts")]), null);
  assert.equal(vitestTypesHint([]), null);
});
