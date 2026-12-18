const modules = [
  "contracts",
  "security",
  "engine",
  "verifier",
  "runner",
  "cli",
];

const allowedDependencies = {
  contracts: [],
  security: ["contracts"],
  engine: ["contracts"],
  verifier: ["contracts"],
  runner: ["contracts", "security", "engine", "verifier"],
  cli: ["contracts", "runner"],
};

const moduleBoundaryRules = modules.flatMap((source) =>
  modules
    .filter(
      (target) =>
        target !== source && !allowedDependencies[source].includes(target),
    )
    .map((target) => ({
      name: `${source}-must-not-depend-on-${target}`,
      severity: "error",
      comment: `Section 4: ${source} may not depend on ${target}.`,
      from: { path: `^src/${source}/` },
      to: { path: `^src/${target}/` },
    })),
);

const deepImportRules = modules.flatMap((source) =>
  modules
    .filter((target) => target !== source)
    .map((target) => ({
      name: `${source}-must-not-deep-import-${target}`,
      severity: "error",
      comment: "Modules expose only their index.ts.",
      from: { path: `^src/${source}/` },
      to: { path: `^src/${target}/(?!index\\.ts$)` },
    })),
);

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    ...moduleBoundaryRules,
    ...deepImportRules,
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      extensions: [".ts", ".js"],
    },
  },
};
