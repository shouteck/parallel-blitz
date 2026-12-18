import assert from "node:assert/strict";
import { test } from "vitest";
import { transformTestSourceForCheck } from "../../../dist/engine/index.js";

const runTs = (source) =>
  transformTestSourceForCheck(source, "src/path.test.ts").out;
const runJs = (source) =>
  transformTestSourceForCheck(source, "src/fs.test.js").out;

const tsInput = `let stripNativeTrailingSlash: (p: string) => string;

describe('win32', () => {
  beforeAll(() => {
    const winPath = require('path').win32;
    jest.doMock('path', () => ({
      __esModule: true,
      default: winPath,
    }));
    stripNativeTrailingSlash = require('./path').stripNativeTrailingSlash;
  });

  it('strips', () => {
    expect(stripNativeTrailingSlash('a\\\\')).toBe('a');
  });
});

describe('posix', () => {
  beforeAll(() => {
    const posixPath = require('path').posix;
    jest.doMock('path', () => ({
      __esModule: true,
      default: posixPath,
    }));
    stripNativeTrailingSlash = require('./path').stripNativeTrailingSlash;
  });

  it('strips', () => {
    expect(stripNativeTrailingSlash('a/')).toBe('a');
  });
});
`;

const tsExpected = `import { beforeAll, describe, expect, it, vi } from 'vitest';

let stripNativeTrailingSlash: (p: string) => string;

describe('win32', () => {
  beforeAll(async () => {
    vi.doMock('path', async (importOriginal) => {
      const winPath = (await importOriginal<typeof import('path')>()).win32;
      return {
        __esModule: true,
        default: winPath,
      };
    });
    stripNativeTrailingSlash = (await import('./path')).stripNativeTrailingSlash;
  });

  it('strips', () => {
    expect(stripNativeTrailingSlash('a\\\\')).toBe('a');
  });
});

describe('posix', () => {
  beforeAll(async () => {
    vi.doMock('path', async (importOriginal) => {
      const posixPath = (await importOriginal<typeof import('path')>()).posix;
      return {
        __esModule: true,
        default: posixPath,
      };
    });
    stripNativeTrailingSlash = (await import('./path')).stripNativeTrailingSlash;
  });

  it('strips', () => {
    expect(stripNativeTrailingSlash('a/')).toBe('a');
  });
});
`;

test("domock-import-original: (a) TS member form folds both blocks into importOriginal", () => {
  assert.equal(runTs(tsInput), tsExpected);
});

test("domock-import-original: (a) output is stable on a second run", () => {
  assert.equal(runTs(tsExpected), tsExpected);
});

test("domock-import-original: (b) JS whole-module form uses importOriginal without a type argument", () => {
  const input = `beforeAll(() => {
  const realFs = require('fs');
  jest.doMock('fs', () => ({ ...realFs, readFileSync: jest.fn() }));
});
`;
  assert.equal(
    runJs(input),
    `import { beforeAll, vi } from 'vitest';

beforeAll(() => {
  vi.doMock('fs', async (importOriginal) => {
    const realFs = await importOriginal();
    return {
      ...realFs,
      readFileSync: vi.fn(),
    };
  });
});
`,
  );
});

// Negative cases keep the existing require-to-import output. "Today's output"
// is the import form the other rules produce: the require stays in front of
// the doMock as `(await import(...))` and the factory keeps its shape.
function assertImportForm(out, declaration, label) {
  assert.ok(
    out.includes(declaration),
    `${label}: expected the existing import form \`${declaration}\`:\n${out}`,
  );
  assert.ok(
    !out.includes("importOriginal"),
    `${label}: the require was folded into the factory:\n${out}`,
  );
}

test("domock-import-original: (c) id used after the doMock keeps the import form", () => {
  const out = runTs(`beforeAll(() => {
  const winPath = require('path').win32;
  jest.doMock('path', () => ({
    __esModule: true,
    default: winPath,
  }));
  expect(winPath.sep).toBe('\\\\');
});
`);
  assertImportForm(out, "const winPath = (await import('path')).win32;", "(c)");
  assert.ok(out.includes("vi.doMock('path', () => ({"), out);
  assert.ok(out.includes("expect(winPath.sep).toBe('\\\\');"), out);
});

test("domock-import-original: (d) non-built-in specifier keeps the import form", () => {
  const out = runTs(`beforeAll(() => {
  const x = require('./helper').x;
  jest.doMock('./helper', () => ({
    x,
  }));
});
`);
  assertImportForm(out, "const x = (await import('./helper')).x;", "(d)");
  assert.ok(out.includes("vi.doMock('./helper', () => ({"), out);
});

test("domock-import-original: (e) a statement between the require and the doMock keeps the import form", () => {
  const out = runTs(`beforeAll(() => {
  const winPath = require('path').win32;
  jest.resetModules();
  jest.doMock('path', () => ({
    __esModule: true,
    default: winPath,
  }));
});
`);
  assertImportForm(out, "const winPath = (await import('path')).win32;", "(e)");
  assert.ok(out.includes("vi.doMock('path', () => ({"), out);
});

test("domock-import-original: (f) a factory with a parameter keeps the import form", () => {
  const out = runTs(`beforeAll(() => {
  const winPath = require('path').win32;
  jest.doMock('path', (original) => ({
    __esModule: true,
    default: winPath,
    original,
  }));
});
`);
  assertImportForm(out, "const winPath = (await import('path')).win32;", "(f)");
  assert.ok(out.includes("vi.doMock('path', (original) => ({"), out);
});

test("domock-import-original: (g) a top-level require/doMock pair keeps today's output", () => {
  const out = runTs(`const winPath = require('path').win32;
jest.doMock('path', () => ({ __esModule: true, default: winPath }));
`);
  assert.equal(
    out,
    `import { vi } from 'vitest';

const winPath = require('path').win32;
vi.doMock('path', () => ({ __esModule: true, default: winPath }));
`,
  );
  assert.ok(!out.includes("importOriginal"), out);
  const declaration = out.indexOf("const winPath = ");
  const doMock = out.indexOf("vi.doMock('path'");
  assert.ok(declaration !== -1 && doMock > declaration, out);
});
