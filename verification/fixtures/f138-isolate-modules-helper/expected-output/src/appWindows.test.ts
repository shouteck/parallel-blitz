import { expect, test, vi } from "vitest";

type AppWindows = typeof import("./appWindows").default;

async function loadAppWindows(openWindows): Promise<{
  appWindows: AppWindows;
  listeners: Record<string, unknown>;
}> {
  const listeners = {};
  Object.assign(chrome, {
    windows: {
      getAll: vi.fn(() => Promise.resolve(openWindows)),
    },
  });
  vi.resetModules();
  const appWindows: AppWindows = (
    await vi.importActual<typeof import("./appWindows")>("./appWindows")
  ).default;
  return { appWindows, listeners };
}

test("initializes app windows", async () => {
  const { appWindows } = await loadAppWindows([{ id: 1 }]);
  await appWindows.init();
  expect(chrome.windows.getAll).toHaveBeenCalled();
});

test("does not initialize when disabled", async () => {
  globalThis.HAS_APP_WINDOWS = false;
  const { appWindows } = await loadAppWindows([]);
  expect(appWindows.enabled).toBe(false);
});
