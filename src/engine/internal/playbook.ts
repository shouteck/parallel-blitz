import { promises as fs } from "node:fs";
import path from "node:path";
import type { Roadblock } from "../../contracts/index.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateRoadblock(value: unknown, file: string): Roadblock {
  if (!isRecord(value)) {
    throw new Error(`playbook record ${file} is not an object`);
  }
  const signature = value.signature;
  if (
    typeof value.id !== "string" ||
    !isRecord(signature) ||
    typeof signature.pattern !== "string" ||
    typeof signature.flags !== "string" ||
    typeof value.rootCause !== "string" ||
    typeof value.fixTemplate !== "string" ||
    typeof value.fixture !== "string" ||
    typeof value.source !== "string" ||
    (value.stopReason !== undefined && typeof value.stopReason !== "string") ||
    (value.matchSource !== undefined && typeof value.matchSource !== "boolean")
  ) {
    throw new Error(
      `playbook record ${file} is missing a required Roadblock field`,
    );
  }
  try {
    new RegExp(signature.pattern, signature.flags);
  } catch (error) {
    throw new Error(
      `playbook record ${file} has an invalid signature: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return {
    id: value.id,
    signature: {
      pattern: signature.pattern,
      flags: signature.flags,
    },
    ...(typeof value.stopReason === "string"
      ? { stopReason: value.stopReason }
      : {}),
    ...(typeof value.matchSource === "boolean"
      ? { matchSource: value.matchSource }
      : {}),
    rootCause: value.rootCause,
    fixTemplate: value.fixTemplate,
    fixture: value.fixture,
    source: value.source,
  };
}

async function playbookFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await playbookFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith(".json")) {
      files.push(full);
    }
  }
  return files.sort((a, b) => a.localeCompare(b));
}

export async function loadPlaybook(dir: string): Promise<Roadblock[]> {
  const records: Roadblock[] = [];
  for (const file of await playbookFiles(dir)) {
    const parsed = JSON.parse(await fs.readFile(file, "utf8")) as unknown;
    records.push(validateRoadblock(parsed, path.basename(file)));
  }
  return records;
}

export function matchRoadblock(
  runnerOutput: string,
  playbook: readonly Roadblock[],
  testSource?: string,
): Roadblock | null {
  for (const roadblock of playbook) {
    const subject = roadblock.matchSource === true ? testSource : runnerOutput;
    if (subject === undefined) {
      continue;
    }
    try {
      if (
        new RegExp(roadblock.signature.pattern, roadblock.signature.flags).test(
          subject,
        )
      ) {
        return roadblock;
      }
    } catch {
      continue;
    }
  }
  return null;
}
