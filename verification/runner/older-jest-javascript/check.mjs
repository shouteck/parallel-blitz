// A plain JavaScript project on Jest 28 migrates green: no TypeScript is
// needed, snapshots written in Jest 28's format still match, and the assertion
// counts Jest 28 does not report are not held against the run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, test } from "vitest";
import { migrate } from "../../../dist/runner/index.js";

let base;
let report = null;
let failure = null;

function run(argv, cwd) {
  const result = spawnSync(argv[0], argv.slice(1), {
    cwd,
    encoding: "utf8",
    shell: false,
    timeout: 15 * 60 * 1000,
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${argv.join(" ")} failed:\n${result.stderr}`);
  }
}

function npmCli() {
  const bin = path.dirname(process.execPath);
  const found = [
    path.join(bin, "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(
      path.dirname(bin),
      "lib",
      "node_modules",
      "npm",
      "bin",
      "npm-cli.js",
    ),
  ].find((candidate) => fs.existsSync(candidate));
  if (found === undefined) throw new Error("bundled npm-cli.js was not found");
  return found;
}

function write(root, file, text) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
}

beforeAll(async () => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pb-old-js-")));
  const root = path.join(base, "repo");
  write(
    root,
    "package.json",
    `${JSON.stringify(
      {
        name: "older-jest-javascript",
        private: true,
        version: "0.0.0",
        scripts: { test: "jest" },
        devDependencies: { jest: "28.1.3" },
      },
      null,
      2,
    )}\n`,
  );
  write(root, ".gitignore", "node_modules/\n");
  write(
    root,
    "src/total.js",
    "module.exports = { total: (items) => ({ count: items.length, items }) };\n",
  );
  write(
    root,
    "test/total.test.js",
    `const { total } = require("../src/total");

test("counts items", () => {
  expect(total(["a", "b"]).count).toBe(2);
});

test("matches the old-format snapshot", () => {
  expect(total(["a", "b"])).toMatchSnapshot();
});
`,
  );
  write(
    root,
    "test/__snapshots__/total.test.js.snap",
    `// Jest Snapshot v1, https://goo.gl/fbAQLP

exports[\`matches the old-format snapshot 1\`] = \`
Object {
  "count": 2,
  "items": Array [
    "a",
    "b",
  ],
}
\`;
`,
  );
  run(
    [
      process.execPath,
      npmCli(),
      "install",
      "--package-lock-only",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ],
    root,
  );
  run(["git", "init", "-q"], root);
  run(["git", "add", "-A"], root);
  run(
    [
      "git",
      "-c",
      "user.name=check",
      "-c",
      "user.email=check@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "fixture",
    ],
    root,
  );
  try {
    report = await migrate({ repoRoot: root, publish: { kind: "none" } });
  } catch (error) {
    failure = error;
  }
});

afterAll(() => {
  if (base) fs.rmSync(base, { recursive: true, force: true });
});

const gate = (name) => report?.gates.find((row) => row.gate === name);

test("older-jest-javascript: the run is green", () => {
  assert.equal(failure, null, String(failure));
  assert.equal(report?.outcome, "green", JSON.stringify(report?.gates));
});

test("older-jest-javascript: the typecheck gate has nothing to check", () => {
  assert.equal(
    gate("typecheck-ratchet")?.detail,
    "no tsconfig in this project; nothing to typecheck",
  );
});

test("older-jest-javascript: assertion counts Jest 28 does not report are not compared", () => {
  assert.match(gate("assertion-signature")?.detail ?? "", /not compared/);
});

test("older-jest-javascript: the Jest 28 snapshot still matches", () => {
  assert.equal(gate("snapshots")?.pass, true, gate("snapshots")?.detail);
});

test("older-jest-javascript: the report says Jest 28 is older than the tuned versions", () => {
  assert.ok(
    report?.notices.some((notice) => notice.startsWith("Jest 28 is older")),
    JSON.stringify(report?.notices),
  );
});
