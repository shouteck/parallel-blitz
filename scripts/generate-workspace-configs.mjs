import path from "node:path";

import {
  planWorkspaceConfigGeneration,
  writeWorkspaceConfigGenerationPlan,
} from "../dist/engine/index.js";

class UsageError extends Error {}

function usage() {
  return "Usage: node scripts/generate-workspace-configs.mjs [--repo <path>] [--filter <glob>]... [--leaf-only] [--force] [--write | --dry-run] [--out-workspace <path>] [--json]";
}

function takeValue(argv, index, flag) {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new UsageError(`${flag} requires a value`);
  }
  return value;
}

function parseArgs(argv) {
  const options = {
    repo: process.cwd(),
    filters: [],
    leafOnly: false,
    force: false,
    write: false,
    dryRun: false,
    json: false,
  };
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
    else if ((value = readInline("--filter")) !== undefined)
      options.filters.push(value);
    else if ((value = readInline("--out-workspace")) !== undefined)
      options.outWorkspace = value;
    else if (arg === "--leaf-only") options.leafOnly = true;
    else if (arg === "--force") options.force = true;
    else if (arg === "--write") options.write = true;
    else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--help" || arg === "-h") throw new UsageError(usage());
    else throw new UsageError(`unknown argument: ${arg}`);
  }
  if (options.write && options.dryRun) {
    throw new UsageError("--write and --dry-run cannot be used together");
  }
  if (!options.write) options.dryRun = true;
  return options;
}

function displayPath(repoRoot, filePath) {
  const relative = path.relative(repoRoot, filePath);
  if (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  ) {
    return relative.split(path.sep).join("/");
  }
  return filePath.split(path.sep).join("/");
}

function jsonPlan(plan, writeResult, args) {
  return {
    repoRoot: plan.repoRoot,
    mode: args.write ? "write" : "dry-run",
    workspacePath: plan.workspacePath,
    rootWorkspaceMode: plan.rootWorkspaceMode,
    packages: plan.packages.map((row) => ({
      name: row.pkg.name,
      dir: row.pkg.dir,
      action: row.action,
      configPath: row.configPath,
      leaf: row.pkg.isLeaf,
      workspaceDeps: row.pkg.workspaceDeps,
    })),
    skippedPackages: plan.skippedPackages.map((row) => ({
      name: row.pkg.name,
      dir: row.pkg.dir,
      reason: row.reason,
    })),
    files: plan.files.map((file) => ({
      path: file.path,
      bytes: Buffer.byteLength(file.content),
    })),
    ...(writeResult === null ? {} : { writeResult }),
  };
}

function printHuman(plan, writeResult, args) {
  console.log("Workspace config generation");
  console.log(`Repository: ${plan.repoRoot}`);
  console.log(`Mode: ${args.write ? "write" : "dry-run"}`);
  console.log(`Packages: ${plan.packages.length}`);
  for (const row of plan.packages) {
    console.log(
      `  ${row.action === "generated" ? "generate" : "existing"} ${row.pkg.name}: ${displayPath(plan.repoRoot, row.configPath)}`,
    );
  }
  if (plan.skippedPackages.length > 0) {
    console.log(`Skipped packages: ${plan.skippedPackages.length}`);
    for (const row of plan.skippedPackages) {
      console.log(`  ${row.pkg.name}: ${row.reason}`);
    }
  }
  if (plan.rootWorkspaceMode === "kept-root-config") {
    console.log("Root workspace: kept repo's own root config");
  } else {
    console.log(
      `Root workspace: ${displayPath(plan.repoRoot, plan.workspacePath)}`,
    );
  }
  console.log("Planned files:");
  for (const file of plan.files) {
    console.log(`  ${displayPath(plan.repoRoot, file.path)}`);
  }
  if (writeResult !== null) {
    console.log(
      `Write result: ${writeResult.changed.length} changed, ${writeResult.unchanged.length} unchanged`,
    );
  } else {
    console.log("Write result: dry-run; no files written");
  }
}

try {
  const args = parseArgs(process.argv.slice(2));
  const plan = await planWorkspaceConfigGeneration(path.resolve(args.repo), {
    ...(args.filters.length > 0 ? { filter: args.filters } : {}),
    ...(args.leafOnly ? { leafOnly: true } : {}),
    ...(args.force ? { force: true } : {}),
    ...(args.outWorkspace === undefined
      ? {}
      : { outWorkspace: args.outWorkspace }),
  });
  const writeResult = args.write
    ? await writeWorkspaceConfigGenerationPlan(plan)
    : null;
  if (args.json) {
    console.log(JSON.stringify(jsonPlan(plan, writeResult, args), null, 2));
  } else {
    printHuman(plan, writeResult, args);
  }
} catch (error) {
  if (error instanceof UsageError) {
    console.error(error.message);
    console.error(usage());
  } else {
    console.error(
      error instanceof Error ? (error.stack ?? error.message) : String(error),
    );
  }
  process.exitCode = 2;
}
