import assert from "node:assert/strict";
import { test } from "vitest";
import { rewriteTsconfigTypesInPlace } from "../../../dist/engine/internal/tsconfig-rewrite.js";

function rewriteTypesBlock(typesText) {
  const input = `{
    "compilerOptions": {
        "types": ${typesText}
    }
}
`;
  return rewriteTsconfigTypesInPlace(input, true);
}

test("tsconfig-rewrite: a multi-line types array keeps its layout", () => {
  const input = `{
    "compilerOptions": {
        "types": [
            "node",
            "jest"
        ]
    }
}
`;
  const expected = `{
    "compilerOptions": {
        "types": [
            "node"
        ]
    }
}
`;
  assert.equal(rewriteTsconfigTypesInPlace(input, true), expected);
});

test("tsconfig-rewrite: CRLF multi-line types arrays keep CRLF", () => {
  const input =
    '{\r\n    "compilerOptions": {\r\n        "types": [\r\n            "node",\r\n            "jest"\r\n        ]\r\n    }\r\n}\r\n';
  const expected =
    '{\r\n    "compilerOptions": {\r\n        "types": [\r\n            "node"\r\n        ]\r\n    }\r\n}\r\n';
  assert.equal(rewriteTsconfigTypesInPlace(input, true), expected);
});

test("tsconfig-rewrite: a first-entry jest line is removed", () => {
  assert.equal(
    rewriteTypesBlock(`[
            "jest",
            "node",
            "xunit"
        ]`),
    `{
    "compilerOptions": {
        "types": [
            "node",
            "xunit"
        ]
    }
}
`,
  );
});

test("tsconfig-rewrite: an original trailing comma is kept", () => {
  assert.equal(
    rewriteTypesBlock(`[
            "node",
            "jest",
        ]`),
    `{
    "compilerOptions": {
        "types": [
            "node",
        ]
    }
}
`,
  );
});

test("tsconfig-rewrite: a single-line array stays compact", () => {
  assert.equal(
    rewriteTypesBlock(`["node", "jest"]`),
    `{
    "compilerOptions": {
        "types": ["node"]
    }
}
`,
  );
});
