import path from "node:path";

import {
  Gate0SetupError,
  runGate0ResolutionParity,
} from "../dist/verifier/index.js";

class UsageError extends Error {}

function usage() {
  return `Usage: node scripts/migration-gate0.mjs [--repo <path>] [--package <subdir>] [--jest-config <path>] [--vitest-config <path>] [--strict-format] [--json]`;
}

function takeValue(argv, index, flag) {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new UsageError(`${flag} requires a value`);
  }
  return value;
}

function parseArgs(argv) {
  const options = { repo: process.cwd(), json: false, strictFormat: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const readInline = (flag) => {
      if (arg === flag) {
        const value = takeValue(argv, index, flag);
        index += 1;
        return value;
      }
      if (arg.startsWith(`${flag}=`)) return arg.slice(flag.length + 1);
      return undefined;
    };
    let value;
    if ((value = readInline("--repo")) !== undefined) options.repo = value;
    else if ((value = readInline("--package")) !== undefined)
      options.packageSubdir = value;
    else if ((value = readInline("--jest-config")) !== undefined)
      options.jestConfigPath = value;
    else if ((value = readInline("--vitest-config")) !== undefined)
      options.vitestConfigPath = value;
    else if (arg === "--strict-format") options.strictFormat = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--help" || arg === "-h") throw new UsageError(usage());
    else throw new UsageError(`unknown argument: ${arg}`);
  }
  return options;
}

function printHuman(report) {
  console.log("Gate 0 Static Resolution Parity");
  console.log(`Package: ${report.packageDir}`);
  console.log(`Total specifiers scanned: ${report.totalSpecifiers}`);
  console.log(`Matched: ${report.matched}`);
  console.log(`Divergences: ${report.divergences.length}`);
  for (const divergence of report.divergences) {
    console.log(divergence.message);
  }
  for (const note of report.formatNotes) {
    console.log(note);
  }
  console.log(
    report.pass
      ? "gate0-resolution-parity: PASS"
      : "gate0-resolution-parity: FAIL",
  );
}

try {
  const args = parseArgs(process.argv.slice(2));
  const report = await runGate0ResolutionParity({
    repoRoot: path.resolve(args.repo),
    ...(args.packageSubdir === undefined
      ? {}
      : { packageSubdir: args.packageSubdir }),
    ...(args.jestConfigPath === undefined
      ? {}
      : { jestConfigPath: path.resolve(args.jestConfigPath) }),
    ...(args.vitestConfigPath === undefined
      ? {}
      : { vitestConfigPath: path.resolve(args.vitestConfigPath) }),
    ...(args.strictFormat ? { strictFormat: true } : {}),
  });
  if (args.json) console.log(JSON.stringify(report, null, 2));
  else printHuman(report);
  process.exitCode = report.pass ? 0 : 1;
} catch (error) {
  if (error instanceof UsageError) {
    console.error(error.message);
    console.error(usage());
  } else if (error instanceof Gate0SetupError) {
    console.error(`gate0 setup: ${error.message}`);
  } else {
    console.error(
      error instanceof Error ? (error.stack ?? error.message) : String(error),
    );
  }
  process.exitCode = 2;
}
