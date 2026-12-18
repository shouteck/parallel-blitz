import assert from "node:assert/strict";
import { test, beforeAll } from "vitest";
import { minimizePnpmLockfileText } from "../../../dist/runner/package-manager.js";

let result;
let packagesSection;
let aliasResult;
beforeAll(async () => {
  const lockfileBefore = `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      react:
        specifier: ^18.3.1
        version: 18.3.1

  packages/changed:
    dependencies:
      jest:
        specifier: ^29.7.0
        version: 29.7.0

  packages/unchanged:
    dependencies:
      '@smithy/smithy-client':
        specifier: ^4.10.1
        version: 4.10.1
      react:
        specifier: ^18.3.1
        version: 18.3.1
      vitest:
        specifier: ^4.1.12
        version: 4.1.12(happy-dom@15.10.2)

packages:

  '@smithy/smithy-client@4.10.1':
    resolution: {integrity: sha512-old}
    engines: {node: '>=18.0.0'}

  happy-dom@15.10.2:
    resolution: {integrity: sha512-happy15}

  jest@29.7.0:
    resolution: {integrity: sha512-jest}

  picomatch@4.0.4:
    resolution: {integrity: sha512-pico4}

  react@18.3.1:
    resolution: {integrity: sha512-react}

  removed-package@1.0.0:
    resolution: {integrity: sha512-removed}

  transitive-old@1.0.0:
    resolution: {integrity: sha512-transitive-old}

  vitest@4.1.12:
    resolution: {integrity: sha512-vitest}

snapshots:

  '@smithy/smithy-client@4.10.1':
    dependencies:
      picomatch: 4.0.4

  happy-dom@15.10.2:
    dependencies:
      transitive-old: 1.0.0

  jest@29.7.0: {}

  picomatch@4.0.4: {}

  react@18.3.1: {}

  removed-package@1.0.0: {}

  transitive-old@1.0.0: {}

  vitest@4.1.12(happy-dom@15.10.2):
    dependencies:
      happy-dom: 15.10.2
`;

  const after = `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      react:
        specifier: ^18.3.1
        version: 18.3.1

  packages/changed:
    dependencies:
      added-package:
        specifier: ^2.0.0
        version: 2.0.0

  packages/unchanged:
    dependencies:
      '@smithy/smithy-client':
        specifier: ^4.10.1
        version: 4.10.1
      react:
        specifier: ^18.3.1
        version: 18.3.2
      vitest:
        specifier: ^4.1.12
        version: 4.1.12(happy-dom@21.0.4)

packages:

  '@smithy/smithy-client@4.10.1':
    resolution: {integrity: sha512-old}
    engines: {node: '>=18.0.0'}
    deprecated: |-
      Deprecated upstream; use the latest release.
      Rotate credentials if this version logged them.

  added-package@2.0.0:
    resolution: {integrity: sha512-added}

  happy-dom@21.0.4:
    resolution: {integrity: sha512-happy21}

  picomatch@4.0.7:
    resolution: {integrity: sha512-pico7}

  react@18.3.1:
    resolution: {integrity: sha512-react}

  transitive-new@2.0.0:
    resolution: {integrity: sha512-transitive-new}

  vitest@4.1.12:
    resolution: {integrity: sha512-vitest}

snapshots:

  '@smithy/smithy-client@4.10.1':
    dependencies:
      picomatch: 4.0.7

  added-package@2.0.0: {}

  happy-dom@21.0.4:
    dependencies:
      transitive-new: 2.0.0

  picomatch@4.0.7: {}

  react@18.3.1: {}

  transitive-new@2.0.0: {}

  vitest@4.1.12(happy-dom@21.0.4):
    dependencies:
      happy-dom: 21.0.4
`;

  result = minimizePnpmLockfileText(lockfileBefore, after, [
    "packages/changed",
  ]);
  packagesSection = result.text.slice(
    result.text.indexOf("packages:\n"),
    result.text.indexOf("snapshots:\n"),
  );

  const aliasBefore = `lockfileVersion: '9.0'

importers:

  .: {}

packages:

snapshots:
`;
  const aliasAfter = `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      dash:
        specifier: npm:lodash@4.17.21
        version: lodash@4.17.21

packages:

  lodash@4.17.21:
    resolution: {integrity: sha512-lodash}

snapshots:

  lodash@4.17.21: {}
`;
  aliasResult = minimizePnpmLockfileText(aliasBefore, aliasAfter, ["."]);
});

test("pnpm-lockfile-minimal: (a) deprecated metadata added to an existing package is omitted", () => {
  assert.ok(
    !result.text.includes("deprecated:"),
    "(a) deprecated metadata added to an existing package was kept",
  );
});

test("pnpm-lockfile-minimal: (b) the re-pointed snapshot dependency is restored to picomatch 4.0.4", () => {
  assert.ok(
    result.text.includes("      picomatch: 4.0.4"),
    "(b) the re-pointed snapshot dependency was not restored to picomatch 4.0.4",
  );
});

test("pnpm-lockfile-minimal: (c) the re-pointed snapshot dependency omits picomatch 4.0.7", () => {
  assert.ok(
    !result.text.includes("      picomatch: 4.0.7"),
    "(c) the re-pointed snapshot dependency still uses picomatch 4.0.7",
  );
});

test("pnpm-lockfile-minimal: (d) the referenced added package key is present", () => {
  assert.ok(
    result.text.includes("  added-package@2.0.0:"),
    "(d) the referenced added package key is missing",
  );
});

test("pnpm-lockfile-minimal: (e) the removed package key is omitted", () => {
  assert.ok(
    !result.text.includes("  removed-package@1.0.0:"),
    "(e) the removed package key is still present",
  );
});

test("pnpm-lockfile-minimal: (f) the removed jest key is omitted", () => {
  assert.ok(
    !result.text.includes("  jest@29.7.0:"),
    "(f) the removed jest key is still present",
  );
});

test("pnpm-lockfile-minimal: (g) the changed importer keeps its new entry", () => {
  assert.ok(
    result.text.includes(
      "  packages/changed:\n    dependencies:\n      added-package:",
    ),
    "(g) the changed importer did not keep its new entry",
  );
});

test("pnpm-lockfile-minimal: (h) the unchanged importer keeps its old entry verbatim", () => {
  assert.ok(
    result.text.includes(
      "  packages/unchanged:\n    dependencies:\n      '@smithy/smithy-client':\n        specifier: ^4.10.1\n        version: 4.10.1\n      react:\n        specifier: ^18.3.1\n        version: 18.3.1\n      vitest:\n        specifier: ^4.1.12\n        version: 4.1.12(happy-dom@15.10.2)",
    ),
    "(h) the unchanged importer did not keep its old entry verbatim",
  );
});

test("pnpm-lockfile-minimal: (i) the referenced old vitest snapshot key is re-added", () => {
  assert.ok(
    result.text.includes("  vitest@4.1.12(happy-dom@15.10.2):"),
    "(i) the referenced old vitest snapshot key was not re-added",
  );
});

test("pnpm-lockfile-minimal: (j) the unreferenced new vitest snapshot key is dropped", () => {
  assert.ok(
    !result.text.includes("  vitest@4.1.12(happy-dom@21.0.4):"),
    "(j) the unreferenced new vitest snapshot key was not dropped",
  );
});

test("pnpm-lockfile-minimal: (k) the old happy-dom entries needed by the restored vitest snapshot are re-added", () => {
  assert.ok(
    result.text.includes("  happy-dom@15.10.2:"),
    "(k) the old happy-dom entries needed by the restored vitest snapshot are missing",
  );
});

test("pnpm-lockfile-minimal: (l) the unreferenced new happy-dom entries are dropped", () => {
  assert.ok(
    !result.text.includes("  happy-dom@21.0.4:"),
    "(l) the unreferenced new happy-dom entries were not dropped",
  );
});

test("pnpm-lockfile-minimal: (m) the unreferenced re-pointed picomatch entries are dropped", () => {
  assert.ok(
    !result.text.includes("  picomatch@4.0.7:"),
    "(m) the unreferenced re-pointed picomatch entries were not dropped",
  );
});

test("pnpm-lockfile-minimal: (m2) the transitive dependency of the re-added snapshot is re-added", () => {
  assert.ok(
    result.text.includes("  transitive-old@1.0.0:"),
    "(m2) the transitive dependency of the re-added snapshot was not re-added",
  );
});

test("pnpm-lockfile-minimal: (m3) the transitive dependency of the dropped snapshot is dropped", () => {
  assert.ok(
    !result.text.includes("  transitive-new@2.0.0:"),
    "(m3) the transitive dependency of the dropped snapshot was not dropped",
  );
});

test("pnpm-lockfile-minimal: (n) re-added package entries are in sorted order", () => {
  assert.ok(
    packagesSection.indexOf("  added-package@2.0.0:") <
      packagesSection.indexOf("  happy-dom@15.10.2:") &&
      packagesSection.indexOf("  happy-dom@15.10.2:") <
        packagesSection.indexOf("  picomatch@4.0.4:"),
    "(n) re-added package entries are not in sorted order",
  );
});

test("pnpm-lockfile-minimal: (o) minimization counts are kept 7, re-added 7, added 2 and removed 4", () => {
  assert.ok(
    result.kept === 7 &&
      result.reAdded === 7 &&
      result.added === 2 &&
      result.removed === 4,
    `(o) unexpected counts: kept ${result.kept}, re-added ${result.reAdded}, added ${result.added}, removed ${result.removed}`,
  );
});

test("pnpm-lockfile-minimal: (p) an added aliased dependency is kept", () => {
  assert.ok(
    aliasResult.text.includes("  lodash@4.17.21: {}"),
    "(p) an added aliased dependency was dropped as unreferenced",
  );
});

test("pnpm-lockfile-minimal: (q) alias counts are kept 0, re-added 0, added 2 and removed 0", () => {
  assert.ok(
    aliasResult.kept === 0 &&
      aliasResult.reAdded === 0 &&
      aliasResult.added === 2 &&
      aliasResult.removed === 0,
    `(q) unexpected alias counts: kept ${aliasResult.kept}, re-added ${aliasResult.reAdded}, added ${aliasResult.added}, removed ${aliasResult.removed}`,
  );
});
