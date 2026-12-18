import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ts = createRequire(import.meta.url)("typescript");
const [, , command, jestTree, vitestTree, ...rest] = process.argv;

function failUsage(message) {
  console.error(message);
  process.exit(2);
}

function sameArray(left, right) {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function normalizeFile(name, root) {
  const relative = path.isAbsolute(name) ? path.relative(root, name) : name;
  return relative.split(path.sep).join("/");
}

function testFile(identity) {
  const end = identity.indexOf(" > ");
  return end === -1 ? identity : identity.slice(0, end);
}

function normalizeTestIdentity(text) {
  return text
    .replace(/\s+/g, " ")
    .replace(/\+0(?=[, })\]])/g, "0")
    .trim();
}

function summarize(reportText, root, code) {
  if (reportText === null) return null;
  const report = JSON.parse(reportText);
  const testResults = Array.isArray(report.testResults)
    ? report.testResults
    : [];
  const failed = [];
  const filesWithFailedTests = new Set();
  const failedSuites = new Set();
  for (const testResult of testResults) {
    const relative = normalizeFile(String(testResult.name ?? ""), root);
    if (testResult.status === "failed") failedSuites.add(relative);
    for (const assertion of testResult.assertionResults ?? []) {
      if (assertion.status !== "failed") continue;
      filesWithFailedTests.add(relative);
      const parts = [
        ...(assertion.ancestorTitles ?? []),
        String(assertion.title ?? ""),
      ].filter((part) => part !== "");
      failed.push(normalizeTestIdentity(`${relative} > ${parts.join(" > ")}`));
    }
  }
  return {
    code,
    failed: failed.sort(),
    suites: [...failedSuites]
      .filter((suite) => !filesWithFailedTests.has(suite))
      .sort(),
  };
}

function runCommand(args, cwd, outputFile) {
  const result = spawnSync(process.execPath, args, {
    cwd,
    env: { ...process.env, CI: "true", FORCE_COLOR: "0" },
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    timeout: 5 * 60 * 1000,
  });
  return {
    result,
    reportText: fs.existsSync(outputFile)
      ? fs.readFileSync(outputFile, "utf8")
      : null,
  };
}

function writeBoth(jestFile, vitestFile, jestText, vitestText) {
  try {
    fs.writeFileSync(jestFile, jestText, "utf8");
  } finally {
    fs.writeFileSync(vitestFile, vitestText, "utf8");
  }
}

let interruptRestore = null;
process.on("SIGINT", () => {
  interruptRestore?.();
  process.exit(130);
});

function compareMutation(jestTree, vitestTree, file, mutate) {
  const jestRoot = fs.realpathSync.native(jestTree);
  const vitestRoot = fs.realpathSync.native(vitestTree);
  const jestFile = path.join(jestRoot, file);
  const vitestFile = path.join(vitestRoot, file);
  let jestText;
  let vitestText;
  try {
    jestText = fs.readFileSync(jestFile, "utf8");
  } catch {
    failUsage(`missing in Jest tree: ${file}`);
  }
  try {
    vitestText = fs.readFileSync(vitestFile, "utf8");
  } catch {
    failUsage(`missing in Vitest tree: ${file}`);
  }
  const tempBase = os.tmpdir();
  const tempDir = fs.mkdtempSync(path.join(tempBase, "mutation-"));
  const restore = () => writeBoth(jestFile, vitestFile, jestText, vitestText);
  interruptRestore = restore;
  let output;
  try {
    writeBoth(jestFile, vitestFile, mutate(jestText), mutate(vitestText));
    const jestReport = path.join(tempDir, "jest-report.json");
    const vitestReport = path.join(tempDir, "vitest-report.json");
    const jestRun = runCommand(
      [
        "node_modules/jest/bin/jest.js",
        "--ci",
        "--coverage=false",
        "--json",
        `--outputFile=${jestReport}`,
      ],
      jestRoot,
      jestReport,
    );
    const vitestRun = runCommand(
      [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--coverage.enabled=false",
        "--reporter=default",
        "--reporter=json",
        `--outputFile=${vitestReport}`,
      ],
      vitestRoot,
      vitestReport,
    );
    const jest = summarize(jestRun.reportText, jestRoot, jestRun.result.status);
    const vitestBase = summarize(
      vitestRun.reportText,
      vitestRoot,
      vitestRun.result.status,
    );
    const vitestOutput = `${vitestRun.result.stdout ?? ""}${vitestRun.result.stderr ?? ""}`;
    const vitest =
      vitestBase === null
        ? null
        : {
            ...vitestBase,
            unhandled: [
              "Unhandled Error",
              "Unhandled Rejection",
              "Unhandled Errors",
            ].some((text) => vitestOutput.includes(text)),
          };
    // An error thrown outside a test body (an event handler, a React effect)
    // is an unhandled error in Vitest, while Jest only logs it or crashes.
    // Vitest's unhandled error still counts as the same result when Jest also
    // failed on the mutation: with matching failures, or by crashing on it.
    const jestOutput = `${jestRun.result.stdout ?? ""}${jestRun.result.stderr ?? ""}`;
    const jestCrashed =
      jest === null &&
      typeof jestRun.result.status === "number" &&
      jestRun.result.status !== 0 &&
      jestOutput.includes("Error: pb-mutation");
    // An unhandled rejection kills the Jest worker, so Jest reports the whole
    // test file as failed with no per-test results, while Vitest keeps running
    // and fails the tests in that file with an unhandled error. Both runners
    // reject the mutation in the same file; only the granularity differs.
    const suiteCrashParity =
      jest !== null &&
      vitest !== null &&
      jest.code !== 0 &&
      vitest.code !== 0 &&
      vitest.unhandled &&
      jest.suites.length > 0 &&
      (jestOutput.includes("ERR_UNHANDLED_REJECTION") ||
        jestOutput.includes("Error: pb-mutation")) &&
      vitest.failed.length + vitest.suites.length > 0 &&
      vitest.failed.every((test) => jest.suites.includes(testFile(test))) &&
      vitest.suites.every((suite) => jest.suites.includes(suite)) &&
      jest.failed.every((test) => vitest.failed.includes(test));
    const same =
      vitest !== null &&
      (jest !== null
        ? ((jest.code === 0) === (vitest.code === 0) &&
            sameArray(jest.failed, vitest.failed) &&
            sameArray(jest.suites, vitest.suites) &&
            (vitest.unhandled === false || jest.code !== 0)) ||
          suiteCrashParity
        : jestCrashed && vitest.code !== 0);
    output = {
      file,
      same,
      jest,
      vitest,
      ...(jestCrashed ? { jestCrashed } : {}),
      ...(suiteCrashParity ? { suiteCrashParity } : {}),
    };
  } finally {
    try {
      restore();
    } finally {
      interruptRestore = null;
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }
  return output;
}

function appendMutation(text) {
  return `${text}${text.endsWith("\n") ? "" : "\n"})(;\n`;
}

function sourceKind(file) {
  if (/\.tsx$/.test(file)) return ts.ScriptKind.TSX;
  if (/\.jsx$/.test(file)) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/.test(file)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function mutationPoints(jestTree, vitestTree) {
  const jestRoot = fs.realpathSync.native(jestTree);
  const vitestRoot = fs.realpathSync.native(vitestTree);
  const listed = spawnSync("git", ["-C", jestRoot, "ls-files"], {
    encoding: "utf8",
  });
  if (listed.status !== 0) failUsage("cannot list Jest tree files");
  const include = /^(src|lib)\/.*\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/;
  const exclude =
    /\.d\.[cm]?ts$|\.(test|spec)\.|__tests?__\/|__mocks__\/|(^|\/)(test|tests|setup)(\/|\.)/;
  const points = [];
  const literalPoints = [];
  for (const file of listed.stdout.split(/\r?\n/).filter(Boolean)) {
    if (!include.test(file) || exclude.test(file)) continue;
    const jestText = fs.readFileSync(path.join(jestRoot, file), "utf8");
    const vitestPath = path.join(vitestRoot, file);
    if (!fs.existsSync(vitestPath)) continue;
    if (fs.readFileSync(vitestPath, "utf8") !== jestText) continue;
    const source = ts.createSourceFile(
      file,
      jestText,
      ts.ScriptTarget.Latest,
      true,
      sourceKind(file),
    );
    const visit = (node) => {
      if (
        ts.isFunctionLike(node) &&
        node.body &&
        ts.isBlock(node.body) &&
        node.body.statements.length > 0 &&
        node.kind !== ts.SyntaxKind.Constructor &&
        !node.asteriskToken
      ) {
        points.push([file, node.body.getStart(source) + 1]);
      }
      if (ts.isReturnStatement(node) && node.expression) {
        const expression = node.expression;
        let replacement = null;
        if (expression.kind === ts.SyntaxKind.TrueKeyword)
          replacement = "false";
        if (expression.kind === ts.SyntaxKind.FalseKeyword)
          replacement = "true";
        if (ts.isNumericLiteral(expression))
          replacement = `${expression.getText(source)} + 1`;
        if (ts.isStringLiteral(expression))
          replacement = `${expression.getText(source)} + "pb"`;
        if (replacement !== null) {
          literalPoints.push([
            file,
            expression.getStart(source),
            expression.end,
            replacement,
          ]);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { points, literalPoints };
}

function insertMutation(text, position) {
  const mutation = ' if (Math.random() >= 0) throw new Error("pb-mutation");';
  return text.slice(0, position) + mutation + text.slice(position);
}

function replaceLiteral(text, start, end, replacement) {
  return text.slice(0, start) + replacement + text.slice(end);
}

if (command === "compare" && rest.length === 1) {
  const output = compareMutation(jestTree, vitestTree, rest[0], appendMutation);
  console.log(JSON.stringify(output));
  process.exit(output.same && output.jest.code !== 0 ? 0 : 1);
}

function runTrees(jestTree, vitestTree, count, literalCount) {
  const { points, literalPoints } = mutationPoints(jestTree, vitestTree);
  const mutations = Math.min(count, points.length);
  let killed = 0;
  let same = 0;
  const runOne = (file, mutate, extra = {}) => {
    const output = compareMutation(jestTree, vitestTree, file, mutate);
    Object.assign(output, extra);
    console.log(JSON.stringify(output));
    return output;
  };
  for (let i = 0; i < mutations; i += 1) {
    const [file, position] =
      points[Math.floor((i * points.length) / mutations)];
    const output = runOne(file, (text) => insertMutation(text, position), {
      at: position,
    });
    if ((output.jest !== null && output.jest.code !== 0) || output.jestCrashed)
      killed += 1;
    if (output.same) same += 1;
  }
  const literalMutations = Math.min(literalCount, literalPoints.length);
  let literalKilled = 0;
  let literalSame = 0;
  for (let i = 0; i < literalMutations; i += 1) {
    const [file, startPosition, endPosition, replacement] =
      literalPoints[Math.floor((i * literalPoints.length) / literalMutations)];
    const output = runOne(
      file,
      (text) => replaceLiteral(text, startPosition, endPosition, replacement),
      { at: startPosition, literal: true },
    );
    if (output.jest !== null && output.jest.code !== 0) literalKilled += 1;
    if (output.same) literalSame += 1;
  }
  const summary = {
    points: points.length,
    mutations,
    killed,
    same,
    literals: {
      points: literalPoints.length,
      mutations: literalMutations,
      killed: literalKilled,
      same: literalSame,
    },
  };
  console.log(JSON.stringify(summary));
  // Every mutation behaved the same in both runners. That only vouches for the
  // migration when Jest itself caught at least half of the thrown errors; a
  // weaker suite is inconclusive, not a disagreement between the runners.
  const identical =
    mutations > 0 && same === mutations && literalSame === literalMutations;
  const ok = identical && killed * 2 >= mutations;
  return {
    summary,
    ok,
    classification: ok ? "ok" : identical ? "inconclusive" : "different",
  };
}

if (command === "run") {
  let count = 10;
  let literalCount = 5;
  if (rest.length % 2 !== 0) failUsage("usage: invalid run arguments");
  for (let i = 0; i < rest.length; i += 2) {
    const value = Number(rest[i + 1]);
    if (!Number.isInteger(value) || value < 0)
      failUsage("usage: invalid run arguments");
    if (rest[i] === "--n") count = value;
    else if (rest[i] === "--literals") literalCount = value;
    else failUsage("usage: invalid run arguments");
  }
  process.exit(runTrees(jestTree, vitestTree, count, literalCount).ok ? 0 : 1);
}

function freshDir(dir) {
  if (fs.existsSync(dir)) {
    const entries = fs.readdirSync(dir);
    if (entries.length > 0) {
      if (!entries.includes(".mutation-work")) {
        failUsage(`refusing to empty ${dir}: it was not made by this script`);
      }
      for (const entry of entries) {
        fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
      }
    }
  } else {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(path.join(dir, ".mutation-work"), "");
}

function npmCli() {
  const nodeDir = path.dirname(process.execPath);
  for (const candidate of [
    path.join(nodeDir, "node_modules/npm/bin/npm-cli.js"),
    path.join(nodeDir, "../lib/node_modules/npm/bin/npm-cli.js"),
  ]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  failUsage("npm-cli.js not found beside Node");
}

function runUntouched(tree, outputFile) {
  const root = fs.realpathSync.native(tree);
  const isJest = fs.existsSync(
    path.join(root, "node_modules/jest/bin/jest.js"),
  );
  const args = isJest
    ? [
        "node_modules/jest/bin/jest.js",
        "--ci",
        "--coverage=false",
        "--json",
        `--outputFile=${outputFile}`,
      ]
    : [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--coverage.enabled=false",
        "--reporter=default",
        "--reporter=json",
        `--outputFile=${outputFile}`,
      ];
  return runCommand(args, root, outputFile).result.status;
}

function firstPointInFile(tree, file) {
  const root = fs.realpathSync.native(tree);
  const text = fs.readFileSync(path.join(root, file), "utf8");
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    sourceKind(file),
  );
  let point = null;
  const visit = (node) => {
    if (
      point === null &&
      ts.isFunctionLike(node) &&
      node.body &&
      ts.isBlock(node.body) &&
      node.body.statements.length > 0 &&
      node.kind !== ts.SyntaxKind.Constructor &&
      !node.asteriskToken
    ) {
      point = node.body.getStart(source) + 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return point;
}

function calibrateCheck(
  jestTree,
  vitestTree,
  file,
  { expectSame = false } = {},
) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrate-"));
  let line = "calibration: ok";
  let ok = true;
  try {
    const jestClean = runUntouched(
      jestTree,
      path.join(tempDir, "clean-jest.json"),
    );
    const vitestClean = runUntouched(
      vitestTree,
      path.join(tempDir, "clean-vitest.json"),
    );
    if (jestClean !== 0 || vitestClean !== 0) {
      line = expectSame
        ? "calibration failed: the known same fixture does not pass untouched"
        : "calibration failed: the known false green does not pass untouched";
      ok = false;
    } else {
      const syntaxSame =
        !expectSame &&
        compareMutation(jestTree, vitestTree, file, appendMutation).same;
      const point = firstPointInFile(jestTree, file);
      const thrown = compareMutation(jestTree, vitestTree, file, (text) =>
        insertMutation(text, point),
      );
      const mismatch = expectSame ? !thrown.same : syntaxSame || thrown.same;
      if (mismatch) {
        line = expectSame
          ? "calibration failed: the known same mutation compares as different"
          : "calibration failed: the harness does not see a known false green";
        ok = false;
      }
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
  return { line, ok };
}

function calibrate(jestTree, vitestTree, file) {
  const result = calibrateCheck(jestTree, vitestTree, file);
  console.log(result.line);
  process.exit(result.ok ? 0 : 1);
}

function calibrateIn(workDir) {
  freshDir(workDir);
  const fixtures = [
    { name: "known-bad", expectSame: false },
    { name: "thrown-outside", expectSame: true },
    { name: "unhandled-rejection", expectSame: true },
    { name: "swallowed-rejection", expectSame: false },
  ];
  for (const { name } of fixtures) {
    const fixture = fileURLToPath(new URL(`./${name}`, import.meta.url));
    fs.cpSync(fixture, path.join(workDir, name), { recursive: true });
    const jestTree = path.join(workDir, name, "jest");
    spawnSync("git", ["init", "-q"], { cwd: jestTree });
    spawnSync("git", ["add", "-A"], { cwd: jestTree });
  }
  const npmCommand = npmCli();
  for (const { name } of fixtures) {
    for (const side of ["jest", "vitest"]) {
      const installed = spawnSync(
        process.execPath,
        [npmCommand, "install", "--ignore-scripts", "--no-audit", "--no-fund"],
        {
          cwd: path.join(workDir, name, side),
          encoding: "utf8",
          timeout: 5 * 60 * 1000,
        },
      );
      if (installed.status !== 0) {
        failUsage(`npm install failed in ${name}/${side}`);
      }
    }
  }
  let result = null;
  for (const { name, expectSame } of fixtures) {
    result = calibrateCheck(
      path.join(workDir, name, "jest"),
      path.join(workDir, name, "vitest"),
      "src/x.js",
      { expectSame },
    );
    if (!result.ok) break;
  }
  console.log(result.line);
  return result.ok;
}

if (command === "calibrate" && jestTree === "--trees" && rest.length === 2) {
  calibrate(vitestTree, rest[0], rest[1]);
}

if (
  command === "calibrate" &&
  typeof jestTree === "string" &&
  vitestTree === undefined
) {
  process.exit(calibrateIn(jestTree) ? 0 : 1);
}

function npxCli() {
  return path.join(path.dirname(npmCli()), "npx-cli.js");
}

function runTool(args, cwd, options = {}) {
  return spawnSync(process.execPath, args, {
    cwd,
    encoding: "utf8",
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
    timeout: options.timeout ?? 5 * 60 * 1000,
    env: options.env ?? process.env,
  });
}

function gitStep(args, cwd) {
  return spawnSync("git", args, { cwd, encoding: "utf8", shell: false }).status;
}

function installJest(tree) {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(tree, "package.json"), "utf8"),
  );
  if (fs.existsSync(path.join(tree, "package-lock.json"))) {
    return runTool(
      [npmCli(), "ci", "--ignore-scripts", "--no-audit", "--no-fund"],
      tree,
    ).status;
  }
  if (fs.existsSync(path.join(tree, "pnpm-lock.yaml"))) {
    const match = /^pnpm@([^+]+)/.exec(pkg.packageManager ?? "");
    return runTool(
      [
        npxCli(),
        "-y",
        `pnpm@${match?.[1] ?? "9.15.9"}`,
        "install",
        "--frozen-lockfile",
        "--ignore-scripts",
      ],
      tree,
    ).status;
  }
  if (fs.existsSync(path.join(tree, "yarn.lock"))) {
    const match = /^yarn@([^+]+)/.exec(pkg.packageManager ?? "");
    if (match === null) return 1;
    return runTool(
      [
        npxCli(),
        "-y",
        `@yarnpkg/cli-dist@${match[1]}`,
        "install",
        "--immutable",
      ],
      tree,
      {
        env: {
          ...process.env,
          YARN_IGNORE_PATH: "1",
          YARN_ENABLE_SCRIPTS: "false",
        },
      },
    ).status;
  }
  return 1;
}

function prepareRepo(entry, tarball, workDir) {
  const root = path.join(workDir, entry.repo);
  const result = {
    repo: entry.repo,
    jest: null,
    outcome: null,
    gates: null,
    vitestExit: null,
  };
  try {
    for (const side of ["jest", "vitest"]) {
      const tree = path.join(root, side);
      fs.mkdirSync(tree, { recursive: true });
      for (const args of [
        ["init", "-q"],
        ["config", "core.autocrlf", "false"],
        ["config", "core.eol", "lf"],
        [
          "fetch",
          "-q",
          "--depth",
          "1",
          `https://github.com/${entry.repo}.git`,
          entry.sha,
        ],
        ["checkout", "-q", "--detach", "FETCH_HEAD"],
      ]) {
        if (gitStep(args, tree) !== 0) throw new Error("clone");
      }
    }
    if (installJest(path.join(root, "jest")) !== 0) throw new Error("install");
    result.jest = "ok";
    const vitestTree = path.join(root, "vitest");
    const tarName = path.basename(tarball);
    const localTar = path.join(vitestTree, tarName);
    fs.copyFileSync(tarball, localTar);
    const env = { ...process.env };
    const migration = runTool(
      [npxCli(), "-y", `./${tarName}`, "run", "--json"],
      vitestTree,
      { env, timeout: 25 * 60 * 1000 },
    );
    fs.rmSync(localTar, { force: true });
    if (migration.status !== 0 && !migration.stdout)
      throw new Error("migration");
    const last =
      migration.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "{}";
    const report = JSON.parse(last);
    result.outcome = report.outcome ?? null;
    result.gates = Array.isArray(report.gates)
      ? report.gates.filter((gate) => gate.pass === true).length
      : null;
    result.vitestExit = runTool(
      ["node_modules/vitest/vitest.mjs", "run", "--coverage.enabled=false"],
      vitestTree,
      { timeout: 25 * 60 * 1000 },
    ).status;
  } catch (error) {
    if (result.jest === null) result.jest = error.message;
  }
  return result;
}

if (command === "prepare" && jestTree === "--tarball") {
  const tarball = vitestTree;
  if (rest[0] !== "--work" || typeof rest[1] !== "string") {
    failUsage(
      "usage: prepare --tarball <tgz> --work <dir> [--only <owner/name>]",
    );
  }
  const workDir = rest[1];
  let only = null;
  if (rest.length === 4) {
    if (rest[2] !== "--only") failUsage("usage: invalid prepare arguments");
    only = rest[3];
  } else if (rest.length !== 2) failUsage("usage: invalid prepare arguments");
  const manifest = JSON.parse(
    fs.readFileSync(
      fileURLToPath(new URL("../golden5/manifest.json", import.meta.url)),
      "utf8",
    ),
  );
  let entries = manifest.repos;
  if (only !== null) {
    entries = entries.filter((entry) => entry.repo === only);
    if (entries.length === 0) failUsage(`unknown repository: ${only}`);
  }
  freshDir(workDir);
  let allOk = true;
  for (const entry of entries) {
    const result = prepareRepo(entry, tarball, workDir);
    console.log(JSON.stringify(result));
    if (result.jest !== "ok" || result.outcome === null) allOk = false;
  }
  process.exit(allOk ? 0 : 1);
}

function goldenEntries(only) {
  const manifest = JSON.parse(
    fs.readFileSync(
      fileURLToPath(new URL("../golden5/manifest.json", import.meta.url)),
      "utf8",
    ),
  );
  const entries =
    only === null
      ? manifest.repos
      : manifest.repos.filter((entry) => entry.repo === only);
  if (only !== null && entries.length === 0) {
    failUsage(`unknown repository: ${only}`);
  }
  return entries;
}

if (command === "release") {
  const args = [jestTree, vitestTree, ...rest];
  let tarball = null;
  let workDir = null;
  let only = null;
  let count = 10;
  let literalCount = 5;
  const seen = new Set();
  if (args.length % 2 !== 0) failUsage("usage: invalid release arguments");
  for (let i = 0; i < args.length; i += 2) {
    const [option, value] = [args[i], args[i + 1]];
    if (
      !["--tarball", "--work", "--only", "--n", "--literals"].includes(
        option,
      ) ||
      seen.has(option) ||
      typeof value !== "string"
    ) {
      failUsage("usage: invalid release arguments");
    }
    seen.add(option);
    if (option === "--tarball") tarball = value;
    if (option === "--work") workDir = value;
    if (option === "--only") only = value;
    if (option === "--n" || option === "--literals") {
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 0) {
        failUsage("usage: invalid release arguments");
      }
      if (option === "--n") count = parsed;
      else literalCount = parsed;
    }
  }
  if (tarball === null || workDir === null) {
    failUsage("usage: invalid release arguments");
  }
  const entries = goldenEntries(only);
  freshDir(workDir);
  if (!calibrateIn(path.join(workDir, "cal"))) {
    process.exit(1);
  }
  const rows = [];
  for (const entry of entries) {
    const prepared = prepareRepo(entry, tarball, workDir);
    console.log(JSON.stringify(prepared));
    const row = {
      repo: entry.repo,
      outcome: prepared.outcome,
      gates: prepared.gates,
      thrown: "-",
      killed: "-",
      same: "-",
      literals: "-",
      literalSame: "-",
      result: null,
      skipped: false,
      inconclusive: false,
    };
    let reason = null;
    if (prepared.jest !== "ok") reason = `jest: ${prepared.jest}`;
    else if (prepared.outcome === null) reason = "no outcome";
    else if (prepared.vitestExit !== 0) {
      reason = `vitest exit ${prepared.vitestExit}`;
    }
    if (reason !== null) {
      row.result = `skipped: ${reason}`;
      row.skipped = true;
    } else {
      const treeRoot = path.join(workDir, entry.repo);
      const mutation = runTrees(
        path.join(treeRoot, "jest"),
        path.join(treeRoot, "vitest"),
        count,
        literalCount,
      );
      row.thrown = mutation.summary.mutations;
      row.killed = mutation.summary.killed;
      row.same = mutation.summary.same;
      row.literals = mutation.summary.literals.mutations;
      row.literalSame = mutation.summary.literals.same;
      row.result = {
        ok: "ok",
        inconclusive: "inconclusive: Jest caught under half",
        different: "DIFFERENT",
      }[mutation.classification];
      row.inconclusive = mutation.classification === "inconclusive";
    }
    rows.push(row);
  }
  console.log(
    "| Repository | Outcome | Gates | Thrown errors | Killed by Jest | Same in Vitest | Literals | Same | Result |",
  );
  console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const row of rows) {
    console.log(
      `| ${row.repo} | ${row.outcome ?? "-"} | ${row.gates ?? "-"} | ${row.thrown} | ${row.killed} | ${row.same} | ${row.literals} | ${row.literalSame} | ${row.result} |`,
    );
  }
  const okCount = rows.filter((row) => row.result === "ok").length;
  const different = rows.filter((row) => row.result === "DIFFERENT").length;
  const skipped = rows.filter((row) => row.skipped).length;
  const inconclusive = rows.filter((row) => row.inconclusive).length;
  const release =
    different === 0 &&
    rows.every((row) => !row.skipped || row.outcome === "draft") &&
    (only !== null || okCount >= 3);
  console.log(
    JSON.stringify({ release, ok: okCount, different, inconclusive, skipped }),
  );
  process.exit(release ? 0 : 1);
}

failUsage(
  "usage: node verification/release/mutation.mjs <compare|run> <jestTree> <vitestTree> ...",
);
