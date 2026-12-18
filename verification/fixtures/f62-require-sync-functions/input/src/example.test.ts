// cache deletion comment
delete require.cache[require.resolve("./dep")];
const afterCache = 1;

function load() {
  return require("./dep");
}

function loadPackage() {
  const leftpad = require("leftpad");
  return leftpad;
}

function loadParts() {
  const { readFileSync } = require("node-fs-not-real");
  return readFileSync;
}

test("uses helpers", () => {
  expect(load()).toBeDefined();
  expect(loadPackage()).toBeDefined();
  expect(loadParts()).toBeDefined();
});
