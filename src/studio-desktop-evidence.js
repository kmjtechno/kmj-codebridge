import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

// The existing approved P520 capture profile writes immutable owner-private
// kmj-desktop-<uuid>.png files under the agent's own stateDir. No caller can
// select an arbitrary path, URL, output destination, or project.
export const STUDIO_IMAGE_MAX_BYTES = 1200000;
const PNG_MAGIC = Buffer.from("89504e470d0a1a0a", "hex");
const DEVICE = "kmj-kmj-calibration-studio-desktop-5fvjmet";
const PROJECT = "kmj-calibration-studio";

function deny() {
  throw new Error("STUDIO_IMAGE_EVIDENCE_UNVERIFIED");
}

export function readStudioDesktopEvidence({
  stateDir,
  device,
  project,
  evidenceId,
  expectedSha256,
  platform = process.platform,
}) {
  if (
    platform !== "win32" ||
    device !== DEVICE ||
    project !== PROJECT ||
    typeof stateDir !== "string" ||
    !path.isAbsolute(stateDir) ||
    !/^[a-f0-9]{32}$/.test(evidenceId ?? "") ||
    !/^[a-f0-9]{64}$/.test(expectedSha256 ?? "")
  )
    deny();

  try {
    const root = fs.lstatSync(stateDir);
    if (!root.isDirectory() || root.isSymbolicLink()) deny();
    const target = path.join(stateDir, `kmj-desktop-${evidenceId}.png`);
    const before = fs.lstatSync(target);
    if (
      !before.isFile() ||
      before.isSymbolicLink() ||
      before.nlink !== 1 ||
      before.size < 33 ||
      before.size > STUDIO_IMAGE_MAX_BYTES
    )
      deny();

    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
    const fd = fs.openSync(target, flags);
    let content;
    try {
      const live = fs.fstatSync(fd);
      if (
        !live.isFile() ||
        live.nlink !== 1 ||
        live.size !== before.size ||
        live.dev !== before.dev ||
        live.ino !== before.ino
      )
        deny();
      content = Buffer.allocUnsafe(before.size);
      let offset = 0;
      while (offset < content.length) {
        const count = fs.readSync(
          fd,
          content,
          offset,
          content.length - offset,
          offset,
        );
        if (count <= 0) deny();
        offset += count;
      }
      if (fs.fstatSync(fd).size !== before.size) deny();
    } finally {
      fs.closeSync(fd);
    }
    const after = fs.lstatSync(target);
    if (
      !after.isFile() ||
      after.isSymbolicLink() ||
      after.ino !== before.ino ||
      after.dev !== before.dev ||
      after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs
    )
      deny();
    const hash = createHash("sha256").update(content).digest("hex");
    if (hash !== expectedSha256) deny();
    if (
      !content.subarray(0, 8).equals(PNG_MAGIC) ||
      content.readUInt32BE(8) !== 13 ||
      content.toString("ascii", 12, 16) !== "IHDR"
    )
      deny();
    const width = content.readUInt32BE(16);
    const height = content.readUInt32BE(20);
    if (
      width < 1 ||
      width > 3840 ||
      height < 1 ||
      height > 2160 ||
      content.readUInt8(24) !== 8
    )
      deny();
    return {
      evidenceId,
      sha256: hash,
      bytes: content.length,
      width,
      height,
      mimeType: "image/png",
      data: content.toString("base64"),
    };
  } catch {
    // Never disclose owner file paths, ACLs, tokens or process details.
    deny();
  }
}
