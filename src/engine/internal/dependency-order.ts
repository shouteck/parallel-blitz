function keysAreSorted(keys: readonly string[]): boolean {
  for (let index = 1; index < keys.length; index += 1) {
    if ((keys[index - 1] ?? "") >= (keys[index] ?? "")) return false;
  }
  return true;
}

export function setDependencyInOrder(
  record: Record<string, unknown>,
  name: string,
  version: string,
): void {
  if (Object.prototype.hasOwnProperty.call(record, name)) {
    record[name] = version;
    return;
  }

  const entries = Object.entries(record);
  const keys = entries.map(([key]) => key);
  if (!keysAreSorted(keys)) {
    record[name] = version;
    return;
  }

  const insertionIndex = entries.findIndex(([key]) => name < key);
  const at = insertionIndex === -1 ? entries.length : insertionIndex;
  entries.splice(at, 0, [name, version]);
  for (const key of keys) {
    Reflect.deleteProperty(record, key);
  }
  for (const [key, value] of entries) {
    record[key] = value;
  }
}
