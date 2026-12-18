import { spawn } from "node:child_process";

import type {
  Exec,
  ExecResult,
  RunEnv,
  RunReport,
} from "../contracts/index.js";
import { gitArgs, gitEnv } from "../security/index.js";

import type { PullRequestEvidence } from "./pr-body.js";
import { renderPullRequestBody } from "./pr-body.js";

const BRANCH = "parallel-blitz/jest-to-vitest";
const PR_TITLE = "Migrate Jest tests to Vitest";
const API_TIMEOUT_MS = 30_000;
const GIT_TIMEOUT_MS = 120_000;
const OUTPUT_LIMIT = 4 * 1024 * 1024;

// Provenance: adapted from omakase-box packages/box-bounty/gh-direct.ts and
// packages/box-bounty/github-auth.ts at commit e418296f4c2f3a3516196fadd8a46d5ef35b77d1
// (Apache-2.0 licence; see NOTICE). The adaptation keeps the credential-isolation shape:
// the token is never placed in argv, a file, or the generic child environment; API
// requests receive it only on the isolated child's stdin, and only the one git push
// child receives a credential-helper answer for github.com.
const GITHUB_CHILD = `
let input = '';
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', async () => {
  try {
    const call = JSON.parse(input);
    const answer = await fetch(call.url, {
      method: call.method,
      redirect: 'manual',
      signal: AbortSignal.timeout(call.timeout),
      headers: {
        authorization: 'Bearer ' + call.token,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'parallel-blitz',
        ...(call.body === null ? {} : { 'content-type': 'application/json' }),
      },
      ...(call.body === null ? {} : { body: call.body }),
    });
    const body = await answer.text();
    process.stdout.write(JSON.stringify({ status: answer.status, body }));
  } catch (error) {
    process.stdout.write(JSON.stringify({
      status: null,
      body: '',
      error: error instanceof Error ? error.message : String(error),
    }));
  }
});
`;

interface RepositoryName {
  readonly owner: string;
  readonly name: string;
}

interface GitHubAnswer {
  readonly status: number | null;
  readonly body: string;
  readonly error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRepository(repo: string): RepositoryName {
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(repo);
  if (match === null) {
    throw new Error(
      `publish.repo must be owner/repo, got ${JSON.stringify(repo)}`,
    );
  }
  const owner = match[1];
  const name = match[2];
  if (owner === undefined || name === undefined) {
    throw new Error("publish.repo must be owner/repo");
  }
  return { owner, name };
}

function appendBounded(current: string, chunk: Buffer): string {
  if (current.length >= OUTPUT_LIMIT) return current;
  return current + chunk.toString("utf8", 0, OUTPUT_LIMIT - current.length);
}

function isolatedEnvironment(): Record<string, string> {
  const systemRoot = process.env["SYSTEMROOT"];
  return systemRoot === undefined ? {} : { SYSTEMROOT: systemRoot };
}

function parseIsolatedAnswer(stdout: string): GitHubAnswer {
  const parsed: unknown = JSON.parse(stdout);
  if (!isRecord(parsed))
    throw new Error("GitHub API child returned malformed output");
  const status = parsed["status"];
  const body = parsed["body"];
  const error = parsed["error"];
  if (
    (typeof status !== "number" && status !== null) ||
    typeof body !== "string"
  ) {
    throw new Error("GitHub API child returned malformed output");
  }
  return {
    status,
    body,
    ...(typeof error === "string" ? { error } : {}),
  };
}

function runIsolatedGitHubRequest(input: {
  readonly token: string;
  readonly method: string;
  readonly url: string;
  readonly body: string | null;
}): Promise<GitHubAnswer> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", GITHUB_CHILD], {
      env: isolatedEnvironment(),
      shell: false,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    let stdout = "";
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error !== undefined) reject(error);
      else {
        try {
          resolve(parseIsolatedAnswer(stdout));
        } catch (parseError) {
          reject(
            parseError instanceof Error
              ? parseError
              : new Error(String(parseError)),
          );
        }
      }
    };
    const timeout = setTimeout(() => {
      child.kill("SIGTERM");
      finish(new Error("GitHub API request timed out"));
    }, API_TIMEOUT_MS + 2_000);
    timeout.unref();
    child.once("error", () => {
      finish(new Error("GitHub API child could not be started"));
    });
    child.stdout.on("data", (chunk: Buffer) => {
      stdout = appendBounded(stdout, chunk);
    });
    child.once("close", () => {
      finish();
    });
    child.stdin.end(
      JSON.stringify({
        token: input.token,
        method: input.method,
        url: input.url,
        body: input.body,
        timeout: API_TIMEOUT_MS,
      }),
    );
  });
}

async function githubRequest(input: {
  readonly token: string;
  readonly method: "GET" | "POST" | "PATCH";
  readonly endpoint: string;
  readonly body?: unknown;
}): Promise<{
  readonly status: number;
  readonly json: unknown;
  readonly raw: string;
}> {
  if (
    input.endpoint.includes("://") ||
    input.endpoint.includes("@") ||
    /(^|\/)\.\.(\/|$)/.test(input.endpoint)
  ) {
    throw new Error("refusing an unsafe GitHub API endpoint");
  }
  const answer = await runIsolatedGitHubRequest({
    token: input.token,
    method: input.method,
    url: `https://api.github.com/${input.endpoint.replace(/^\/+/, "")}`,
    body: input.body === undefined ? null : JSON.stringify(input.body),
  });
  if (answer.status === null) {
    throw new Error(answer.error ?? "GitHub could not be reached");
  }
  let json: unknown = null;
  if (answer.body !== "") {
    try {
      json = JSON.parse(answer.body);
    } catch {
      json = null;
    }
  }
  return { status: answer.status, json, raw: answer.body };
}

function apiMessage(json: unknown, raw: string): string {
  if (isRecord(json)) {
    const message = json["message"];
    if (typeof message === "string") return message;
    const errors = json["errors"];
    if (Array.isArray(errors) && isRecord(errors[0])) {
      const first = errors[0]["message"];
      if (typeof first === "string") return first;
    }
  }
  return raw.slice(0, 300);
}

function actionsPermissionMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("github actions") &&
    lower.includes("pull request") &&
    (lower.includes("not permitted") ||
      lower.includes("not allowed") ||
      lower.includes("permission"))
  );
}

function githubFailure(
  operation: string,
  status: number,
  json: unknown,
  raw: string,
): Error {
  const message = apiMessage(json, raw);
  if (actionsPermissionMessage(message)) {
    return new Error(
      `${operation} failed because GitHub Actions may not create pull requests. Enable "Allow GitHub Actions to create pull requests" (the repository or organization setting is labelled "Allow GitHub Actions to create and approve pull requests"). GitHub said: ${message}`,
    );
  }
  return new Error(
    `${operation} failed with GitHub HTTP ${String(status)}: ${message}`,
  );
}

function gitCredentialEnvironment(
  remoteUrl: string,
  token: string,
): Record<string, string> {
  if (!remoteUrl.startsWith("https://github.com/")) return {};
  const helper =
    '!f() { test "$1" = get && printf \'username=x-access-token\\npassword=%s\\n\' "$PARALLEL_BLITZ_GIT_TOKEN"; }; f';
  return {
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "credential.https://github.com.helper",
    GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: "credential.https://github.com.helper",
    GIT_CONFIG_VALUE_1: helper,
    GIT_TERMINAL_PROMPT: "0",
    PARALLEL_BLITZ_GIT_TOKEN: token,
  };
}

async function runGit(
  repoRoot: string,
  exec: Exec,
  env: Readonly<Record<string, string>>,
  args: readonly string[],
  timeoutMs = GIT_TIMEOUT_MS,
): Promise<ExecResult> {
  return exec.run({
    argv: ["git", ...gitArgs(args)],
    cwd: repoRoot,
    env,
    timeoutMs,
  });
}

function gitFailure(args: readonly string[], result: ExecResult): Error {
  const detail = (result.stderr.trim() !== "" ? result.stderr : result.stdout)
    .trim()
    .split(/\r?\n/)
    .slice(-6)
    .join("\n");
  return new Error(
    `git ${args.join(" ")} failed${detail === "" ? "" : `:\n${detail}`}`,
  );
}

async function mustGit(
  repoRoot: string,
  exec: Exec,
  env: Readonly<Record<string, string>>,
  args: readonly string[],
): Promise<ExecResult> {
  const result = await runGit(repoRoot, exec, env, args);
  if (result.code !== 0 || result.timedOut) throw gitFailure(args, result);
  return result;
}

async function commitMigration(input: {
  readonly repoRoot: string;
  readonly exec: Exec;
  readonly env: Readonly<Record<string, string>>;
  readonly commitPaths: readonly string[];
}): Promise<void> {
  const env = gitEnv({ env: input.env }).env;
  await mustGit(input.repoRoot, input.exec, env, ["switch", "-C", BRANCH]);
  for (let start = 0; start < input.commitPaths.length; start += 50) {
    await mustGit(input.repoRoot, input.exec, env, [
      "add",
      "--",
      ...input.commitPaths.slice(start, start + 50),
    ]);
  }
  const staged = await runGit(input.repoRoot, input.exec, env, [
    "diff",
    "--cached",
    "--quiet",
  ]);
  if (staged.code === 0) {
    throw new Error(
      "migration produced no repository changes; nothing to publish",
    );
  }
  if (staged.code !== 1 || staged.timedOut) {
    throw gitFailure(["diff", "--cached", "--quiet"], staged);
  }
  await mustGit(input.repoRoot, input.exec, env, [
    "-c",
    "user.name=parallel-blitz",
    "-c",
    "user.email=parallel-blitz[bot]@users.noreply.github.com",
    "commit",
    "-m",
    "Migrate Jest tests to Vitest",
  ]);
}

async function pushBranch(input: {
  readonly repoRoot: string;
  readonly exec: Exec;
  readonly env: RunEnv;
  readonly token: string;
  readonly remoteUrl: string;
}): Promise<void> {
  const refspec = `refs/heads/${BRANCH}:refs/heads/${BRANCH}`;
  const baseArgs = ["push", input.remoteUrl, refspec];
  const hardened = gitEnv(input.env);
  const credentialEnv = gitCredentialEnvironment(input.remoteUrl, input.token);
  const pushEnv = { ...hardened.env, ...credentialEnv };

  const attempt = async (extra: readonly string[]): Promise<ExecResult> => {
    const args = ["push", ...extra, input.remoteUrl, refspec];
    return runGit(input.repoRoot, input.exec, pushEnv, args);
  };

  const first = await attempt([]);
  if (first.code === 0 && !first.timedOut) return;
  const output = `${first.stdout}\n${first.stderr}`.toLowerCase();
  if (!output.includes("non-fast-forward") && !output.includes("fetch first")) {
    throw gitFailure(baseArgs, first);
  }
  // A rerun replaces the branch an earlier run pushed. The checkout has no
  // remote-tracking ref for it, so a bare --force-with-lease is rejected as
  // stale: read the branch's current commit and lease against that.
  const lsRemoteArgs = ["ls-remote", input.remoteUrl, `refs/heads/${BRANCH}`];
  const remote = await runGit(
    input.repoRoot,
    input.exec,
    pushEnv,
    lsRemoteArgs,
  );
  if (remote.code !== 0 || remote.timedOut)
    throw gitFailure(lsRemoteArgs, remote);
  const remoteSha = /^([0-9a-f]{40,64})\s/m.exec(remote.stdout)?.[1];
  if (remoteSha === undefined) throw gitFailure(baseArgs, first);
  const forced = await attempt([
    `--force-with-lease=refs/heads/${BRANCH}:${remoteSha}`,
  ]);
  if (forced.code !== 0 || forced.timedOut) throw gitFailure(baseArgs, forced);
}

function numberField(value: unknown, field: string): number | null {
  if (!isRecord(value)) return null;
  const found = value[field];
  return typeof found === "number" ? found : null;
}

function stringField(value: unknown, field: string): string | null {
  if (!isRecord(value)) return null;
  const found = value[field];
  return typeof found === "string" ? found : null;
}

function booleanField(value: unknown, field: string): boolean | null {
  if (!isRecord(value)) return null;
  const found = value[field];
  return typeof found === "boolean" ? found : null;
}

async function defaultBranch(
  token: string,
  repo: RepositoryName,
): Promise<string> {
  const answer = await githubRequest({
    token,
    method: "GET",
    endpoint: `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`,
  });
  if (answer.status !== 200) {
    throw githubFailure(
      "repository lookup",
      answer.status,
      answer.json,
      answer.raw,
    );
  }
  const branch = stringField(answer.json, "default_branch");
  if (branch === null || branch === "")
    throw new Error("GitHub did not return a default branch");
  return branch;
}

interface ExistingPull {
  readonly number: number;
  readonly nodeId: string;
  readonly draft: boolean;
  readonly url: string | null;
}

async function findOpenPull(
  token: string,
  repo: RepositoryName,
): Promise<ExistingPull | null> {
  const query = new URLSearchParams({
    state: "open",
    head: `${repo.owner}:${BRANCH}`,
  });
  const answer = await githubRequest({
    token,
    method: "GET",
    endpoint: `repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/pulls?${query.toString()}`,
  });
  if (answer.status !== 200) {
    throw githubFailure(
      "pull request lookup",
      answer.status,
      answer.json,
      answer.raw,
    );
  }
  if (!Array.isArray(answer.json) || !isRecord(answer.json[0])) return null;
  const number = numberField(answer.json[0], "number");
  const nodeId = stringField(answer.json[0], "node_id");
  if (number === null || nodeId === null) return null;
  return {
    number,
    nodeId,
    draft: booleanField(answer.json[0], "draft") ?? false,
    url: stringField(answer.json[0], "html_url"),
  };
}

async function updatePull(input: {
  readonly token: string;
  readonly repo: RepositoryName;
  readonly number: number;
  readonly body: string;
}): Promise<string> {
  const endpoint = `repos/${encodeURIComponent(input.repo.owner)}/${encodeURIComponent(input.repo.name)}/pulls/${String(input.number)}`;
  const payload = { title: PR_TITLE, body: input.body };
  const answer = await githubRequest({
    token: input.token,
    method: "PATCH",
    endpoint,
    body: payload,
  });
  if (answer.status !== 200) {
    throw githubFailure(
      "pull request update",
      answer.status,
      answer.json,
      answer.raw,
    );
  }
  return (
    stringField(answer.json, "html_url") ??
    `pull request #${String(input.number)}`
  );
}

function graphqlErrors(json: unknown): string | null {
  if (!isRecord(json)) return null;
  const errors: unknown = json["errors"];
  if (!Array.isArray(errors)) return null;
  const first: unknown = errors[0];
  if (isRecord(first) && typeof first["message"] === "string")
    return first["message"];
  return "GitHub GraphQL returned errors";
}

async function setPullDraftState(input: {
  readonly token: string;
  readonly nodeId: string;
  readonly draft: boolean;
}): Promise<void> {
  const mutation = input.draft
    ? "convertPullRequestToDraft"
    : "markPullRequestReadyForReview";
  const answer = await githubRequest({
    token: input.token,
    method: "POST",
    endpoint: "graphql",
    body: {
      query: `mutation($pullRequestId: ID!) { ${mutation}(input: {pullRequestId: $pullRequestId}) { pullRequest { isDraft } } }`,
      variables: { pullRequestId: input.nodeId },
    },
  });
  if (answer.status !== 200) {
    throw githubFailure(
      "pull request draft-state update",
      answer.status,
      answer.json,
      answer.raw,
    );
  }
  const errors = graphqlErrors(answer.json);
  if (errors !== null) {
    throw new Error(`pull request draft-state update failed: ${errors}`);
  }
}

async function updateExistingPull(input: {
  readonly token: string;
  readonly repo: RepositoryName;
  readonly existing: ExistingPull;
  readonly body: string;
  readonly draft: boolean;
}): Promise<string> {
  const url = await updatePull({
    token: input.token,
    repo: input.repo,
    number: input.existing.number,
    body: input.body,
  });
  if (input.existing.draft !== input.draft) {
    await setPullDraftState({
      token: input.token,
      nodeId: input.existing.nodeId,
      draft: input.draft,
    });
  }
  return url;
}

async function createOrUpdatePull(input: {
  readonly token: string;
  readonly repo: RepositoryName;
  readonly base: string;
  readonly body: string;
  readonly draft: boolean;
}): Promise<string> {
  const existing = await findOpenPull(input.token, input.repo);
  if (existing !== null) {
    return updateExistingPull({
      token: input.token,
      repo: input.repo,
      existing,
      body: input.body,
      draft: input.draft,
    });
  }

  const answer = await githubRequest({
    token: input.token,
    method: "POST",
    endpoint: `repos/${encodeURIComponent(input.repo.owner)}/${encodeURIComponent(input.repo.name)}/pulls`,
    body: {
      title: PR_TITLE,
      head: BRANCH,
      base: input.base,
      body: input.body,
      draft: input.draft,
    },
  });
  if (answer.status === 201) {
    return stringField(answer.json, "html_url") ?? "pull request created";
  }
  if (answer.status === 422) {
    const raced = await findOpenPull(input.token, input.repo);
    if (raced !== null) {
      return updateExistingPull({
        token: input.token,
        repo: input.repo,
        existing: raced,
        body: input.body,
        draft: input.draft,
      });
    }
  }
  throw githubFailure(
    "pull request creation",
    answer.status,
    answer.json,
    answer.raw,
  );
}

export async function publishPullRequest(input: {
  readonly repoRoot: string;
  readonly token: string;
  readonly repo: string;
  readonly report: RunReport;
  readonly evidence: PullRequestEvidence;
  readonly commitPaths: readonly string[];
  readonly exec: Exec;
  readonly env: RunEnv;
}): Promise<string> {
  if (input.token.trim() === "")
    throw new Error("GITHUB_TOKEN is required to publish a PR");
  const repo = parseRepository(input.repo);
  await commitMigration({
    repoRoot: input.repoRoot,
    exec: input.exec,
    env: input.env.env,
    commitPaths: input.commitPaths,
  });

  const base = await defaultBranch(input.token, repo);
  const remoteUrl = `https://github.com/${repo.owner}/${repo.name}.git`;
  await pushBranch({
    repoRoot: input.repoRoot,
    exec: input.exec,
    env: input.env,
    token: input.token,
    remoteUrl,
  });
  const body = renderPullRequestBody(input.report, input.evidence);
  const url = await createOrUpdatePull({
    token: input.token,
    repo,
    base,
    body,
    draft: input.report.outcome !== "green",
  });
  process.stderr.write(`pull request: ${url}\n`);
  return url;
}
