import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import { transformTestSourceForCheck } from "../../../dist/engine/index.js";

const transformTwice = (source, label) => {
  const first = transformTestSourceForCheck(
    source,
    "src/__tests__/example.test.ts",
  );
  const second = transformTestSourceForCheck(
    first.out,
    "src/__tests__/example.test.ts",
  );
  assert.equal(
    first.blocked.length,
    0,
    `${label}: expected zero blocked diagnostics, got ${JSON.stringify(first.blocked)}`,
  );
  assert.equal(
    second.blocked.length,
    0,
    `${label}: second pass expected zero blocked diagnostics, got ${JSON.stringify(second.blocked)}`,
  );
  assert.equal(
    second.out,
    first.out,
    `${label}: second pass was not idempotent:\nfirst:\n${first.out}\nsecond:\n${second.out}`,
  );
  return first;
};

let mockedClass;
let mockedObject;
let combined;
let globalsTypeImport;

beforeAll(async () => {});

test("mocked-class-object-types: case 1 matches the expected migration behavior", () => {
  mockedClass = transformTwice(
    `import PDFDocument from "../src/pdf";

const mocked = PDFDocument as jest.MockedClass<typeof PDFDocument>;
test("creates a PDF", () => {
  expect(mocked).toBeDefined();
});
`,
    "mocked class",
  );
});

test("mocked-class-object-types: case 2 mocked class: jest.MockedClass was rewritten", () => {
  assert.ok(
    mockedClass.out.includes(
      "const mocked = PDFDocument as MockedClass<typeof PDFDocument>;",
    ),
    `mocked class: jest.MockedClass was not rewritten:\n${mockedClass.out}`,
  );
});

test("mocked-class-object-types: case 3 mocked class: MockedClass is merged into the vitest import", () => {
  assert.ok(
    mockedClass.out.includes(
      'import { type MockedClass, expect, test } from "vitest";',
    ),
    `mocked class: MockedClass was not merged into the vitest import:\n${mockedClass.out}`,
  );
});

test("mocked-class-object-types: case 4 mocked class: jest.MockedClass remains", () => {
  assert.ok(
    !mockedClass.out.includes("jest.MockedClass"),
    `mocked class: jest.MockedClass remains:\n${mockedClass.out}`,
  );
});

test("mocked-class-object-types: case 5 matches the expected migration behavior", () => {
  mockedObject = transformTwice(
    `import { svc } from "../src/service";

const obj = svc as jest.MockedObject<typeof svc>;
test("uses the service", () => {
  expect(obj).toBeDefined();
});
`,
    "mocked object",
  );
});

test("mocked-class-object-types: case 6 mocked object: jest.MockedObject was rewritten", () => {
  assert.ok(
    mockedObject.out.includes("const obj = svc as MockedObject<typeof svc>;"),
    `mocked object: jest.MockedObject was not rewritten:\n${mockedObject.out}`,
  );
});

test("mocked-class-object-types: case 7 mocked object: MockedObject is merged into the vitest import", () => {
  assert.ok(
    mockedObject.out.includes(
      'import { type MockedObject, expect, test } from "vitest";',
    ),
    `mocked object: MockedObject was not merged into the vitest import:\n${mockedObject.out}`,
  );
});

test("mocked-class-object-types: case 8 mocked object: jest.MockedObject remains", () => {
  assert.ok(
    !mockedObject.out.includes("jest.MockedObject"),
    `mocked object: jest.MockedObject remains:\n${mockedObject.out}`,
  );
});

test("mocked-class-object-types: case 9 matches the expected migration behavior", () => {
  combined = transformTwice(
    `import sharp from "sharp";

jest.mock("sharp");
const classMock = sharp as unknown as jest.MockedClass<typeof sharp>;
const functionMock = sharp as jest.MockedFunction<typeof sharp>;
const objectMock = sharp as unknown as jest.MockedObject<typeof sharp>;
test("uses sharp", () => {
  expect(classMock).toBeDefined();
  expect(functionMock).toBeDefined();
  expect(objectMock).toBeDefined();
});
`,
    "combined types",
  );
});

test("mocked-class-object-types: case 10 combined types: mock types are merged into the vitest import", () => {
  assert.ok(
    combined.out.includes(
      'import {\n  type MockedClass,\n  type MockedFunction,\n  type MockedObject,\n  expect,\n  test,\n  vi,\n} from "vitest";',
    ),
    `combined types: mock types were not merged into the vitest import:\n${combined.out}`,
  );
});

test("mocked-class-object-types: case 11 combined types: runtime jest.mock was rewritten to vi.mock", () => {
  assert.ok(
    combined.out.includes('vi.mock("sharp");'),
    `combined types: runtime jest.mock was not rewritten to vi.mock:\n${combined.out}`,
  );
});

test("mocked-class-object-types: case 12 combined types: qualified type references are not rewritten", () => {
  assert.ok(
    combined.out.includes(
      "const functionMock = sharp as MockedFunction<typeof sharp>;",
    ) &&
      combined.out.includes(
        "const classMock = sharp as unknown as MockedClass<typeof sharp>;",
      ) &&
      combined.out.includes(
        "const objectMock = sharp as unknown as MockedObject<typeof sharp>;",
      ),
    `combined types: qualified type references were not rewritten:\n${combined.out}`,
  );
});

test("mocked-class-object-types: case 13 matches the expected migration behavior", () => {
  globalsTypeImport = transformTwice(
    `import type { MockedClass, MockedObject } from "@jest/globals";

declare const PDFDocument: unknown;
declare const svc: unknown;
const mocked = PDFDocument as MockedClass<typeof PDFDocument>;
const obj = svc as MockedObject<typeof svc>;
test("uses imported types", () => {
  expect(mocked).toBeDefined();
  expect(obj).toBeDefined();
});
`,
    "@jest/globals type import",
  );
});

test("mocked-class-object-types: case 14 @jest/globals type import: type imports are merged into the vitest import", () => {
  assert.ok(
    globalsTypeImport.out.includes(
      'import { type MockedClass, type MockedObject, expect, test } from "vitest";',
    ),
    `@jest/globals type import: type imports were not merged into the vitest import:\n${globalsTypeImport.out}`,
  );
});

test("mocked-class-object-types: case 15 @jest/globals type import: @jest/globals remains", () => {
  assert.ok(
    !globalsTypeImport.out.includes("@jest/globals"),
    `@jest/globals type import: @jest/globals remains:\n${globalsTypeImport.out}`,
  );
});
