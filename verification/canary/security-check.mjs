import assert from "node:assert/strict";
import { test } from "vitest";

const { scrubEnv, sanitizePublicText } = await import(
  new URL("../../dist/security/index.js", import.meta.url)
);

test("security-check: install environment keeps platform, registry and credentialess proxy settings only", () => {
  const installEnv = scrubEnv(
    {
      PATH: "bin",
      SYSTEMROOT: "C:/Windows",
      APPDATA: "C:/Users/example/AppData/Roaming",
      HTTPS_PROXY: "http://proxy.example:8080",
      HTTP_PROXY: "http://user:password@proxy.example:8080",
      npm_config_cache: "C:/cache/npm",
      NODE_AUTH_TOKEN: "fixture-registry-token",
      NPM_TOKEN: "fixture-npm-token",
      ANTHROPIC_API_KEY: "fixture-model-key",
      GITHUB_TOKEN: "fixture-github-token",
      PARALLEL_BLITZ_MODEL_API_KEY: "fixture-product-key",
    },
    "install",
  );
  assert.ok(
    installEnv.env.SYSTEMROOT === "C:/Windows" &&
      installEnv.env.APPDATA === "C:/Users/example/AppData/Roaming" &&
      installEnv.env.HTTPS_PROXY === "http://proxy.example:8080" &&
      installEnv.env.HTTP_PROXY === undefined &&
      installEnv.env.npm_config_cache === "C:/cache/npm" &&
      installEnv.env.NODE_AUTH_TOKEN === "fixture-registry-token" &&
      installEnv.env.NPM_TOKEN === "fixture-npm-token" &&
      installEnv.env.ANTHROPIC_API_KEY === undefined &&
      installEnv.env.GITHUB_TOKEN === undefined &&
      installEnv.env.PARALLEL_BLITZ_MODEL_API_KEY === undefined,
    "install environment keeps platform, registry and credentialess proxy settings only",
  );
});

test("security-check: test environment never keeps registry auth tokens", () => {
  const testEnv = scrubEnv({
    NODE_AUTH_TOKEN: "fixture-registry-token",
    NPM_TOKEN: "fixture-npm-token",
    SYSTEMROOT: "C:/Windows",
  });
  assert.ok(
    testEnv.env.NODE_AUTH_TOKEN === undefined &&
      testEnv.env.NPM_TOKEN === undefined &&
      testEnv.env.SYSTEMROOT === "C:/Windows",
    "test environment never keeps registry auth tokens",
  );
});

const publicSecret = "pb1_public_exact_AAbbCCdd001122334455";
const publicSecretBase64 = Buffer.from(publicSecret, "utf8").toString("base64");

test("security-check: sanitizePublicText redacts exact secret values", () => {
  const exactPublic = sanitizePublicText(`prefix ${publicSecret} suffix`, {
    secretValues: [publicSecret],
  });
  assert.ok(
    !exactPublic.includes(publicSecret) && exactPublic.includes("[redacted]"),
    "sanitizePublicText redacts exact secret values",
  );
});

test("security-check: sanitizePublicText redacts encoded secret values", () => {
  const encodedPublic = sanitizePublicText(
    `prefix ${publicSecretBase64} suffix`,
    {
      secretValues: [publicSecret],
    },
  );
  assert.ok(
    !encodedPublic.includes(publicSecretBase64) &&
      encodedPublic.includes("[redacted]"),
    "sanitizePublicText redacts encoded secret values",
  );
});

test("security-check: sanitizePublicText fails closed on secret shapes", () => {
  assert.equal(
    sanitizePublicText("failure sk-test-1234567890abcdefghij more", {
      secretValues: [],
    }),
    "[redacted: sensitive output]",
    "sanitizePublicText fails closed on secret shapes",
  );
});

test("security-check: sanitizePublicText strips ANSI/control characters and flattens whitespace", () => {
  const flattenedPublic = sanitizePublicText(
    "\u001b[31mline one\u001b[0m\nline\t two\u0007",
    { secretValues: [] },
  );
  assert.equal(
    flattenedPublic,
    "line one line two",
    "sanitizePublicText strips ANSI/control characters and flattens whitespace",
  );
});

test("security-check: sanitizePublicText caps oversized strings with ellipsis", () => {
  const cappedPublic = sanitizePublicText("x".repeat(300), {
    secretValues: [],
    maxLength: 50,
  });
  assert.ok(
    [...cappedPublic].length === 50 && cappedPublic.endsWith("..."),
    "sanitizePublicText caps oversized strings with ellipsis",
  );
});

test("security-check: sanitizePublicText passes benign error text through intact", () => {
  const benignPublic =
    "uses a custom matcher (`toBeCustom`) registered for Jest";
  assert.equal(
    sanitizePublicText(benignPublic, { secretValues: [] }),
    benignPublic,
    "sanitizePublicText passes benign error text through intact",
  );
});
