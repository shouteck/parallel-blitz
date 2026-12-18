// Locks the governance instrumentation contract (docs/governance/rule-admission.md):
// tracing only observes, ablation skips exactly the named rule, and every
// registered rule reports once per transform.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { transformTestSourceForCheck } from "../../../dist/engine/index.js";

const registry = JSON.parse(
  readFileSync(new URL("../../../governance/rules.json", import.meta.url)),
);

const source = `import { readFile } from 'fs';

jest.mock('fs');

describe('reader', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  it('fails without a file', () => {
    try {
      readFile('missing', () => {});
      fail('expected a throw');
    } catch (error) {
      expect(error).toBeDefined();
    }
  });
});
`;

test("rule-trace: tracing does not change the output", () => {
  const plain = transformTestSourceForCheck(source, "src/reader.test.ts");
  const events = [];
  const traced = transformTestSourceForCheck(source, "src/reader.test.ts", {
    ruleTrace: (event) => events.push(event),
  });
  assert.equal(traced.out, plain.out);
  assert.deepEqual(traced.blocked, plain.blocked);
  assert.deepEqual(
    events.map((event) => event.rule),
    registry.rules.map((rule) => rule.id),
  );
  const fired = events.filter((event) => event.changed).map((e) => e.rule);
  assert.ok(fired.includes("rewriteGlobalFailCalls"));
  assert.ok(fired.includes("rewriteJestMemberApi"));
  assert.ok(!fired.includes("rewriteDoneCallbacks"));
});

test("rule-trace: disabledRules skips only the named rule", () => {
  const plain = transformTestSourceForCheck(source, "src/reader.test.ts").out;
  const ablated = transformTestSourceForCheck(source, "src/reader.test.ts", {
    disabledRules: new Set(["rewriteGlobalFailCalls"]),
  }).out;
  assert.match(plain, /expect\.fail\('expected a throw'\)/);
  assert.match(ablated, /\n {6}fail\('expected a throw'\)/);
  assert.equal(
    ablated.replace("      fail('expected a throw')", ""),
    plain.replace("      expect.fail('expected a throw')", ""),
  );
});

test("rule-trace: ruleOrder in pipeline order matches the default run", () => {
  const plain = transformTestSourceForCheck(source, "src/reader.test.ts");
  const ordered = transformTestSourceForCheck(source, "src/reader.test.ts", {
    ruleOrder: registry.rules.map((rule) => rule.id),
  });
  assert.equal(ordered.out, plain.out);
  assert.deepEqual(ordered.blocked, plain.blocked);
});

test("rule-trace: ruleOrder runs listed rules first", () => {
  const events = [];
  transformTestSourceForCheck(source, "src/reader.test.ts", {
    ruleOrder: ["rewriteGlobalFailCalls"],
    ruleTrace: (event) => events.push(event.rule),
  });
  assert.equal(events[0], "rewriteGlobalFailCalls");
  assert.equal(events.length, registry.rules.length);
});

const truthy = {
  id: "toBeTruthyToBeTrue",
  transform: (root, { j }) => {
    root
      .find(j.CallExpression, {
        callee: { property: { name: "toBeTruthy" } },
      })
      .forEach((path) => {
        path.node.callee.property.name = "toBe";
        path.node.arguments = [j.booleanLiteral(true)];
      });
  },
};
const truthySource = `it('works', () => {\n  expect(ready).toBeTruthy();\n});\n`;

test("rule-trace: community rules run before reportUnsupported and are traced", () => {
  const events = [];
  const result = transformTestSourceForCheck(truthySource, "src/a.test.ts", {
    communityRules: [truthy],
    ruleTrace: (event) => events.push(event),
  });
  assert.match(result.out, /expect\(ready\)\.toBe\(true\)/);
  const names = events.map((event) => event.rule);
  assert.equal(
    names.indexOf("toBeTruthyToBeTrue") + 1,
    names.indexOf("reportUnsupported"),
  );
  assert.ok(events.find((e) => e.rule === "toBeTruthyToBeTrue").changed);
  const ablated = transformTestSourceForCheck(truthySource, "src/a.test.ts", {
    communityRules: [truthy],
    disabledRules: new Set(["toBeTruthyToBeTrue"]),
  });
  assert.equal(
    ablated.out,
    transformTestSourceForCheck(truthySource, "src/a.test.ts").out,
  );
});

test("rule-trace: a failing community rule blocks the file", () => {
  const result = transformTestSourceForCheck(truthySource, "src/a.test.ts", {
    communityRules: [
      {
        id: "alwaysThrows",
        transform: () => {
          throw new Error("boom");
        },
      },
    ],
  });
  assert.ok(
    result.blocked.some((reason) =>
      reason.includes("community rule alwaysThrows failed: boom"),
    ),
  );
});
