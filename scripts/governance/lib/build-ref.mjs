// Builds the engine at a git ref into a cached directory, for comparing a
// candidate against a base without touching the working tree.
//
// The ref is checked out with `git worktree add --detach` into the cache, the
// repo's node_modules is linked in (the engine build needs only tsc and the
// engine's runtime dependencies, which a ref shares with the working tree
// unless its lockfile differs; then a frozen offline install runs instead).
import { spawnSync } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed in ${cwd}:\n${result.stdout}${result.stderr}`,
    );
  }
  return result.stdout.trim();
}

export function resolveRef(repoRoot, ref) {
  return run("git", ["rev-parse", "--verify", `${ref}^{commit}`], repoRoot);
}

export function refBuildCacheDir() {
  return (
    process.env.PARALLEL_BLITZ_BUILD_CACHE ??
    path.join(os.homedir(), ".cache", "parallel-blitz", "builds")
  );
}

/** Returns a directory with dist/engine for ref, building it if needed. */
export async function buildRef(repoRoot, ref, { log = () => {} } = {}) {
  const sha = resolveRef(repoRoot, ref);
  const dir = path.join(refBuildCacheDir(), sha);
  const marker = path.join(dir, ".governance-built");
  if (existsSync(marker)) return { sha, dir };
  await fs.mkdir(refBuildCacheDir(), { recursive: true });
  if (existsSync(dir)) {
    spawnSync("git", ["worktree", "remove", "--force", dir], { cwd: repoRoot });
    await fs.rm(dir, { recursive: true, force: true });
  }
  log(`building ${ref} (${sha.slice(0, 9)})`);
  run("git", ["worktree", "add", "--detach", dir, sha], repoRoot);
  const sameLock =
    run("git", ["rev-parse", `${sha}:pnpm-lock.yaml`], repoRoot) ===
    run(
      "git",
      ["hash-object", path.join(repoRoot, "pnpm-lock.yaml")],
      repoRoot,
    );
  const modules = path.join(dir, "node_modules");
  if (existsSync(modules)) {
    // A committed node_modules link or folder: replace it with ours.
    await fs.rm(modules, { recursive: true, force: true });
  }
  if (sameLock) {
    await fs.symlink(
      path.join(repoRoot, "node_modules"),
      path.join(dir, "node_modules"),
    );
  } else {
    run("pnpm", ["install", "--frozen-lockfile", "--offline"], dir);
  }
  run("pnpm", ["build"], dir);
  await fs.writeFile(marker, `${new Date().toISOString()}\n`);
  return { sha, dir };
}
