import fs from "node:fs";
import { posix as path } from "node:path";
import { STAGE_GATEWAY_CONFIG } from "./stage-gateway-config.js";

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
  const stage = configPath === STAGE_GATEWAY_CONFIG;
  const groupReadable = stage && (file.mode & 0o777) === 0o640;
  if (
    !file.isFile() ||
    file.isSymbolicLink() ||
    file.uid !== 0 ||
    file.nlink !== 1 ||
    (stage && ![0o600, 0o640].includes(file.mode & 0o7777)) ||
    (!groupReadable && (file.mode & 0o077) !== 0) ||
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
    if (
      stage &&
      parent === path.dirname(STAGE_GATEWAY_CONFIG) &&
      ((stat.mode & 0o027) !== 0 ||
        (groupReadable &&
          (!Number.isSafeInteger(file.gid) ||
            file.gid < 0 ||
            file.gid !== stat.gid)))
    )
      reject("REPO_REPAIR_STAGE_GROUP_UNTRUSTED");
    if (parent === path.dirname(parent)) break;
  }
  return true;
}
