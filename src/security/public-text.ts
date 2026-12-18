import { redactExactValues } from "./redaction.js";
import { scanText } from "./secret-scan.js";

const ANSI_CSI = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const ANSI_OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const ANSI_OTHER = /\u001b[@-_]/g;
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
const HIDDEN_UNICODE =
  /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\u2028\u2029\ufeff]/g;
const PUBLIC_REDACTION = "[redacted: sensitive output]";

function flattenPublicText(text: string): string {
  return text
    .replace(ANSI_OSC, "")
    .replace(ANSI_CSI, "")
    .replace(ANSI_OTHER, "")
    .replace(HIDDEN_UNICODE, "")
    .replace(CONTROL, "")
    .replace(/\s+/g, " ")
    .trim();
}

function capCharacters(text: string, maxLength: number): string {
  const limit = Math.max(0, Math.floor(maxLength));
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  if (limit === 0) return "";
  if (limit <= 3) return ".".repeat(limit);
  return `${chars.slice(0, limit - 3).join("")}...`;
}

// Text that can be shown in reports, pull requests and CLI output. Unlike the
// payload redactor, a remaining secret shape is fail-closed: public text has no
// need to preserve the surrounding diagnostic when a secret may be embedded in it.
export function sanitizePublicText(
  text: string,
  opts: {
    readonly secretValues: readonly string[];
    readonly maxLength?: number;
  },
): string {
  const flattened = flattenPublicText(text);
  const redacted = redactExactValues(flattened, opts.secretValues);
  if (scanText("(public-output)", redacted).length > 0) {
    return PUBLIC_REDACTION;
  }
  return capCharacters(redacted, opts.maxLength ?? 240);
}
