// Prints how the engine rewrites one test file, without running any tests.
// Usage: pnpm transform <test file> (builds first; reads dist/).
import { readFileSync } from "node:fs";
import path from "node:path";
import { transformTestSourceForCheck } from "../dist/engine/index.js";

const file = process.argv[2];
if (file === undefined) {
  console.error("usage: pnpm transform <test file>");
  process.exit(2);
}
const source = readFileSync(file, "utf8");
const result = transformTestSourceForCheck(
  source,
  path.relative(process.cwd(), path.resolve(file)),
);
if (result.blocked.length > 0) {
  console.error(`blocked: ${result.blocked.join("; ")}`);
  process.exit(1);
}
process.stdout.write(result.out);
for (const notice of result.notices) console.error(`notice: ${notice}`);
