import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import { transformTestSourceForCheck } from "../../../dist/engine/index.js";
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hasStaticImport = (output, specifier) =>
  new RegExp(
    `^import\\s.+from\\s+["']${escapeRegExp(specifier)}["'];?$`,
    "m",
  ).test(output);
const transform = (source) =>
  transformTestSourceForCheck(source, "src/__tests__/example.test.ts").out;

let fixtureSource;
let converted;
let thingImport;
let defaultImport;
let builtinRequire;
let unchangedCases;

beforeAll(async () => {
  fixtureSource = `import { thing } from '../thing';
const safeRegex = require('safe-regex');
const path = require('path');

test('uses package and builtin requires', () => {
  expect(safeRegex(thing)).toBe(true);
  expect(path.join('a', 'b')).toBe('a/b');
});
`;

  converted = transform(fixtureSource);

  thingImport = converted.indexOf("import { thing } from '../thing';");

  defaultImport = converted.indexOf("import safeRegex from 'safe-regex';");

  builtinRequire = converted.indexOf("const path = require('path');");
});

test("require-default-import: fixture case produces the default import", () => {
  assert.ok(
    defaultImport !== -1,
    `fixture case did not produce the default import:\n${converted}`,
  );
});

test("require-default-import: default import comes after the existing import", () => {
  assert.ok(
    thingImport !== -1 && thingImport < defaultImport,
    `default import is not after the existing import:\n${converted}`,
  );
});

test("require-default-import: default import comes before the unchanged builtin require", () => {
  assert.ok(
    builtinRequire !== -1 && defaultImport < builtinRequire,
    `default import is not at the require statement's position, or the builtin require changed:\n${converted}`,
  );
});

test("require-default-import: case 4 case does not produce a static import", () => {
  unchangedCases = [
    {
      name: "jest.mock present",
      specifier: "pkg",
      source: `const x = require('pkg');
jest.mock('other');
`,
    },
    {
      name: "earlier top-level statement",
      specifier: "pkg",
      source: `process.env.X = '1';
const x = require('pkg');
`,
    },
    {
      name: "beforeAll callback",
      specifier: "pkg",
      source: `beforeAll(() => {
  const x = require('pkg');
  void x;
});
`,
    },
    {
      name: "destructured require",
      specifier: "pkg",
      source: `const { a } = require('pkg');
void a;
`,
    },
    {
      name: "relative require",
      specifier: "./x",
      source: `const x = require('./x');
void x;
`,
    },
  ];

  for (const testCase of unchangedCases) {
    const output = transform(testCase.source);
    assert.ok(
      !hasStaticImport(output, testCase.specifier),
      `${testCase.name} unexpectedly produced a static import:\n${output}`,
    );
  }
});
