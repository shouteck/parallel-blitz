import { spawn } from "node:child_process";

import type { Exec, ExecRequest, ExecResult } from "../contracts/index.js";

const OUTPUT_LIMIT_BYTES = 1024 * 1024;
const KILL_GRACE_MS = 1000;

function appendBounded(current: string, chunk: Buffer): string {
  if (current.length >= OUTPUT_LIMIT_BYTES) return current;
  const remaining = OUTPUT_LIMIT_BYTES - current.length;
  return current + chunk.toString("utf8", 0, remaining);
}

function spawnFailure(error: Error): ExecResult {
  return {
    code: null,
    stdout: "",
    stderr: error.message,
    timedOut: false,
  };
}

function runProcess(req: ExecRequest): Promise<ExecResult> {
  const [command, ...args] = req.argv;
  if (command === undefined || command === "") {
    throw new TypeError("exec requires a non-empty argv");
  }

  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, {
        cwd: req.cwd,
        env: { ...req.env },
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      resolve(
        spawnFailure(error instanceof Error ? error : new Error(String(error))),
      );
      return;
    }

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let spawnError: Error | null = null;
    let settled = false;
    let killAgain: NodeJS.Timeout | undefined;

    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (killAgain !== undefined) clearTimeout(killAgain);
      resolve({
        code,
        stdout,
        stderr: spawnError === null ? stderr : `${stderr}${spawnError.message}`,
        timedOut,
      });
    };

    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      killAgain = setTimeout(() => {
        child.kill("SIGKILL");
      }, KILL_GRACE_MS);
      killAgain.unref();
    }, req.timeoutMs);
    timeout.unref();

    child.stdout.on("data", (chunk: Buffer) => {
      stdout = appendBounded(stdout, chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = appendBounded(stderr, chunk);
    });
    child.once("error", (error) => {
      spawnError = error;
    });
    child.once("close", (code) => {
      finish(code);
    });
  });
}

export function makeExec(): Exec {
  return {
    run: runProcess,
  };
}
