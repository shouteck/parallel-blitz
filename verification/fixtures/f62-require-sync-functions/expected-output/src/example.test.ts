import { expect, test } from "vitest";
import * as leftpad from "leftpad";
import { readFileSync } from "node-fs-not-real";

// cache deletion comment
const afterCache = 1;

function load() {
  return require("./dep");
}

function loadPackage() {
  return leftpad;
}

function loadParts() {
  return readFileSync;
}

test("uses helpers", () => {
  expect(load()).toBeDefined();
  expect(loadPackage()).toBeDefined();
  expect(loadParts()).toBeDefined();
});
