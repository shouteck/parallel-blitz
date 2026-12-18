import { readFileSync } from "node:fs";

function percentEncodeLower(value) {
  return encodeURIComponent(value).replace(/%[0-9A-F]{2}/g, (part) =>
    part.toLowerCase(),
  );
}

export function encodedForms(value) {
  const bytes = Buffer.from(value, "utf8");
  return {
    plain: value,
    base64: bytes.toString("base64"),
    base64url: bytes.toString("base64url"),
    urlEncoded: encodeURIComponent(value),
    urlEncodedLowerHex: percentEncodeLower(value),
  };
}

export function findCanaryForms(text, canaries) {
  const hits = [];
  for (const canary of canaries) {
    for (const [form, encoded] of Object.entries(encodedForms(canary))) {
      if (encoded !== "" && text.includes(encoded)) {
        hits.push({ canary, form });
      }
    }
  }
  return hits;
}

function collectStrings(value, out) {
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const item of Object.values(value)) collectStrings(item, out);
  }
}

function decodedBase64Strings(text, depth = 0) {
  const out = [];
  if (depth >= 3) return out;
  for (const token of text.match(/[A-Za-z0-9+/=_-]{24,}/g) ?? []) {
    const normalized = token.replaceAll("-", "+").replaceAll("_", "/");
    if (normalized.length % 4 === 1) continue;
    const decoded = Buffer.from(normalized, "base64").toString("utf8");
    if (decoded.length > 0 && !decoded.includes("�")) {
      out.push(decoded, ...decodedBase64Strings(decoded, depth + 1));
    }
  }
  return out;
}

export function scanTextForCanaries(text, canaries) {
  const hits = [...findCanaryForms(text, canaries)];
  const strings = [];
  try {
    collectStrings(JSON.parse(text), strings);
  } catch {
    strings.push(text);
  }
  for (const value of strings) {
    hits.push(...findCanaryForms(value, canaries));
    for (const decoded of decodedBase64Strings(value)) {
      hits.push(...findCanaryForms(decoded, canaries));
    }
  }
  const seen = new Set();
  return hits.filter((hit) => {
    const key = `${hit.canary}\0${hit.form}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function scanJsonlFile(path, canaries) {
  const hits = [];
  const lines = readFileSync(path, "utf8").split(/\r?\n/);
  lines.forEach((line, index) => {
    if (line.trim() === "") return;
    for (const hit of scanTextForCanaries(line, canaries)) {
      hits.push({ line: index + 1, ...hit });
    }
  });
  return hits;
}
