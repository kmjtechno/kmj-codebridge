import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

const ENDPOINT = "https://kmjtechno.com/mcp";
const NAME = "kmj-codebridge";
const LIMIT = 256 * 1024;
const CLIENTS = Object.freeze({
  "vscode-json": {
    directory: ".vscode",
    collection: "servers",
    server: { type: "http", url: ENDPOINT },
  },
  "cursor-json": {
    directory: ".cursor",
    collection: "mcpServers",
    server: { url: ENDPOINT },
  },
});

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeDirectory(directory) {
  const stat = fs.lstatSync(directory);
  return (
    stat.isDirectory() &&
    !stat.isSymbolicLink() &&
    path.relative(fs.realpathSync.native(directory), directory) === ""
  );
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.nlink === 1n && b.nlink === 1n;
}

// Never print existing configuration, arbitrary filesystem paths, or errors.
// No executable, credential, user-level setting, or marketplace is touched.
function readBoundedConfig(file) {
  const before = fs.lstatSync(file, { bigint: true });
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.nlink !== 1n ||
    before.size > BigInt(LIMIT)
  )
    throw Error("UNSAFE_CONFIG");
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
  );
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!sameFile(before, opened)) throw Error("CONFIG_CHANGED");
    const bytes = Buffer.alloc(LIMIT + 1);
    let length = 0;
    while (length < bytes.length) {
      const n = fs.readSync(fd, bytes, length, bytes.length - length, length);
      if (n === 0) break;
      length += n;
    }
    const after = fs.fstatSync(fd, { bigint: true });
    const named = fs.lstatSync(file, { bigint: true });
    if (
      length > LIMIT ||
      BigInt(length) !== before.size ||
      !sameFile(before, after) ||
      !sameFile(after, named) ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      after.mtimeNs !== named.mtimeNs ||
      before.ctimeNs !== after.ctimeNs ||
      after.ctimeNs !== named.ctimeNs
    )
      throw Error("CONFIG_CHANGED");
    return new TextDecoder("utf-8", { fatal: true }).decode(
      bytes.subarray(0, length),
    );
  } finally {
    fs.closeSync(fd);
  }
}

// Explicit local-operator install into a trusted project directory only.
// Existing files are NEVER replaced, even to merge another MCP server. This
// avoids silently deleting JSONC comments, settings, credentials or a user's
// existing transport. A crash during exclusive creation may leave an
// incomplete new file: the next invocation refuses to overwrite it.
export function installWorkspaceClientConfig({ workspace, format, url } = {}) {
  if (
    typeof format !== "string" ||
    !Object.hasOwn(CLIENTS, format) ||
    url !== ENDPOINT
  )
    return { status: "UNSUPPORTED_WORKSPACE_PROFILE" };

  const client = CLIENTS[format];
  const relative = client.directory + "/mcp.json";
  const result = (status) => ({
    status,
    file: relative,
    oauthRequired: true,
    connectionVerified: false,
    extensionInstalled: false,
  });

  if (
    typeof workspace !== "string" ||
    !workspace.trim() ||
    workspace.includes("\0")
  )
    return result("LOCAL_WORKSPACE_REQUIRED");

  let root, folder, file;
  try {
    root = path.resolve(workspace);
    if (
      root === path.parse(root).root ||
      (process.platform === "win32" && root.startsWith("\\\\")) ||
      !safeDirectory(root)
    )
      return result("UNSAFE_WORKSPACE");
    folder = path.join(root, client.directory);
    file = path.join(folder, "mcp.json");
    try {
      fs.mkdirSync(folder);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    if (!safeDirectory(root) || !safeDirectory(folder))
      return result("UNSAFE_WORKSPACE");
  } catch {
    return result("LOCAL_WORKSPACE_UNAVAILABLE");
  }

  const expected = {
    [client.collection]: { [NAME]: client.server },
  };
  const content = JSON.stringify(expected, null, 2) + "\n";

  try {
    // lstat detects broken links as well as normal existing files.
    fs.lstatSync(file);
    let current;
    try {
      current = JSON.parse(readBoundedConfig(file));
    } catch {
      return result("EXISTING_CONFIG_REVIEW_REQUIRED");
    }
    if (
      record(current) &&
      Object.hasOwn(current, client.collection) &&
      record(current[client.collection]) &&
      Object.hasOwn(current[client.collection], NAME) &&
      isDeepStrictEqual(current[client.collection][NAME], client.server)
    )
      return result("ALREADY_CONFIGURED");
    return result("EXISTING_CONFIG_REVIEW_REQUIRED");
  } catch (error) {
    if (error.code !== "ENOENT")
      return result("EXISTING_CONFIG_REVIEW_REQUIRED");
  }

  try {
    if (!safeDirectory(root) || !safeDirectory(folder))
      return result("UNSAFE_WORKSPACE");
    const fd = fs.openSync(file, "wx", 0o600);
    try {
      fs.writeFileSync(fd, content, "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (
      !safeDirectory(root) ||
      !safeDirectory(folder) ||
      readBoundedConfig(file) !== content
    )
      return result("CREATION_NOT_VERIFIED");
    return result("CREATED");
  } catch {
    // Never remove a file that may belong to a concurrent writer. No retry,
    // fallback, truncation, backup copy of private settings or auto-migration.
    return result("CREATION_NOT_VERIFIED");
  }
}
