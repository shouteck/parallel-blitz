// Parallel corpus measurement with worker threads. Each worker loads the
// engine build once and processes items it is handed; results are identical
// to the serial lib/engine.mjs functions (the same code runs in the worker).
import os from "node:os";
import { Worker } from "node:worker_threads";

const WORKER = new URL("./pool-worker.mjs", import.meta.url);

export function defaultWorkers() {
  const fromEnv = Number(process.env.PARALLEL_BLITZ_GOVERNANCE_WORKERS);
  if (Number.isInteger(fromEnv) && fromEnv > 0) return fromEnv;
  return Math.max(1, os.availableParallelism() - 1);
}

/**
 * Runs `task` (see pool-worker.mjs) for each item on a build.
 * Results map item id to { out, blocked, threw, fired[, idempotent] }.
 */
export async function runPool(buildDir, items, task, options = {}) {
  const workers = Math.min(options.workers ?? defaultWorkers(), items.length);
  const results = new Map();
  if (items.length === 0) return results;
  const queue = items.map((item, index) => ({ item, index }));
  await Promise.all(
    Array.from(
      { length: workers },
      () =>
        new Promise((resolve, reject) => {
          const worker = new Worker(WORKER, {
            workerData: {
              buildDir,
              task,
              disabledRules: options.disabledRules ?? null,
            },
          });
          const next = () => {
            const job = queue.shift();
            if (job === undefined) {
              void worker.terminate().then(() => {
                resolve();
              });
              return;
            }
            worker.postMessage(job.item);
          };
          worker.on("message", (message) => {
            if (message.ready) {
              next();
              return;
            }
            results.set(message.id, message.result);
            next();
          });
          worker.on("error", reject);
        }),
    ),
  );
  return results;
}
