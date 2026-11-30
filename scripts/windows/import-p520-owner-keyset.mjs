import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { downloadPinnedHttpsBytes } from "../../src/update.js";
import { buildPinnedOwnerKeyset } from "../../src/owner-license-keyset.js";

const FEED = "https://kmjtechno.com/api/v1/codebridge/license-keys";
const DEVICE = "kmj-kmj-calibration-studio-desktop-5fvjmet";

function deny() {
  throw new Error("OWNER_PUBLIC_KEYSET_IMPORT_DENIED");
}

export async function fetchPinnedOwnerKeyset(
  pin,
  fetchBytes = downloadPinnedHttpsBytes,
) {
  const raw = await fetchBytes(FEED, { maxBytes: 32768 });
  if (!Buffer.isBuffer(raw)) deny();
  return buildPinnedOwnerKeyset(raw.toString("utf8"), pin, Date.now());
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename)
) {
  try {
    if (process.platform !== "win32" || process.argv.length !== 4) deny();
    const [pin, stage] = process.argv.slice(2);
    const base = path.join(
      process.env.LOCALAPPDATA,
      "KMJ-CodeBridge",
      "private",
      "devices",
      DEVICE,
    );
    if (
      typeof stage !== "string" ||
      path.dirname(path.resolve(stage)).toLowerCase() !== base.toLowerCase()
    )
      deny();
    const stat = fs.lstatSync(stage);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.nlink !== 1 ||
      stat.size !== 0
    )
      deny();
    const result = await fetchPinnedOwnerKeyset(pin);
    const fd = fs.openSync(stage, "r+");
    try {
      const opened = fs.fstatSync(fd);
      if (
        !opened.isFile() ||
        opened.nlink !== 1 ||
        opened.ino !== stat.ino ||
        opened.dev !== stat.dev ||
        opened.size !== 0
      )
        deny();
      fs.writeFileSync(fd, result.json, { encoding: "utf8" });
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    console.log("OWNER_PUBLIC_KEYS_SHA256=" + result.sha256);
  } catch {
    console.error("OWNER_PUBLIC_KEYSET_IMPORT=BLOCKED");
    process.exitCode = 2;
  }
}
