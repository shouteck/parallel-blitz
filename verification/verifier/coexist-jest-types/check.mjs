// Coexist mode keeps the secondary Jest suite's compiler types; the ratchet
// must reject only new diagnostics there while still rejecting Jest types in
// a full migration.
import assert from "node:assert/strict";
import { test, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkGates } from "../../../dist/verifier/index.js";

const work = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "pb-coexist-jest-types-")),
);

afterAll(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

const tsconfig = `${JSON.stringify(
  { compilerOptions: { types: ["node", "jest"] } },
  null,
  2,
)}\n`;

function execWithTypecheck(diagnostics) {
  return {
    run: async (req) => {
      if (req.argv[0] === "git" && req.argv.includes("ls-files")) {
        return {
          code: 0,
          stdout: "tsconfig.json\0",
          stderr: "",
          timedOut: false,
        };
      }
      if (req.argv[0] === "git" && req.argv.includes("rev-parse")) {
        return { code: 0, stdout: "", stderr: "", timedOut: false };
      }
      if (req.argv[0] === "git" && req.argv.includes("show")) {
        return { code: 0, stdout: tsconfig, stderr: "", timedOut: false };
      }
      if (String(req.argv[1]).endsWith("typecheck-probe.cjs")) {
        fs.writeFileSync(
          req.argv[2],
          JSON.stringify({
            ok: true,
            diagnostics,
            jestTypesConfigs: ["tsconfig.json"],
          }),
        );
        return { code: 0, stdout: "", stderr: "", timedOut: false };
      }
      if (String(req.argv[1]).endsWith("tsconfig-compare-probe.cjs")) {
        fs.writeFileSync(
          req.argv[3],
          JSON.stringify({ ok: true, problems: [] }),
        );
        return { code: 0, stdout: "", stderr: "", timedOut: false };
      }
      return {
        code: 1,
        stdout: "",
        stderr: `unexpected command: ${req.argv.join(" ")}`,
        timedOut: false,
      };
    },
  };
}

function planWithCoexist(coexist) {
  return {
    testCommand: { env: {}, jestArgs: [], coverage: false },
    editable: { tests: [], setup: [], snapshots: [], config: [], meta: [] },
    ...(coexist
      ? {
          jestCoexist: {
            secondaryScript: "test:e2e",
            secondaryCommand: "jest --config e2e/jest.config.js",
            secondaryConfig: "e2e/jest.config.js",
            primaryConfig: "jest.config.js",
          },
        }
      : {}),
  };
}

async function typecheckGate({ coexist, diagnostics = [] }) {
  const repoRoot = path.join(work, coexist ? "coexist" : "full");
  fs.mkdirSync(repoRoot, { recursive: true });
  fs.writeFileSync(path.join(repoRoot, "tsconfig.json"), tsconfig);
  const gates = await checkGates({
    repoRoot,
    baseline: { tests: new Map(), tsDiagnostics: [], runtimesMs: [] },
    vitest: {
      exitCode: 0,
      tests: new Map(),
      failingFiles: [],
      outputByFile: new Map(),
    },
    plan: planWithCoexist(coexist),
    changedFiles: [],
    agentWrites: [],
    exec: execWithTypecheck(diagnostics),
    env: { env: {} },
  });
  return gates.find((gate) => gate.gate === "typecheck-ratchet");
}

test("coexist-jest-types: coexist keeps Jest types in tsconfig", async () => {
  const gate = await typecheckGate({ coexist: true });
  assert.equal(
    gate?.pass,
    true,
    `coexist typecheck gate failed: ${JSON.stringify(gate)}`,
  );
});

test("coexist-jest-types: full migration still rejects Jest types", async () => {
  const gate = await typecheckGate({ coexist: false });
  assert.equal(gate?.pass, false);
  assert.match(
    gate?.detail ?? "",
    /tsconfig\.json: compilerOptions\.types still includes Jest types/,
  );
});

test("coexist-jest-types: coexist still rejects a new diagnostic", async () => {
  const gate = await typecheckGate({
    coexist: true,
    diagnostics: [
      {
        file: "src/example.test.ts",
        code: 2554,
        message: "Expected 1 arguments, but got 0.",
        line: null,
        column: null,
      },
    ],
  });
  assert.equal(gate?.pass, false);
  assert.match(gate?.detail ?? "", /TS2554/);
});
