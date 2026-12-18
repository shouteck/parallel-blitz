// Source for the generated JavaScript action. Run `node action/build.mjs` after changing it.
function input(name) {
  const exact = `INPUT_${name.toUpperCase()}`;
  const underscored = exact.replaceAll("-", "_");
  return process.env[exact] ?? process.env[underscored] ?? "";
}

const githubToken = input("github-token");

if (githubToken !== "" && !process.env.GITHUB_TOKEN) {
  process.env.GITHUB_TOKEN = githubToken;
}
process.env.PARALLEL_BLITZ_EMBEDDED = "1";

// The workflow token cannot push changes to .github/workflows, so CI files are
// left alone unless a token with the workflow scope is supplied and
// edit-workflows is true.
if (input("edit-workflows") === "true") {
  process.env.PARALLEL_BLITZ_EDIT_WORKFLOWS = "true";
}
const pkg = input("package");
const args = ["run", ...(pkg === "" ? [] : [pkg]), "--pr"];

const { runCli } = await import("../dist/cli/run.js");

process.exitCode = await runCli([
  process.argv[0] ?? "node",
  "parallel-blitz",
  ...args,
]);
