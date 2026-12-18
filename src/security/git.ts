import type { RunEnv } from "../contracts/index.js";

// Provenance: ported from the BT97 Git posture in omakase-box
// packages/box-bounty/git.ts at wave/BT97 commit
// 73828528866b2ab6e37c61267a39f086b000003f. omakase-box is Copyright 2026
// shouteck and licensed under the Apache License, Version 2.0. This is the
// small async-friendly pin layer only; the BT97 intake machinery is not ported.

// Never content, so never a question of whose: hooks, signing programs, the
// file-system monitor, background maintenance, submodule recursion and an
// external diff program are off for every call the tool makes.
const ALWAYS_PINS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "commit.gpgSign=false",
  "-c",
  "tag.gpgSign=false",
  "-c",
  "log.showSignature=false",
  "-c",
  "merge.verifySignatures=false",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "submodule.recurse=false",
  "-c",
  "gc.auto=0",
  "-c",
  "maintenance.auto=false",
  "-c",
  "diff.external=",
] as const;

const OBJECT_CHECK_PINS = [
  "-c",
  "transfer.fsckObjects=true",
  "-c",
  "fetch.fsckObjects=true",
] as const;

const OPTIONS_WITH_VALUES = new Set([
  "-c",
  "-C",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--exec-path",
  "--html-path",
  "--man-path",
  "--info-path",
]);

function operationIndex(args: readonly string[]): number {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (OPTIONS_WITH_VALUES.has(arg)) {
      index += 1;
      continue;
    }
    if (arg.startsWith("-")) continue;
    return index;
  }
  return -1;
}

function operation(args: readonly string[]): string | null {
  const index = operationIndex(args);
  return index === -1 ? null : (args[index] ?? null);
}

function needsObjectCheck(operationName: string | null): boolean {
  return operationName === "fetch" || operationName === "clone";
}

function withDiffPins(args: readonly string[]): string[] {
  const index = operationIndex(args);
  if (index === -1 || args[index] !== "diff") return [...args];
  const copy = [...args];
  copy.splice(index + 1, 0, "--no-ext-diff", "--no-textconv");
  return copy;
}

// Arguments for one hardened Git invocation. No safe.directory override is
// ever added here: Git's ownership decision stays in force.
export function hardenedGitArgs(args: readonly string[]): string[] {
  const withOperationPins = withDiffPins(args);
  const index = operationIndex(withOperationPins);
  const objectPins = needsObjectCheck(operation(args)) ? OBJECT_CHECK_PINS : [];
  const pins = [...ALWAYS_PINS, ...objectPins];
  if (index === -1) return [...pins, ...withOperationPins];
  return [
    ...withOperationPins.slice(0, index),
    ...pins,
    ...withOperationPins.slice(index),
  ];
}

const BLOCKED_EXACT = new Set([
  "GIT_DIR",
  "GIT_COMMON_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_ALLOW_PROTOCOL",
  "GIT_ASKPASS",
  "SSH_ASKPASS",
  "GIT_SSH",
  "GIT_SSH_COMMAND",
  "GIT_EXTERNAL_DIFF",
  "GIT_PAGER",
  "PAGER",
  "GIT_CONFIG",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
]);

const BLOCKED_PREFIXES = ["GIT_CONFIG_KEY_", "GIT_CONFIG_VALUE_"];

function isBlockedEnvName(name: string): boolean {
  const upper = name.toUpperCase();
  return (
    BLOCKED_EXACT.has(upper) ||
    BLOCKED_PREFIXES.some((prefix) => upper.startsWith(prefix))
  );
}

// Git environment for install, baseline, migration and verification commands.
// It pins non-interactive reads and strips variables that can redirect the
// repository, inject config, or select a credential/paging program. It does
// not add credentials and does not weaken Git's ownership check.
export function hardenedGitEnv(env: RunEnv): RunEnv {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env.env)) {
    if (!isBlockedEnvName(name)) out[name] = value;
  }
  out.GIT_OPTIONAL_LOCKS = "0";
  out.GIT_TERMINAL_PROMPT = "0";
  return { env: out };
}
