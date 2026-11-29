import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { inspectWindowsRuntimeArchive } from "./windows-runtime-archive.js";
import { verifyWindowsInstalledDependencyInventory } from "./windows-dependency-inventory.js";

const BLOCK = 512;
const MAX_TARBALL = 32 * 1024 * 1024;
const MAX_EXPANDED = 64 * 1024 * 1024;
const MAX_TOTAL = 256 * 1024 * 1024;
const MAX_ENTRIES = 20000;

function reject() {
  throw new Error("WINDOWS_UPDATE_DEPENDENCY_CONTENT_UNVERIFIED");
}

function plainDirectory(directory) {
  for (let current = directory; ; current = path.dirname(current)) {
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) reject();
    if (path.dirname(current) === current) break;
  }
  const fold = (value) =>
    process.platform === "win32" ? value.toLowerCase() : value;
  if (fold(fs.realpathSync.native(directory)) !== fold(directory)) reject();
}

function field(bytes) {
  const end = bytes.indexOf(0);
  const value = end === -1 ? bytes : bytes.subarray(0, end);
  if (
    value.some((byte) => byte < 32 || byte > 126) ||
    (end !== -1 && bytes.subarray(end).some((byte) => byte !== 0))
  )
    reject();
  return value.toString("ascii");
}

function octal(bytes) {
  const value = bytes
    .toString("latin1")
    .replace(/[\0 ]+$/, "")
    .trimStart();
  if (!/^[0-7]+$/.test(value)) reject();
  const number = Number.parseInt(value, 8);
  if (!Number.isSafeInteger(number)) reject();
  return number;
}

function safeComponents(relative) {
  const parts = relative.split("/");
  if (
    parts.length > 64 ||
    parts.some(
      (part) =>
        !/^[ -~]{1,255}$/.test(part) ||
        /[<>:"\\|?*~]/.test(part) ||
        /[. ]$/.test(part) ||
        /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)/i.test(
          part.split(".")[0].trimEnd(),
        ) ||
        part.toLowerCase() === "node_modules",
    )
  )
    reject();
  return parts;
}

// A deliberately conservative npm tarball reader. No extraction, executable
// code, links, size overrides, or path normalization. Unsupported tar features
// fail closed and require independently reviewed compatibility work.
function packageTree(tarball, integrity, remaining) {
  if (
    !Buffer.isBuffer(tarball) ||
    !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity) ||
    tarball.length > MAX_TARBALL ||
    "sha512-" + createHash("sha512").update(tarball).digest("base64") !==
      integrity
  )
    reject();
  let raw;
  try {
    raw = gunzipSync(tarball, {
      maxOutputLength: Math.min(MAX_EXPANDED, remaining),
    });
  } catch {
    reject();
  }
  if (raw.length % BLOCK !== 0) reject();
  const entries = new Map();
  const aliases = new Map();
  let offset = 0;
  let ended = false;
  let rootSeen = false;
  while (offset + BLOCK <= raw.length) {
    const header = raw.subarray(offset, offset + BLOCK);
    offset += BLOCK;
    if (header.every((byte) => byte === 0)) {
      if (
        offset + BLOCK > raw.length ||
        raw.subarray(offset).some((byte) => byte !== 0)
      )
        reject();
      ended = true;
      break;
    }
    const checksum = header.reduce(
      (sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte),
      0,
    );
    const size = octal(header.subarray(124, 136));
    const rounded = Math.ceil(size / BLOCK) * BLOCK;
    const type = header[156];
    if (
      checksum !== octal(header.subarray(148, 156)) ||
      field(header.subarray(257, 263)) !== "ustar" ||
      field(header.subarray(263, 265)) !== "00" ||
      (type !== 0 && type !== 48 && type !== 53) ||
      field(header.subarray(157, 257)) !== "" ||
      offset + rounded > raw.length
    )
      reject();
    const data = raw.subarray(offset, offset + size);
    if (raw.subarray(offset + size, offset + rounded).some((b) => b !== 0))
      reject();
    offset += rounded;
    const name = field(header.subarray(0, 100));
    const prefix = field(header.subarray(345, 500));
    const full = prefix ? prefix + "/" + name : name;
    const directory = type === 53;
    if (directory && size !== 0) reject();
    if (full === "package" || full === "package/") {
      if (!directory || rootSeen) reject();
      rootSeen = true;
      continue;
    }
    if (!full.startsWith("package/") || (!directory && full.endsWith("/")))
      reject();
    const relative = full.slice(8).replace(/\/$/, "");
    const parts = safeComponents(relative);
    let spelling = "";
    for (let index = 0; index < parts.length; index++) {
      spelling += (index ? "/" : "") + parts[index];
      const leaf = index === parts.length - 1;
      const isDirectory = !leaf || directory;
      const folded = spelling.toLowerCase();
      const previous = aliases.get(folded);
      if (
        previous &&
        (previous.spelling !== spelling ||
          previous.directory !== isDirectory ||
          (leaf && previous.explicit))
      )
        reject();
      aliases.set(folded, {
        spelling,
        directory: isDirectory,
        explicit: leaf || previous?.explicit === true,
      });
      entries.set(spelling, isDirectory ? null : data);
      if (entries.size > MAX_ENTRIES) reject();
    }
  }
  if (!ended || !Buffer.isBuffer(entries.get("package.json"))) reject();
  return { entries, expanded: raw.length };
}

function verifyTree(directory, entries, allowNested) {
  plainDirectory(directory);
  const stack = [{ directory, relative: "" }];
  let seen = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    const handle = fs.opendirSync(current.directory);
    try {
      for (let entry; (entry = handle.readSync()) !== null;) {
        const relative = current.relative
          ? current.relative + "/" + entry.name
          : entry.name;
        const target = path.join(current.directory, entry.name);
        const stat = fs.lstatSync(target);
        if (relative === "node_modules" && allowNested) {
          if (!stat.isDirectory() || stat.isSymbolicLink()) reject();
          continue;
        }
        if (!entries.has(relative) || ++seen > entries.size) reject();
        const expected = entries.get(relative);
        if (expected === null) {
          if (!stat.isDirectory() || stat.isSymbolicLink()) reject();
          stack.push({ directory: target, relative });
        } else if (
          !stat.isFile() ||
          stat.isSymbolicLink() ||
          stat.nlink !== 1 ||
          stat.size !== expected.length ||
          !fs.readFileSync(target).equals(expected)
        ) {
          reject();
        }
      }
    } finally {
      handle.closeSync();
    }
  }
  if (seen !== entries.size) reject();
}

// Local read-only under an independently admitted ACL and updater lock.
// Every package must be the exact signed-lock SHA-512 tarball, and every
// installed file must match it. No network or repair of missing cache entries.
export function verifyWindowsInstalledDependencyContent(
  archive,
  verifiedManifest,
  privateRoot,
  candidateName,
) {
  const inspected = inspectWindowsRuntimeArchive(archive, verifiedManifest);
  if (
    typeof privateRoot !== "string" ||
    !path.isAbsolute(privateRoot) ||
    path.resolve(privateRoot) !== privateRoot ||
    typeof candidateName !== "string" ||
    candidateName.length !== 57 ||
    !/^candidate-[a-f0-9]{40}-[A-Za-z0-9]{6}$/.test(candidateName) ||
    !candidateName.startsWith("candidate-" + inspected.revision + "-")
  )
    reject();
  const stage = path.join(privateRoot, "stages", candidateName);
  const cache = path.join(
    privateRoot,
    "npm-cache",
    "_cacache",
    "content-v2",
    "sha512",
  );
  plainDirectory(cache);
  const inventory = verifyWindowsInstalledDependencyInventory(
    archive,
    verifiedManifest,
    stage,
  );
  const lockEntry = inspected.entries.find(
    (entry) => entry.name === inspected.root + "/package-lock.json",
  );
  const lock = JSON.parse(lockEntry.data.toString("utf8"));
  const packages = Object.entries(lock.packages).filter(
    ([key, entry]) => key && !entry.dev,
  );
  let expanded = 0;
  let compressed = 0;
  let files = 0;
  for (const [key, spec] of packages) {
    if (spec.inBundle || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(spec.integrity))
      reject();
    const digest = Buffer.from(spec.integrity.slice(7), "base64").toString(
      "hex",
    );
    const parent = path.join(cache, digest.slice(0, 2), digest.slice(2, 4));
    plainDirectory(parent);
    const filename = path.join(parent, digest.slice(4));
    const stat = fs.lstatSync(filename);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.nlink !== 1 ||
      stat.size < 1 ||
      stat.size > MAX_TARBALL ||
      (compressed += stat.size) > MAX_TOTAL ||
      expanded >= MAX_TOTAL
    )
      reject();
    const tree = packageTree(
      fs.readFileSync(filename),
      spec.integrity,
      MAX_TOTAL - expanded,
    );
    expanded += tree.expanded;
    files += tree.entries.size;
    if (files > 100000) reject();
    const allowNested = packages.some(([other]) =>
      other.startsWith(key + "/node_modules/"),
    );
    verifyTree(path.join(stage, ...key.split("/")), tree.entries, allowNested);
  }
  return {
    ...inventory,
    revision: inspected.revision,
    sequence: inspected.sequence,
    dependencyContentVerified: true,
    dependencyContentEntries: files,
    runtimePreflightVerified: false,
    protectedStageVerified: false,
    activationAttempted: false,
  };
}
