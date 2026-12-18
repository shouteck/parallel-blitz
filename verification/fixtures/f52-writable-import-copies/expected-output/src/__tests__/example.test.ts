import { expect, test, vi } from "vitest";
import dayjs from "../utils/dayjs";
import { named } from "../utils/named";
import * as ns from "../utils/ns";
import { mutable } from "../utils/mutable";
import * as star from "../utils/star";
import { mocked } from "../utils/mocked";
import { shadow } from "../utils/shadow";

vi.mock("../utils/dayjs", async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock("../utils/named", async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock("../utils/ns", async (importOriginal) => ({ ...(await importOriginal<object>()) }));

vi.mock("../utils/mocked", () => ({ mocked: false }));

test("writable imports", () => {
  dayjs = vi.fn();
  named = vi.fn();
  ns.flag = true;
  mutable = vi.fn();
  star.flag = true;
  mocked = vi.fn();
  expect(ns.flag).toBe(true);
});

function shadowed(shadow) {
  shadow = false;
}
