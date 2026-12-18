import fs from "node:fs";
import path from "node:path";

const HEADER = "Third-party software in this package";
const PACKAGE_SEPARATOR = "=".repeat(80);
const TEXT_SEPARATOR = "-".repeat(80);

function normalizeModuleId(id) {
  const withoutNul = id.replaceAll("\0", "");
  const query = withoutNul.indexOf("?");
  return (query === -1 ? withoutNul : withoutNul.slice(0, query)).replaceAll(
    "\\",
    "/",
  );
}

function packageFolder(moduleId) {
  const normalized = normalizeModuleId(moduleId);
  const marker = "/node_modules/";
  const index = normalized.lastIndexOf(marker);
  if (index === -1) return null;

  const base = normalized.slice(0, index + marker.length);
  const parts = normalized.slice(index + marker.length).split("/");
  const first = parts[0];
  if (first === undefined || first === "") return null;
  const packageParts = first.startsWith("@") ? parts.slice(0, 2) : [first];
  if (packageParts.length < (first.startsWith("@") ? 2 : 1)) return null;
  return base + packageParts.join("/");
}

function compareStrings(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function readPackage(folder) {
  const packageJson = JSON.parse(
    fs.readFileSync(path.join(folder, "package.json"), "utf8"),
  );
  return {
    folder,
    name: packageJson.name,
    version: packageJson.version,
    license: packageJson.license,
  };
}

function licenseTextFiles(folder) {
  return fs
    .readdirSync(folder, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        /^(licen[cs]e|copying|notice|third-?party-?notice)/i.test(entry.name),
    )
    .map((entry) => entry.name)
    .sort(compareStrings)
    .map((name) => path.join(folder, name));
}

function fallbackTextFile(root, pkg) {
  return path.join(
    root,
    "third_party",
    `${pkg.name.replaceAll("/", "__")}@${pkg.version}.txt`,
  );
}

function packageTexts(root, pkg) {
  const files = licenseTextFiles(pkg.folder);
  if (files.length === 0) {
    const fallback = fallbackTextFile(root, pkg);
    if (!fs.existsSync(fallback)) {
      throw new Error(`no licence text for ${pkg.name}@${pkg.version}`);
    }
    files.push(fallback);
  }
  return files.map((file) => fs.readFileSync(file, "utf8"));
}

export function thirdPartyText(modules, root) {
  const folders = [
    ...new Set(
      modules
        .map((moduleId) => packageFolder(moduleId))
        .filter((folder) => folder !== null),
    ),
  ].sort(compareStrings);

  const packagesByVersion = new Map();
  for (const folder of folders) {
    const pkg = readPackage(folder);
    const key = `${pkg.name}\0${pkg.version}`;
    if (!packagesByVersion.has(key)) packagesByVersion.set(key, pkg);
  }
  const packages = [...packagesByVersion.values()].sort(
    (left, right) =>
      compareStrings(left.name, right.name) ||
      compareStrings(left.version, right.version),
  );

  let out = `${HEADER}\n`;
  for (const pkg of packages) {
    out += `\n${PACKAGE_SEPARATOR}\n${pkg.name} ${pkg.version} (${pkg.license})\n${PACKAGE_SEPARATOR}\n`;
    out += packageTexts(root, pkg)
      .map((text) => `${text.replaceAll("\r\n", "\n").trimEnd()}\n`)
      .join(`\n${TEXT_SEPARATOR}\n`);
  }
  return out;
}
