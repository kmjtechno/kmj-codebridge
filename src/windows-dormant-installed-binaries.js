import fs from "node:fs";
import path from "node:path";

function reject() {
  throw new Error("WINDOWS_DORMANT_INSTALLED_PAIR_BYTES_UNVERIFIED");
}

function verifyExactImage(target, expected) {
  if (
    !Buffer.isBuffer(expected) ||
    expected.length < 128 ||
    expected.length > 1024 * 1024
  )
    reject();
  const original = fs.lstatSync(target, { bigint: true });
  if (
    !original.isFile() ||
    original.isSymbolicLink() ||
    original.nlink !== 1n ||
    original.size !== BigInt(expected.length)
  )
    reject();
  const fd = fs.openSync(target, "r");
  try {
    const before = fs.fstatSync(fd, { bigint: true });
    const same = (current) =>
      current.isFile() &&
      !current.isSymbolicLink() &&
      current.nlink === 1n &&
      current.dev === original.dev &&
      current.ino === original.ino &&
      current.size === original.size &&
      current.mtimeNs === original.mtimeNs &&
      current.ctimeNs === original.ctimeNs;
    if (!same(before)) reject();
    const observed = Buffer.alloc(expected.length);
    for (let offset = 0; offset < observed.length;) {
      const count = fs.readSync(
        fd,
        observed,
        offset,
        observed.length - offset,
        offset,
      );
      if (count < 1) reject();
      offset += count;
    }
    if (
      !observed.equals(expected) ||
      !same(fs.fstatSync(fd, { bigint: true })) ||
      !same(fs.lstatSync(target, { bigint: true }))
    )
      reject();
  } finally {
    fs.closeSync(fd);
  }
}

// Finalization requires the installed SCM images to remain exactly the
// retained Elite-signed bytes. This is not a DACL, running PID, or LIVE proof.
// The native broker separately attests its fixed Program Files ACL and
// signed installed-pair custody before SCM admission.
export function verifyDormantInstalledPairBytes(privateRoot, artifacts) {
  if (
    typeof privateRoot !== "string" ||
    !path.isAbsolute(privateRoot) ||
    path.resolve(privateRoot) !== privateRoot ||
    path.basename(privateRoot) !== "KMJ-CodeBridge-SignedUpdate" ||
    !Buffer.isBuffer(artifacts?.supervisorExe) ||
    !Buffer.isBuffer(artifacts?.ownerControlExe)
  )
    reject();
  const dir = path.join(path.dirname(privateRoot), "KMJ");
  for (let current = dir; ; current = path.dirname(current)) {
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) reject();
    if (path.dirname(current) === current) break;
  }
  const fold = (value) =>
    process.platform === "win32" ? value.toLowerCase() : value;
  if (fold(fs.realpathSync.native(dir)) !== fold(dir)) reject();
  verifyExactImage(
    path.join(dir, "kmj-supervisor-v2.exe"),
    artifacts.supervisorExe,
  );
  verifyExactImage(
    path.join(dir, "kmj-supervisorctl.exe"),
    artifacts.ownerControlExe,
  );
  return {
    installedNativePairBytesVerified: true,
    installedNativePairAclVerified: false,
    activationAuthorized: false,
    agentHealthVerified: false,
  };
}
