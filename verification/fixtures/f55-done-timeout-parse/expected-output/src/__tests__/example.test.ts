import { describe, it } from "vitest";

describe("done wrappers", () => {
  it("times out", () => {
    return new Promise<void>((resolve, reject) => {
      const done = (error?: unknown) => {
        if (error !== undefined) {
          reject(error);
        } else {
          resolve();
        }
      };

      stream.subscribe({
        next: () => {
          done();
        },
        error: done,
      });
    });
  }, 10000);

  it("also waits", () => {
    return new Promise<void>((resolve, reject) => {
      const done = (error?: unknown) => {
        if (error !== undefined) {
          reject(error);
        } else {
          resolve();
        }
      };

      other.subscribe({
        next: () => {
          done();
        },
        error: done,
      });
    });
  });
});
