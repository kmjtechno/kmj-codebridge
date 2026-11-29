import fs from "node:fs";
import { posix as path } from "node:path";

// This guard protects Linux gateway paths, even in cross-platform tests.

// The caller must already have root privileges and a verified private grant.
// Protect the entire pathname hierarchy against untrusted parent replacement.
// No paths or file contents are returned in errors or diagnostic receipts.
export function assertProtectedGatewayWritePath(
  configPath,
  { lstat = fs.lstatSync, realpath = fs.realpathSync } = {},
) {
  const reject = (reason) => {
    throw new Error(reason);
  };
  if (
    typeof configPath !== "string" ||
    !path.isAbsolute(configPath) ||
    path.resolve(configPath) !== configPath
  )
    reject("REPO_REPAIR_CONFIG_PATH_UNSAFE");
  const file = lstat(configPath);
  if (
    !file.isFile() ||
    file.isSymbolicLink() ||
    file.uid !== 0 ||
    file.nlink !== 1 ||
    (file.mode & 0o077) !== 0 ||
    realpath(configPath) !== configPath
  )
    reject("REPO_REPAIR_CONFIG_OWNER_UNTRUSTED");
  for (let parent = path.dirname(configPath); ; parent = path.dirname(parent)) {
    const stat = lstat(parent);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      stat.uid !== 0 ||
      (stat.mode & 0o022) !== 0 ||
      realpath(parent) !== parent
    )
      reject("REPO_REPAIR_PARENT_UNTRUSTED");
    if (parent === path.dirname(parent)) break;
  }
  return true;
}
