// Read the Node version a repository states, from engines.node in
// package.json or the .nvmrc / .node-version files, and tell whether the
// running version is a problem for it.

import { readFile } from "node:fs/promises";
import path from "node:path";

import { nodeRangeAccepts } from "./node-range.js";

export interface StatedNode {
  readonly source: "engines.node" | ".nvmrc" | ".node-version";
  readonly text: string;
}

const ANSI_ESCAPE = /\u001b\[[^a-zA-Z]*[a-zA-Z]/g;
const CONTROL_CHARS = /[\u0000-\u001f]/g;

// strip ANSI escape sequences (ESC [ ... letter) and every character below
// U+0020, trim, keep the first 60 characters
function cleanText(raw: string): string {
  return raw
    .replace(ANSI_ESCAPE, "")
    .replace(CONTROL_CHARS, "")
    .trim()
    .slice(0, 60);
}

async function readTextFile(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

async function fromEngines(repoRoot: string): Promise<string | null> {
  const content = await readTextFile(path.join(repoRoot, "package.json"));
  if (content === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const engines = (parsed as { engines?: unknown }).engines;
  if (typeof engines !== "object" || engines === null) return null;
  const node = (engines as { node?: unknown }).node;
  if (typeof node !== "string" || node.trim() === "") return null;
  return node;
}

// the first line that isn't empty once everything from `#` on is cut and it
// is trimmed; a missing file gives nothing
async function fromVersionFile(
  repoRoot: string,
  name: string,
): Promise<string | null> {
  const content = await readTextFile(path.join(repoRoot, name));
  if (content === null) return null;
  for (const line of content.split("\n")) {
    const cut = line.replace(/#.*/, "").trim();
    if (cut !== "") return cut;
  }
  return null;
}

export async function readStatedNode(
  repoRoot: string,
): Promise<StatedNode | null> {
  const engines = await fromEngines(repoRoot);
  if (engines !== null) {
    return { source: "engines.node", text: cleanText(engines) };
  }
  const nvmrc = await fromVersionFile(repoRoot, ".nvmrc");
  if (nvmrc !== null) {
    return { source: ".nvmrc", text: cleanText(nvmrc) };
  }
  const nodeVersion = await fromVersionFile(repoRoot, ".node-version");
  if (nodeVersion !== null) {
    return { source: ".node-version", text: cleanText(nodeVersion) };
  }
  return null;
}

export function statedNodeProblem(
  stated: StatedNode | null,
  version: string,
): string | null {
  if (stated === null) return null;
  if (stated.source === "engines.node") {
    const accepts = nodeRangeAccepts(stated.text, version);
    if (accepts === true) return null;
    if (accepts === false) {
      return `engines.node asks for Node ${stated.text}, this is v${version}`;
    }
    return `engines.node asks for Node ${stated.text}, which parallel-blitz can't read`;
  }
  if (/^(lts\/.+|node|stable|current)$/i.test(stated.text)) return null;
  const numeric = /^v?(\d{1,3})(\.\d+){0,2}$/.exec(stated.text);
  if (numeric !== null) {
    const askedMajor = numeric[1];
    const versionMajor = version.split(".")[0];
    if (askedMajor === versionMajor) return null;
    return `${stated.source} asks for Node ${stated.text}, this is v${version}`;
  }
  return `${stated.source} asks for Node ${stated.text}, which parallel-blitz can't read`;
}
