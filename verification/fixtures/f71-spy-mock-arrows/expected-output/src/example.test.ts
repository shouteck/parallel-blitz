import { vi } from "vitest";

declare const config: { isEnabled: (feature: string) => boolean };
declare const mod: { Client: new () => object };

const mockIsEnabled = vi.spyOn(config, "isEnabled");
mockIsEnabled.mockImplementation((feature: string) => feature === "x");

const mockClient = vi.spyOn(mod, "Client");
mockClient.mockImplementation(function () {
  return {
    ready: true,
  };
});

const MockThing = vi.fn();
MockThing.mockImplementation(function () {
  return {
    made: true,
  };
});
