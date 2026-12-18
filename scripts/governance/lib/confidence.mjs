// Confidence: full engine runs (all six gates) on pinned checkouts of corpus
// repositories. The corpus metrics transform single files; this runs the real
// CLI end to end, so it also sees failures that only show up when the suite
// runs. Results are cached per engine commit and repository commit.
import { spawn } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

export function confidenceCacheDir() {
  return (
    process.env.PARALLEL_BLITZ_CONFIDENCE_CACHE ??
    path.join(os.homedir(), ".cache", "parallel-blitz", "confidence")
  );
}

function run(
  argv,
  cwd,
  { env = process.env, timeoutMs = 60 * 60 * 1000 } = {},
) {
  return new Promise((resolve) => {
    const child = spawn(argv[0], argv.slice(1), { cwd, env, shell: false });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: String(error), timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

async function must(argv, cwd) {
  const result = await run(argv, cwd, { timeoutMs: 10 * 60 * 1000 });
  if (result.code !== 0)
    throw new Error(`${argv.join(" ")} failed: ${result.stderr.slice(0, 500)}`);
}

async function clonePinned(entry, dir) {
  await fs.mkdir(dir, { recursive: true });
  await must(["git", "init", "-q"], dir);
  await must(
    ["git", "remote", "add", "origin", `https://github.com/${entry.repo}.git`],
    dir,
  );
  await must(["git", "fetch", "-q", "--depth", "1", "origin", entry.sha], dir);
  await must(["git", "checkout", "-q", "--detach", "FETCH_HEAD"], dir);
}

const OUTCOME_BY_EXIT = { 0: "green", 2: "draft", 3: "refused" };

/**
 * Runs the engine build's CLI on one corpus repository. Returns
 * { id, repo, sha, outcome, gatesPassed, gates, stopped, seconds, error? }.
 */
export async function runRepository(build, entry) {
  const cacheFile = path.join(
    confidenceCacheDir(),
    build.sha,
    `${entry.id}-${entry.sha.slice(0, 12)}.json`,
  );
  if (existsSync(cacheFile))
    return JSON.parse(await fs.readFile(cacheFile, "utf8"));

  const work = await fs.mkdtemp(path.join(os.tmpdir(), "pb-confidence-"));
  const started = Date.now();
  let row;
  try {
    const dir = path.join(work, "repo");
    await clonePinned(entry, dir);
    const argv = [
      process.execPath,
      path.join(build.dir, "dist", "cli", "index.js"),
      "run",
      "--json",
      ...(entry.subdir === undefined ? [] : [entry.subdir]),
    ];
    const env = { ...process.env, CI: "true" };
    delete env.GITHUB_TOKEN;
    delete env.GH_TOKEN;
    const result = await run(argv, dir, { env });
    const lastLine = result.stdout.trim().split("\n").pop() ?? "";
    let report = null;
    try {
      report = JSON.parse(lastLine);
    } catch {
      report = null;
    }
    const outcome = result.timedOut
      ? "timeout"
      : (OUTCOME_BY_EXIT[result.code] ?? "error");
    row = {
      id: entry.id,
      repo: entry.repo,
      sha: entry.sha,
      outcome,
      gatesPassed: report?.gates?.filter((gate) => gate.pass).length ?? 0,
      gates: report?.gates?.length ?? 0,
      stopped: report?.stopped?.length ?? 0,
      seconds: Math.round((Date.now() - started) / 1000),
      ...(outcome === "green"
        ? {}
        : {
            detail: (
              report?.stopped?.[0]?.reason ??
              report?.gates?.find((gate) => !gate.pass)?.detail ??
              result.stderr.trim().split("\n").pop() ??
              ""
            ).slice(0, 300),
          }),
    };
  } catch (error) {
    row = {
      id: entry.id,
      repo: entry.repo,
      sha: entry.sha,
      outcome: "error",
      gatesPassed: 0,
      gates: 0,
      stopped: 0,
      seconds: Math.round((Date.now() - started) / 1000),
      detail: (error instanceof Error ? error.message : String(error)).slice(
        0,
        300,
      ),
    };
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
  // Network and clone errors are not cached: they say nothing about the engine.
  if (row.outcome !== "error" || row.gates > 0) {
    await fs.mkdir(path.dirname(cacheFile), { recursive: true });
    await fs.writeFile(cacheFile, `${JSON.stringify(row, null, 2)}\n`);
  }
  return row;
}

/** Runs the build over the given corpus entries, one at a time. */
export async function measureConfidence(
  build,
  entries,
  { log = () => {} } = {},
) {
  const rows = [];
  for (const entry of entries) {
    log(`confidence: ${entry.id}`);
    rows.push(await runRepository(build, entry));
  }
  const count = (outcome) =>
    rows.filter((row) => row.outcome === outcome).length;
  const inScope = count("green") + count("draft");
  return {
    rows,
    green: count("green"),
    draft: count("draft"),
    refused: count("refused"),
    other: rows.length - inScope - count("refused"),
    // Share of in-scope repositories (not refused) that come out fully green.
    confidence:
      inScope === 0
        ? null
        : Math.round((count("green") / inScope) * 1000) / 1000,
  };
}
