import { test } from "vitest";

test("conditional done", () => {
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
        if (count === 2) {
          done();
        }
      },
    });
  });
});
