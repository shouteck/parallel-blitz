import { vi } from "vitest";

vi.mock("./cloud", () => ({
  CloudClient: vi.fn().mockImplementation(function () {
    return mockCloudClient;
  }),
  helper: vi.fn().mockImplementation(() => mockHelper),
}));

const mockFirebaseApp = vi.fn().mockImplementation(function () {
  return {
    ready: true,
  };
});
const CloudService = vi.fn(function () {
  return mockCloudService;
});
const lowercaseMock = vi.fn().mockImplementation(() => ({}));
