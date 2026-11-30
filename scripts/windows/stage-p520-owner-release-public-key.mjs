import fs from "node:fs";
import path from "node:path";
import { stageOwnerReleasePublicKey } from "../../src/owner-release-trust-bootstrap.js";

const DEVICE = "kmj-kmj-calibration-studio-desktop-5fvjmet";

function deny() {
  throw new Error("P520_RELEASE_KEY_STAGE_DENIED");
}

export function stageToExistingPrivateFile(file, rootAttestedSpkiSha256) {
  const source = stageOwnerReleasePublicKey(rootAttestedSpkiSha256);
  const prior = fs.lstatSync(file);
  if (
    !prior.isFile() ||
    prior.isSymbolicLink() ||
    prior.nlink !== 1 ||
    prior.size !== 0
  )
    deny();
  const fd = fs.openSync(file, "r+");
  try {
    const active = fs.fstatSync(fd);
    if (
      !active.isFile() ||
      active.nlink !== 1 ||
      active.size !== 0 ||
      active.ino !== prior.ino ||
      active.dev !== prior.dev
    )
      deny();
    fs.writeFileSync(fd, source.pem, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return source.pemSha256;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename)
) {
  try {
    if (
      process.platform !== "win32" ||
      process.argv.length !== 4 ||
      !process.env.LOCALAPPDATA
    )
      deny();
    const [rootAttestedSpkiSha256, stageFile] = process.argv.slice(2);
    const base = path.join(
      process.env.LOCALAPPDATA,
      "KMJ-CodeBridge",
      "private",
      "devices",
      DEVICE,
    );
    if (
      path.dirname(path.resolve(stageFile)).toLowerCase() !==
      path.resolve(base).toLowerCase()
    )
      deny();
    const digest = stageToExistingPrivateFile(
      stageFile,
      rootAttestedSpkiSha256,
    );
    console.log("OWNER_RELEASE_PUBLIC_PEM_SHA256=" + digest);
  } catch {
    console.error("P520_RELEASE_KEY_STAGE=BLOCKED");
    process.exitCode = 2;
  }
}
