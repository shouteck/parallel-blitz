import type { RunEnv } from "../contracts/index.js";
import { scrubEnvironment } from "./env.js";
import { hardenedGitArgs, hardenedGitEnv } from "./git.js";
import { sanitizePublicText as sanitizePublicTextImpl } from "./public-text.js";

export function scrubEnv(
  env: NodeJS.ProcessEnv,
  purpose: "install" | "test" = "test",
): RunEnv {
  return scrubEnvironment(env, purpose);
}

export function sanitizePublicText(
  text: string,
  opts: {
    readonly secretValues: readonly string[];
    readonly maxLength?: number;
  },
): string {
  return sanitizePublicTextImpl(text, opts);
}

export function gitArgs(args: readonly string[]): string[] {
  return hardenedGitArgs(args);
}

export function gitEnv(env: RunEnv): RunEnv {
  return hardenedGitEnv(env);
}
