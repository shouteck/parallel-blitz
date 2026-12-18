import type { RunEnv } from "../contracts/index.js";
import { scanText } from "./secret-scan.js";

const EXACT_ALLOWLIST = new Set([
  "path",
  "home",
  "userprofile",
  "temp",
  "tmp",
  "ci",
  "lang",
  "tz",
  "systemroot",
  "windir",
  "comspec",
  "pathext",
  "appdata",
  "localappdata",
  "programdata",
  "xdg_cache_home",
  "xdg_config_home",
  "corepack_home",
  "pnpm_home",
  "npm_config_cache",
  "npm_config_userconfig",
]);

const SENSITIVE_NAME =
  /(?:^|_)(?:token|secret|key|password)(?:_|$)|(?:token|secret|key|password)/i;

function isSensitiveName(name: string): boolean {
  return SENSITIVE_NAME.test(name);
}

function isRegistryConfigName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower === "npm_config_registry" ||
    /^npm_config_@[a-z0-9][a-z0-9._-]*:registry$/.test(lower)
  );
}

function hasUrlUserInfo(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+(?::[^\s/@]*)?@/i.test(value);
}

function valueLooksSecret(value: string): boolean {
  return scanText("(environment)", value).length > 0 || hasUrlUserInfo(value);
}

function nodeOptionsIsClean(value: string): boolean {
  return !valueLooksSecret(value);
}

function isProxyName(name: string): boolean {
  return name === "http_proxy" || name === "https_proxy" || name === "no_proxy";
}

function isInstallRegistryAuthName(name: string): boolean {
  return name === "node_auth_token" || name === "npm_token";
}

function keep(
  name: string,
  value: string,
  purpose: "install" | "test",
): boolean {
  const lower = name.toLowerCase();
  if (lower.startsWith("parallel_blitz_")) return false;
  if (
    lower === "anthropic_api_key" ||
    lower === "github_token" ||
    lower === "gh_token"
  ) {
    return false;
  }

  if (purpose === "install" && isInstallRegistryAuthName(lower)) return true;
  if (isSensitiveName(name)) return false;
  if (EXACT_ALLOWLIST.has(lower)) return true;
  if (lower.startsWith("lc_")) return true;
  if (lower === "node_options") return nodeOptionsIsClean(value);
  if (isProxyName(lower)) return !hasUrlUserInfo(value);
  if (isRegistryConfigName(lower)) return !valueLooksSecret(value);
  return false;
}

// Installs and test runs inherit only the small environment they need. The
// caller's GitHub token and other credentials never enter child processes.
export function scrubEnvironment(
  env: NodeJS.ProcessEnv,
  purpose: "install" | "test" = "test",
): RunEnv {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (!keep(name, value, purpose)) continue;
    kept[name] = value;
  }
  return { env: kept };
}
