const REDACTED = "[redacted]";

function percentEncodeLower(value: string): string {
  return encodeURIComponent(value).replace(/%[0-9A-F]{2}/g, (escape) =>
    escape.toLowerCase(),
  );
}

export function encodedSecretForms(value: string): readonly string[] {
  if (value === "") return [];
  const bytes = Buffer.from(value, "utf8");
  const base64 = bytes.toString("base64");
  const base64url = bytes.toString("base64url");
  return [
    value,
    base64,
    base64url,
    encodeURIComponent(value),
    percentEncodeLower(value),
  ];
}

function splitMatchEnd(text: string, form: string, start: number): number {
  let textIndex = start;
  let formIndex = 0;
  while (formIndex < form.length) {
    if (text[textIndex] !== form[formIndex]) return -1;
    textIndex += 1;
    formIndex += 1;
    if (formIndex === form.length) return textIndex;
    let whitespace = 0;
    while (
      whitespace < 8 &&
      textIndex < text.length &&
      /\s/.test(text[textIndex] ?? "")
    ) {
      textIndex += 1;
      whitespace += 1;
    }
  }
  return -1;
}

function redactWhitespaceSplit(text: string, form: string): string {
  if (form.length < 12 || /\s/.test(form)) return text;
  let out = text;
  let searchFrom = 0;
  for (;;) {
    let candidate = out.indexOf(form[0] ?? "", searchFrom);
    let end = -1;
    while (candidate !== -1) {
      end = splitMatchEnd(out, form, candidate);
      if (end !== -1) break;
      candidate = out.indexOf(form[0] ?? "", candidate + 1);
    }
    if (candidate === -1 || end === -1) return out;
    out = `${out.slice(0, candidate)}${REDACTED}${out.slice(end)}`;
    searchFrom = candidate + REDACTED.length;
  }
}

export function redactExactValues(
  text: string,
  secretValues: readonly string[],
): string {
  const forms = [
    ...new Set(secretValues.flatMap((value) => encodedSecretForms(value))),
  ]
    .filter((value) => value.length > 0)
    .sort((a, b) => b.length - a.length);
  let out = text;
  for (const form of forms) {
    out = out.split(form).join(REDACTED);
  }
  for (const form of forms) {
    out = redactWhitespaceSplit(out, form);
  }
  return out;
}
