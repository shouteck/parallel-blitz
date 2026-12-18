import { vi } from "vitest";

export function makeStore() {
  return {
    get: vi.fn((k: string) => k),
    set: vi.fn(),
  };
}
