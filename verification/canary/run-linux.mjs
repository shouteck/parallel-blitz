#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { scanJsonlFile } from "./lib/canary-search.mjs";
import { startRecordingStandins } from "./lib/recording-standins.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const inside = process.argv[2] === "--inside";
const commandIndex = process.argv.indexOf("--");
const command = commandIndex === -1 ? [] : process.argv.slice(commandIndex + 1);

function fail(message) {
  console.error(`canary linux runner: ${message}`);
  process.exit(1);
}

if (!inside) {
  if (process.platform !== "linux") {
    fail("the network-namespace proof runs only on Linux");
  }
  if (command.length === 0) {
    fail("usage: node verification/canary/run-linux.mjs -- <packed CLI argv>");
  }
  const probe = spawnSync("unshare", ["--help"], { stdio: "ignore" });
  if (probe.error !== undefined || probe.status !== 0) {
    fail("unshare is unavailable");
  }
  const child = spawn(
    "unshare",
    [
      "--user",
      "--map-root-user",
      "--net",
      "--",
      "sh",
      "-c",
      'ip link set lo up 2>/dev/null || true; script=$1; shift; exec node "$script" --inside -- "$@"',
      "sh",
      fileURLToPath(import.meta.url),
      ...command,
    ],
    { stdio: "inherit" },
  );
  child.on("exit", (code) => process.exit(code ?? 1));
} else {
  if (command.length === 0) fail("missing command inside the namespace");
  const work = mkdtempSync(join(tmpdir(), "parallel-blitz-canary-"));
  const logPath = join(work, "linux-canary-requests.jsonl");
  const canaries = [
    "pb1_env_7f3a9c24d58b4e01aabbccddeeff0011",
    "pb1_token_90ab42cd55ef01827364aa55cc32dd10",
    "pb1_source_4e6f8a2c19d74b53aa10cc99dd88ee77",
    "pb1_nevership_63aa10bc98de45f01234567890abcdef",
    "pb1_error_a1b2c3d4e5f60718293a4b5c6d7e8f90",
    "pb-canary-AAbbCCddEEff001122334455",
    "pb1_ghtoken_99aa88bb77cc66dd55ee44ff33aa22bb",
  ];
  const standins = await startRecordingStandins({ logPath });
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    CI: "true",
    GITHUB_API_URL: standins.githubBaseUrl,
    GITHUB_TOKEN: "pb1_ghtoken_99aa88bb77cc66dd55ee44ff33aa22bb",
  };
  const child = spawn(command[0], command.slice(1), {
    cwd: join(here, "fixture"),
    env,
    stdio: "inherit",
  });
  const code = await new Promise((resolve) => child.on("exit", resolve));
  await standins.close();
  const hits = scanJsonlFile(logPath, canaries);
  if (hits.length > 0) {
    console.error(`canary linux runner: FAIL ${hits.length} canary hit(s)`);
    process.exit(1);
  }
  if (code !== 0) {
    console.error(`canary linux runner: CLI exited ${code}`);
    process.exit(code ?? 1);
  }
  console.log(
    "canary linux runner: PASS no canary reached the recording stand-ins",
  );
}
