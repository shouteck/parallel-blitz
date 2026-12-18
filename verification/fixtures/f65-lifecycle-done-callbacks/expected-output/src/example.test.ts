import { afterEach, beforeAll, beforeEach, vi } from "vitest";

declare const act: (callback: () => void) => void;
declare const startServer: (label: string) => void;

afterEach(() => {
  return new Promise<void>((resolve, reject) => {
    const done = (error?: unknown) => {
      if (error !== undefined) {
        reject(error);
      } else {
        resolve();
      }
    };

    act(() => {
      vi.runAllTimers();
      vi.useRealTimers();
      done();
    });
  });
});

beforeAll(() => {
  startServer("ready");
});

beforeEach(async (done) => {
  await Promise.resolve();
  done();
});
