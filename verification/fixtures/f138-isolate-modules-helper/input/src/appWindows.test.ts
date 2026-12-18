type AppWindows = typeof import("./appWindows").default;

function loadAppWindows(openWindows): {
  appWindows: AppWindows;
  listeners: Record<string, unknown>;
} {
  const listeners = {};
  Object.assign(chrome, {
    windows: {
      getAll: jest.fn(() => Promise.resolve(openWindows)),
    },
  });
  let appWindows!: AppWindows;
  jest.isolateModules(() => {
    appWindows = jest.requireActual("./appWindows").default;
  });
  return { appWindows, listeners };
}

test("initializes app windows", async () => {
  const { appWindows } = loadAppWindows([{ id: 1 }]);
  await appWindows.init();
  expect(chrome.windows.getAll).toHaveBeenCalled();
});

test("does not initialize when disabled", () => {
  globalThis.HAS_APP_WINDOWS = false;
  const { appWindows } = loadAppWindows([]);
  expect(appWindows.enabled).toBe(false);
});
