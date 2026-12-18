import { mock } from "vitest-mock-extended";

export function makeService(): { get(): string } {
  return mock<{ get(): string }>();
}
