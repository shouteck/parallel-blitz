// Collects the public repositories migrated with Parallel Blitz into
// docs/stats/migrations.json, the data behind the README chart.
//
// Two sources:
//   1. Merged pull requests whose description keeps the footer line that
//      Parallel Blitz writes ("Migrated with [Parallel Blitz](...)"), found
//      with GitHub search.
//   2. docs/stats/registry.json: an opt-in list of merged pull requests without
//      the footer.
//
// Each repository counts once, at its first merged migration. Stars are the
// repository's current count.
//
// Usage: GITHUB_TOKEN=... node scripts/stats/collect.mjs
// (locally: GITHUB_TOKEN=$(gh auth token) node scripts/stats/collect.mjs)
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const registryFile = path.join(root, "docs", "stats", "registry.json");
const dataFile = path.join(root, "docs", "stats", "migrations.json");

const FOOTER =
  /Migrated with \[Parallel Blitz\]\(https:\/\/github\.com\/shouteck\/parallel-blitz(?:-action)?\/?\)/;
const SEARCH = '"Migrated with Parallel Blitz" is:pr is:merged';
// Repositories of the project itself (test forks and sandboxes) never count.
const EXCLUDED_OWNERS = new Set(["shouteck"]);

const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? "";
if (token === "") {
  console.error(
    "collect: set GITHUB_TOKEN (search needs an authenticated request)",
  );
  process.exit(2);
}

async function github(url) {
  const response = await fetch(new URL(url, "https://api.github.com"), {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
      "user-agent": "parallel-blitz-stats",
    },
  });
  if (!response.ok)
    throw new Error(`GitHub ${String(response.status)} for ${url}`);
  return response.json();
}

const repoOf = (url) => {
  const match = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url);
  if (match === null) throw new Error(`not a pull request URL: ${url}`);
  return { owner: match[1], name: match[2], number: Number(match[3]) };
};

const found = new Map(); // repo full name (lower case) -> entry

function add(entry) {
  const owner = entry.repo.split("/")[0].toLowerCase();
  if (EXCLUDED_OWNERS.has(owner)) return;
  const key = entry.repo.toLowerCase();
  const existing = found.get(key);
  if (existing === undefined || entry.mergedAt < existing.mergedAt)
    found.set(key, entry);
}

// 1. Footer search (the search API returns at most 1,000 results per query).
for (let page = 1; page <= 10; page += 1) {
  const result = await github(
    `/search/issues?q=${encodeURIComponent(SEARCH)}&per_page=100&page=${String(page)}`,
  );
  for (const item of result.items) {
    if (!FOOTER.test(item.body ?? "")) continue;
    const { owner, name } = repoOf(item.html_url);
    add({
      repo: `${owner}/${name}`,
      pr: item.html_url,
      mergedAt: item.pull_request.merged_at,
      source: "footer",
    });
  }
  if (result.items.length < 100) break;
}

// 2. Opt-in registry.
const registry = JSON.parse(await fs.readFile(registryFile, "utf8"));
for (const { pr } of registry.migrations) {
  const { owner, name, number } = repoOf(pr);
  const pull = await github(`/repos/${owner}/${name}/pulls/${String(number)}`);
  if (pull.merged_at === null) {
    console.error(`collect: skipping ${pr}: not merged`);
    continue;
  }
  add({
    repo: pull.base.repo.full_name,
    pr: pull.html_url,
    mergedAt: pull.merged_at,
    source: "registry",
  });
}

// Current stars; a repository that is gone or private no longer counts.
const repositories = [];
for (const entry of found.values()) {
  try {
    const repo = await github(`/repos/${entry.repo}`);
    if (repo.private === true) continue;
    repositories.push({
      ...entry,
      repo: repo.full_name,
      stars: repo.stargazers_count,
    });
  } catch (error) {
    console.error(`collect: skipping ${entry.repo}: ${error.message}`);
  }
}
repositories.sort(
  (a, b) =>
    a.mergedAt.localeCompare(b.mergedAt) || a.repo.localeCompare(b.repo),
);

const data = {
  schema: "parallel-blitz/stats@1",
  generated: new Date().toISOString().slice(0, 10),
  totals: {
    repositories: repositories.length,
    stars: repositories.reduce((sum, entry) => sum + entry.stars, 0),
  },
  repositories,
};
await fs.writeFile(dataFile, `${JSON.stringify(data, null, 2)}\n`);
console.log(
  `collect: ${String(data.totals.repositories)} repositories, ${String(data.totals.stars)} stars`,
);
