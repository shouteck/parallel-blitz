import { expect, it } from "vitest";

it("uses callback references", () => {
  return new Promise<void>((resolve, reject) => {
    const done = (error?: unknown) => {
      if (error !== undefined) {
        reject(error);
      } else {
        resolve();
      }
    };

    neurosity.focus().subscribe({
      next: (focus) => {
        expect(focus).toBe(true);
        done();
      },
      error: done,
    });
    errors.subscribe({
      next: () => {
        done(new Error("boom"));
      },
      error: done,
    });
  });
});
