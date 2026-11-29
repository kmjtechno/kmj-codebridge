import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { inspectWindowsRuntimeArchive } from "./windows-runtime-archive.js";

const MAX_PACKAGE = 32 * 1024 * 1024;
const MAX_TOTAL = 256 * 1024 * 1024;

function reject() {
  throw new Error("WINDOWS_UPDATE_CACHE_UNVERIFIED");
}

function plainDirectory(directory) {
  if (
    typeof directory !== "string" ||
    !path.isAbsolute(directory) ||
    path.resolve(directory) !== directory
  )
    reject();
  for (let current = directory; ; current = path.dirname(current)) {
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) reject();
    if (path.dirname(current) === current) break;
  }
  const fold = (value) =>
    process.platform === "win32" ? value.toLowerCase() : value;
  if (fold(fs.realpathSync.native(directory)) !== fold(directory)) reject();
}

// Verify every production tarball before npm or stage mutation. No cache
// repair, registry access, extraction, ACL attestation or process activation.
// The native local caller independently admits the fixed machine root ACL
// and holds the updater lock throughout this readback and subsequent use.
export function verifyWindowsOfflineCache(
  archive,
  verifiedManifest,
  privateRoot,
) {
  plainDirectory(privateRoot);
  const inspected = inspectWindowsRuntimeArchive(archive, verifiedManifest);
  const cache = path.join(
    privateRoot,
    "npm-cache",
    "_cacache",
    "content-v2",
    "sha512",
  );
  plainDirectory(cache);
  const entry = inspected.entries.find(
    (item) => item.name === inspected.root + "/package-lock.json",
  );
  const lock = JSON.parse(entry.data.toString("utf8"));
  const production = Object.entries(lock.packages).filter(
    ([key, spec]) => key && !spec.dev,
  );
  const seen = new Set();
  let bytes = 0;
  for (const [, spec] of production) {
    if (spec.inBundle || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(spec.integrity))
      reject();
    const digest = Buffer.from(spec.integrity.slice(7), "base64").toString(
      "hex",
    );
    if (seen.has(digest)) continue;
    const parent = path.join(cache, digest.slice(0, 2), digest.slice(2, 4));
    plainDirectory(parent);
    const target = path.join(parent, digest.slice(4));
    const stat = fs.lstatSync(target, { bigint: true });
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.nlink !== 1n ||
      stat.size < 1n ||
      stat.size > BigInt(MAX_PACKAGE) ||
      bytes + Number(stat.size) > MAX_TOTAL
    )
      reject();
    const fd = fs.openSync(target, "r");
    try {
      const before = fs.fstatSync(fd, { bigint: true });
      if (
        !before.isFile() ||
        before.nlink !== 1n ||
        before.dev !== stat.dev ||
        before.ino !== stat.ino ||
        before.size !== stat.size
      )
        reject();
      const data = Buffer.alloc(Number(before.size));
      for (let offset = 0; offset < data.length;) {
        const count = fs.readSync(
          fd,
          data,
          offset,
          data.length - offset,
          offset,
        );
        if (count <= 0) reject();
        offset += count;
      }
      const after = fs.fstatSync(fd, { bigint: true });
      const named = fs.lstatSync(target, { bigint: true });
      if (
        !named.isFile() ||
        after.nlink !== 1n ||
        named.nlink !== 1n ||
        after.dev !== before.dev ||
        after.ino !== before.ino ||
        named.dev !== before.dev ||
        named.ino !== before.ino ||
        after.size !== before.size ||
        named.size !== before.size ||
        after.mtimeNs !== before.mtimeNs ||
        named.mtimeNs !== before.mtimeNs ||
        createHash("sha512").update(data).digest("hex") !== digest
      )
        reject();
      bytes += data.length;
      seen.add(digest);
    } finally {
      fs.closeSync(fd);
    }
  }
  return {
    revision: inspected.revision,
    sequence: inspected.sequence,
    cacheTarballsVerified: true,
    cacheTarballs: seen.size,
    cacheBytes: bytes,
    productionDependencies: production.length,
    protectedCacheVerified: false,
    dependencyContentVerified: false,
    activationAttempted: false,
  };
}
