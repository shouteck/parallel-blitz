// A project in a subfolder of a repository with no root package.json is not
// a workspace package. The CLI must refuse it with a reason (exit 3, a JSON
// report on stdout), not crash with a raw ENOENT (exit 4, nothing on stdout).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, test } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.resolve(here, "../../../dist/cli/index.js");

function write(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}
function git(cwd, args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  }
}

let base;
let result;
beforeAll(() => {
  base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "pb-subfolder-no-root-")),
  );
  write(
    path.join(base, "docs/package.json"),
    '{ "name": "docs", "devDependencies": { "jest": "^29.7.0" } }\n',
  );
  write(path.join(base, "docs/package-lock.json"), "{}\n");
  write(path.join(base, "docs/a.test.js"), "test('a', () => {});\n");
  git(base, ["init", "-q"]);
  git(base, ["add", "-A"]);
  git(base, [
    "-c",
    "user.name=check",
    "-c",
    "user.email=check@example.invalid",
    "commit",
    "-qm",
    "fixture",
  ]);
  result = spawnSync(process.execPath, [cli, "docs", "--json"], {
    cwd: base,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: os.tmpdir() },
  });
});
afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

test("subfolder-without-root-manifest: refused with exit 3, not an error", () => {
  assert.equal(result.status, 3, `stderr: ${result.stderr}`);
});

test("subfolder-without-root-manifest: the reason names the missing root package.json", () => {
  assert.doesNotMatch(result.stderr, /ENOENT/);
  assert.match(
    result.stderr,
    /^refused \[out-of-scope\]: docs is not in a workspace: the repository root has no package\.json/,
  );
});

test("subfolder-without-root-manifest: --json still prints a refused report", () => {
  assert.equal(JSON.parse(result.stdout).outcome, "refused");
});
