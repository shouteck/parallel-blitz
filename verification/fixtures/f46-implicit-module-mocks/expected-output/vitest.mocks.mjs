import { vi } from "vitest";

vi.mock("@scope/pkg", () => import("./src/__mocks__/@scope/pkg/index.ts"));
vi.mock("@scope/pkg/sub", () => import("./src/__mocks__/@scope/pkg/sub.ts"));
vi.mock("pkg");
