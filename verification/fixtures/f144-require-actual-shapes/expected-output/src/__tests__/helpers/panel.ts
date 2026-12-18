import { vi } from "vitest";

export const helperRealFs = await vi.importActual<typeof import("fs")>("fs");
