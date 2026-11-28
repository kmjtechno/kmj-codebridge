import fs from "node:fs";
import path from "node:path";
import { inspectWindowsRuntimeArchive } from "./windows-runtime-archive.js";

function reject() {
  throw new Error("WINDOWS_UPDATE_DEPENDENCY_TREE_UNVERIFIED");
}

function plainDirectory(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isDirectory() || stat.isSymbolicLink()) reject();
}

function readPackage(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024)
    reject();
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

// Local readback under an independently protected updater lock. Package
// identity is not evidence of installed package contents or npm integrity.
export function verifyWindowsInstalledDependencyInventory(
  archive,
  verifiedManifest,
  stage,
) {
  const inspected = inspectWindowsRuntimeArchive(archive, verifiedManifest);
  const lockEntry = inspected.entries.find(
    (entry) => entry.name === inspected.root + "/package-lock.json",
  );
  const lock = JSON.parse(lockEntry.data.toString("utf8"));
  const candidateName = new RegExp(
    "^candidate-" + inspected.revision + "-[A-Za-z0-9]{6}$",
  );
  if (
    typeof stage !== "string" ||
    !path.isAbsolute(stage) ||
    path.resolve(stage) !== stage ||
    !candidateName.test(path.basename(stage))
  )
    reject();
  for (let current = stage; ; current = path.dirname(current)) {
    plainDirectory(current);
    if (path.dirname(current) === current) break;
  }
  const fold = (value) =>
    process.platform === "win32" ? value.toLowerCase() : value;
  if (fold(fs.realpathSync.native(stage)) !== fold(stage)) reject();
  const expected = new Map();
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (!key) continue;
    const parts = key.split("/");
    let packageName;
    for (let index = 0; index < parts.length;) {
      if (parts[index++] !== "node_modules") reject();
      const first = parts[index++];
      if (!first || !/^@?[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(first))
        reject();
      packageName = first;
      if (first.startsWith("@")) {
        const name = parts[index++];
        if (!name || !/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(name))
          reject();
        packageName += "/" + name;
      }
    }
    // Optional platform variants need a separate verified contract.
    if (entry.optional || entry.os || entry.cpu || entry.libc) reject();
    if (!entry.dev) {
      if (typeof entry.version !== "string" || !entry.version) reject();
      expected.set(key, {
        name: entry.name ?? packageName,
        version: entry.version,
      });
    }
  }
  if (expected.size === 0 || expected.size > 4096) reject();
  const found = new Set();
  const inspectModules = (relative, depth) => {
    if (depth > 32) reject();
    const modules = path.join(stage, ...relative.split("/"));
    plainDirectory(modules);
    const entries = fs.readdirSync(modules);
    if (entries.length > 4097) reject();
    const packageAt = (name) => {
      const key = relative + "/" + name;
      const spec = expected.get(key);
      if (!spec || found.has(key)) reject();
      const target = path.join(stage, ...key.split("/"));
      plainDirectory(target);
      const pkg = readPackage(path.join(target, "package.json"));
      if (pkg.name !== spec.name || pkg.version !== spec.version) reject();
      found.add(key);
      const nested = fs.readdirSync(target);
      if (nested.some((item) => item.toLowerCase() === "node_modules")) {
        if (!nested.includes("node_modules")) reject();
        inspectModules(key + "/node_modules", depth + 1);
      }
    };
    for (const item of entries) {
      if (item === ".package-lock.json") {
        readPackage(path.join(modules, item));
        continue;
      }
      if (item.startsWith("@")) {
        const scope = path.join(modules, item);
        plainDirectory(scope);
        const names = fs.readdirSync(scope);
        if (names.length === 0 || names.length > 4096) reject();
        for (const name of names) packageAt(item + "/" + name);
      } else {
        packageAt(item);
      }
    }
  };
  inspectModules("node_modules", 0);
  if (found.size !== expected.size) reject();
  return {
    dependencyInventoryVerified: true,
    dependencies: found.size,
    dependencyContentVerified: false,
    runtimePreflightVerified: false,
    activationAttempted: false,
  };
}
