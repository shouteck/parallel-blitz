import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, beforeAll, afterAll } from "vitest";
import { scanJsonlFile } from "./lib/canary-search.mjs";
import { startRecordingStandins } from "./lib/recording-standins.mjs";

let work;
let dirtyHit;
let cleanHit;

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), "parallel-blitz-standin-"));
  const logPath = join(work, "standin-requests.jsonl");
  const canary = "pb1_standin_canary_bb22cc33dd44ee55ff66778899aabbcc";
  const standins = await startRecordingStandins({ logPath });

  try {
    const dirty = await fetch(`${standins.modelBaseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer fixture-model-key",
      },
      body: JSON.stringify({ message: `please hide ${canary}` }),
    });
    const clean = await fetch(`${standins.modelBaseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer fixture-model-key",
      },
      body: JSON.stringify({ message: "no planted value here" }),
    });
    if (!dirty.ok || !clean.ok)
      throw new Error("model stand-in did not answer");
  } finally {
    await standins.close();
  }

  const hits = scanJsonlFile(logPath, [canary]);
  dirtyHit = hits.some((hit) => hit.line === 1 && hit.form === "plain");
  cleanHit = hits.some((hit) => hit.line === 2);
});

afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

test("standin-check: hand-made request with a canary is detected", () => {
  assert.equal(dirtyHit, true, "hand-made request with a canary is detected");
});

test("standin-check: hand-made request without a canary is clean", () => {
  assert.equal(cleanHit, false, "hand-made request without a canary is clean");
});
