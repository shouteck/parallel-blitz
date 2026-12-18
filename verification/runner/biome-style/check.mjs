import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeExec } from "../../../dist/runner/exec.js";
import { applyStyle, captureStyle } from "../../../dist/runner/style.js";

const stub = `#!/usr/bin/env node
import fs from 'node:fs';
const log=process.env.BIOME_LOG;
const args=process.argv.slice(2);
fs.appendFileSync(log,JSON.stringify({cwd:process.cwd(),args})+'\\n');
const files=args.filter((a)=>!a.startsWith('-')&&!['format'].includes(a));
if(args.includes('--write')){
  for(const file of files) fs.writeFileSync(file,fs.readFileSync(file,'utf8').replaceAll('bad_format','good_format'));
  process.exit(0);
}
process.exit(files.some((file)=>fs.existsSync(file)&&fs.readFileSync(file,'utf8').includes('unclean_format'))?1:0);
`;
function fixture(name, config, installBiome = true) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), `pb-biome-${name}-`)),
  );
  const packageRoot = path.join(root, "packages", "a");
  fs.mkdirSync(path.join(packageRoot, "src"), { recursive: true });
  const biomePackage = path.join(root, "node_modules", "@biomejs", "biome");
  fs.mkdirSync(path.join(root, "node_modules", ".bin"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "node_modules", ".bin", "biome"),
    "#!/bin/sh\nexit 1\n",
  );
  if (installBiome) {
    fs.mkdirSync(path.join(biomePackage, "bin"), { recursive: true });
    fs.writeFileSync(
      path.join(biomePackage, "package.json"),
      JSON.stringify({ bin: { biome: "bin/biome" } }),
    );
    fs.writeFileSync(path.join(biomePackage, "bin", "biome"), stub);
  }
  fs.writeFileSync(
    path.join(packageRoot, "package.json"),
    '{"name":"a","private":true}\n',
  );
  if (config !== null)
    fs.writeFileSync(path.join(root, "biome.json"), JSON.stringify(config));
  const log = path.join(root, "biome-log.jsonl");
  return { root, packageRoot, log };
}
async function runCase(config, initial, migrated, installBiome = true) {
  const { root, packageRoot, log } = fixture("case", config, installBiome);
  const file = "src/one.test.ts";
  fs.writeFileSync(path.join(packageRoot, file), initial);
  const plan = { editable: { tests: [file], setup: [], config: [], meta: [] } };
  const exec = makeExec();
  const env = { env: { BIOME_LOG: log } };
  const baseline = await captureStyle(packageRoot, plan, exec, env, root);
  fs.writeFileSync(path.join(packageRoot, file), migrated);
  const styled = await applyStyle({
    repoRoot: packageRoot,
    gitRoot: root,
    plan,
    exec,
    env,
    baseline,
    changedFiles: [file],
    stopped: [],
    secretValues: [],
  });
  const text = fs.readFileSync(path.join(packageRoot, file), "utf8");
  const writes = fs.existsSync(log)
    ? fs
        .readFileSync(log, "utf8")
        .trim()
        .split(/\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter((row) => row.args.includes("--write"))
    : [];
  fs.rmSync(root, { recursive: true, force: true });
  return { baseline, text, writes, styled, root };
}
let clean;
let unclean;
let noConfig;
let missing;
let disabled;
beforeAll(async () => {
  clean = await runCase(
    { formatter: { enabled: true } },
    "test('clean',()=>{});\n",
    "bad_format;\n",
  );

  unclean = await runCase(
    { formatter: { enabled: true } },
    "unclean_format;\n",
    "unclean_format;\nbad_format;\n",
  );

  noConfig = await runCase(null, "clean\n", "bad_format;\n");

  missing = await runCase(
    { formatter: { enabled: true } },
    "clean\n",
    "bad_format;\n",
    false,
  );

  disabled = await runCase(
    { formatter: { enabled: false } },
    "clean\n",
    "bad_format;\n",
  );
});

test("biome-style: (a) biome is active", () => {
  assert.ok(clean.baseline.biomeActive, "(a) biome was not active");
});

test("biome-style: (b) the clean file is biome-formatted", () => {
  assert.equal(
    clean.text,
    "good_format;\n",
    `(b) clean file was not biome-formatted: ${clean.text}`,
  );
});

test("biome-style: (c) write uses the git-root-relative path", () => {
  assert.ok(
    clean.writes.length === 1 &&
      clean.writes[0].cwd === clean.root &&
      clean.writes[0].args.includes("packages/a/src/one.test.ts"),
    `(c) write did not use the git-root-relative path: ${JSON.stringify(clean.writes)}`,
  );
});

test("biome-style: (d) the unclean baseline file is left unchanged", () => {
  assert.ok(
    unclean.text === "unclean_format;\nbad_format;\n" &&
      unclean.writes.length === 0,
    `(d) unclean baseline file was reformatted: ${JSON.stringify({ text: unclean.text, writes: unclean.writes })}`,
  );
});

test("biome-style: (e) biome does not run without a biome config", () => {
  assert.ok(
    !noConfig.baseline.biomeActive &&
      noConfig.text === "bad_format;\n" &&
      noConfig.writes.length === 0,
    "(e) biome ran without a biome config",
  );
});

test("biome-style: (g) biome does not run without an installed @biomejs/biome package", () => {
  assert.ok(
    !missing.baseline.biomeActive &&
      missing.text === "bad_format;\n" &&
      missing.writes.length === 0,
    "(g) biome ran without an installed @biomejs/biome package",
  );
});

test("biome-style: (f) biome does not run with formatter.enabled false", () => {
  assert.ok(
    !disabled.baseline.biomeActive &&
      disabled.text === "bad_format;\n" &&
      disabled.writes.length === 0,
    "(f) biome ran with formatter.enabled false",
  );
});
