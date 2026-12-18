#!/usr/bin/env node
// Holdout identities must never be committed. Point this at a private manifest outside the repository:
// PARALLEL_BLITZ_HOLDOUT_MANIFEST=C:/path/private-holdouts.json node verification/holdouts/run.mjs
import fs from "node:fs/promises";

const manifestPath = process.env.PARALLEL_BLITZ_HOLDOUT_MANIFEST;
if (!manifestPath) {
  console.error(
    "Refusing to run: PARALLEL_BLITZ_HOLDOUT_MANIFEST is not set. Holdout names stay outside this repository.",
  );
  process.exit(2);
}
const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
if (!Array.isArray(manifest.repos) || manifest.repos.length === 0) {
  console.error(
    "Private holdout manifest must contain a non-empty repos array.",
  );
  process.exit(2);
}
console.error(
  `Private manifest accepted with ${manifest.repos.length} holdouts. Execution is wired after the Runner CLI lands; no identities are printed.`,
);
