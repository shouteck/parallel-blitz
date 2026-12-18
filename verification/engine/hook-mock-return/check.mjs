import assert from "node:assert/strict";
import { beforeAll, test } from "vitest";
import { transformTestSourceForCheck } from "../../../dist/engine/index.js";

const transform = (source) =>
  transformTestSourceForCheck(source, "src/example.test.ts");
const run = (source) => transform(source).out;

let forestry;
let tabbed;
let spaced;
let beforeAllResult;
let asyncArrow;
let clearAllMocks;
let afterEachResult;

beforeAll(() => {
  forestry = run(`beforeEach(() => mockedPost.mockReset());
`);

  tabbed = run(`describe("x", () => {
	beforeEach(() => mockedPost.mockReset());
});
`);

  spaced = run(`describe("x", () => {
  beforeEach(() => mockedPost.mockReset());
});
`);

  beforeAllResult = run(`beforeAll(() => mockedPost.mockClear());
`);

  asyncArrow = run(`beforeEach(async () => mockedPost.mockReset());
`);

  clearAllMocks = run(`beforeEach(() => vi.clearAllMocks());
`);

  afterEachResult = run(`afterEach(() => mockedPost.mockReset());
`);
});

test("hook-mock-return: the ForestryApi concise beforeEach becomes a block", () => {
  assert.equal(
    forestry,
    `import { beforeEach } from 'vitest';

beforeEach(() => {
  mockedPost.mockReset();
});
`,
    `forestry output:\n${forestry}`,
  );
});

test("hook-mock-return: tab indentation is preserved", () => {
  assert.equal(
    tabbed,
    `import { beforeEach, describe } from "vitest";

describe("x", () => {
	beforeEach(() => {
		mockedPost.mockReset();
	});
});
`,
    `tabbed output with whitespace shown:\n${tabbed.replaceAll("\t", "<TAB>")}`,
  );
});

test("hook-mock-return: space indentation is preserved", () => {
  assert.equal(
    spaced,
    `import { beforeEach, describe } from "vitest";

describe("x", () => {
  beforeEach(() => {
    mockedPost.mockReset();
  });
});
`,
    `spaced output:\n${spaced}`,
  );
});

test("hook-mock-return: beforeAll mock-clearing methods become blocks", () => {
  assert.equal(
    beforeAllResult,
    `import { beforeAll } from 'vitest';

beforeAll(() => {
  mockedPost.mockClear();
});
`,
    `beforeAll output:\n${beforeAllResult}`,
  );
});

test("hook-mock-return: async arrows are unchanged", () => {
  assert.equal(
    asyncArrow,
    `import { beforeEach } from 'vitest';

beforeEach(async () => mockedPost.mockReset());
`,
    `async arrow output:\n${asyncArrow}`,
  );
});

test("hook-mock-return: vi.clearAllMocks is unchanged", () => {
  assert.equal(
    clearAllMocks,
    `import { beforeEach, vi } from 'vitest';

beforeEach(() => vi.clearAllMocks());
`,
    `clearAllMocks output:\n${clearAllMocks}`,
  );
});

test("hook-mock-return: afterEach is unchanged", () => {
  assert.equal(
    afterEachResult,
    `import { afterEach } from 'vitest';

afterEach(() => mockedPost.mockReset());
`,
    `afterEach output:\n${afterEachResult}`,
  );
});

test("hook-mock-return: an unplaceable same-line pair stops the file", () => {
  const input = `beforeEach(() => a.mockReset()); beforeEach(() => b.mockReset());
`;
  const result = transform(input);
  assert.equal(result.out, input);
  assert.deepEqual(result.blocked, [
    "cannot place the block body for a mock-returning hook in src/example.test.ts",
  ]);
  assert.equal(result.pattern, false);
  assert.deepEqual(result.notices, []);
});
