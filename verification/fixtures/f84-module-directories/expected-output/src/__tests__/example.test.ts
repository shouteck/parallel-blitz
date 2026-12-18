import { expect, test } from "vitest";
import { log } from "shared/log";
import { setting } from "settings";
import { format } from "util";

test("example", () => {
  expect(log("ok")).toBe("ok");
  expect(setting).toBe("enabled");
  expect(format("value")).toBe("value");
});
