import { jest } from "@jest/globals";

export function makeStore() {
  return {
    get: jest.fn((k: string) => k),
    set: jest.fn(),
  };
}
