import dayjs from "../utils/dayjs";
import { named } from "../utils/named";
import * as ns from "../utils/ns";
import { mutable } from "../utils/mutable";
import * as star from "../utils/star";
import { mocked } from "../utils/mocked";
import { shadow } from "../utils/shadow";

jest.mock("../utils/mocked", () => ({ mocked: false }));

test("writable imports", () => {
  dayjs = jest.fn();
  named = jest.fn();
  ns.flag = true;
  mutable = jest.fn();
  star.flag = true;
  mocked = jest.fn();
  expect(ns.flag).toBe(true);
});

function shadowed(shadow) {
  shadow = false;
}
