/// <reference types="vitest/globals" />

import { vi } from "vitest";

vi.setConfig({
  testTimeout: 10000,
  hookTimeout: 10000,
});
