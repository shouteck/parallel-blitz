// Worker for lib/pool.mjs. Tasks:
//   measure   traced run plus idempotence check
//   plain     untraced run (output and blocked state only)
//   traced    traced run without the idempotence check
//   recheck   idempotence of item.source (a previous output) only
import { parentPort, workerData } from "node:worker_threads";
import { isIdempotent, loadEngine, runItem } from "./engine.mjs";

const engine = await loadEngine(workerData.buildDir);
const disabledRules =
  workerData.disabledRules === null
    ? undefined
    : new Set(workerData.disabledRules);
const task = workerData.task;

parentPort.on("message", (item) => {
  let result;
  if (task === "measure") {
    const run = runItem(engine, item, { trace: true, disabledRules });
    result = {
      ...run,
      idempotent: run.blocked ? null : isIdempotent(engine, item, run.out),
    };
  } else if (task === "plain") {
    result = runItem(engine, item, { trace: false, disabledRules });
  } else if (task === "traced") {
    result = runItem(engine, item, { trace: true, disabledRules });
  } else if (task === "recheck") {
    result = { idempotent: isIdempotent(engine, item, item.source) };
  } else {
    throw new Error(`unknown task ${String(task)}`);
  }
  parentPort.postMessage({ id: item.id, result });
});
parentPort.postMessage({ ready: true });
