import { mock } from "jest-mock-extended";

export function makeService(): { get(): string } {
  return mock<{ get(): string }>();
}
