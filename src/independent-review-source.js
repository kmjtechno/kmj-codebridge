// Read-only, bounded immutable Git review input. The host adapter supplies
// the trusted repository path and independently observed PR/base identities.
// No checkout, network access, hooks, build, approval or deployment.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SHA = /^[a-f0-9]{40}$/;
const DOC = /^docs\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.md$/;
const MAX = 65536;
const match = (pattern, value) =>
  typeof value === "string" && pattern.exec(value)?.[0] === value;

function need(ok, reason) {
  if (!ok) throw Error(reason);
}

function git(repo, args, maxBuffer = MAX) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)),
  );
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_ALLOW_PROTOCOL: "",
    GIT_NO_LAZY_FETCH: "1",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
  });
  try {
    return execFileSync(
      "git",
      [
        "--no-replace-objects",
        "--no-pager",
        "-C",
        repo,
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      {
        env,
        maxBuffer,
        timeout: 10000,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
  } catch {
    throw Error("REVIEW_IMMUTABLE_GIT_UNAVAILABLE");
  }
}

function utf8(raw) {
  let value;
  try {
    value = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    throw Error("REVIEW_SOURCE_NOT_TEXT");
  }
  need(
    Buffer.from(value).equals(raw) &&
      !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value),
    "REVIEW_SOURCE_NOT_TEXT",
  );
  return value;
}

function blob(repo, sha) {
  need(match(SHA, sha), "REVIEW_BLOB_ID");
  const raw = git(repo, ["cat-file", "blob", sha]);
  const actual = createHash("sha1")
    .update("blob " + raw.length + "\0")
    .update(raw)
    .digest("hex");
  need(actual === sha, "REVIEW_BLOB_MISMATCH");
  return utf8(raw);
}

export function collectIndependentReviewSource({
  repositoryPath,
  head,
  base,
  changedFiles,
  allowedPaths,
  maxChangedFiles = 16,
  maxInputBytes = MAX,
}) {
  need(
    typeof repositoryPath === "string" &&
      path.isAbsolute(repositoryPath) &&
      fs.realpathSync(repositoryPath) === repositoryPath &&
      match(SHA, head) &&
      match(SHA, base) &&
      Number.isSafeInteger(changedFiles) &&
      changedFiles > 0 &&
      Number.isSafeInteger(maxChangedFiles) &&
      maxChangedFiles > 0 &&
      maxChangedFiles <= 16 &&
      changedFiles <= maxChangedFiles &&
      Number.isSafeInteger(maxInputBytes) &&
      maxInputBytes > 0 &&
      maxInputBytes <= MAX &&
      Array.isArray(allowedPaths) &&
      allowedPaths.length > 0 &&
      allowedPaths.length <= 64 &&
      allowedPaths.every((file) => match(DOC, file)) &&
      new Set(allowedPaths).size === allowedPaths.length,
    "REVIEW_SOURCE_SCOPE",
  );
  need(
    git(repositoryPath, ["rev-parse", "--is-shallow-repository"])
      .toString()
      .trim() === "false" &&
      git(repositoryPath, ["cat-file", "-t", head]).toString().trim() ===
        "commit" &&
      git(repositoryPath, ["cat-file", "-t", base]).toString().trim() ===
        "commit",
    "REVIEW_SOURCE_HISTORY_UNVERIFIED",
  );
  const mergeBase = git(repositoryPath, ["merge-base", "--all", base, head])
    .toString()
    .trim();
  need(match(SHA, mergeBase), "REVIEW_MERGE_BASE_AMBIGUOUS");
  const raw = git(repositoryPath, [
    "diff-tree",
    "--no-commit-id",
    "--raw",
    "--no-abbrev",
    "-r",
    "-z",
    "--no-renames",
    mergeBase,
    head,
  ]);
  const parts = raw.toString("utf8").split("\0");
  need(
    Buffer.from(raw.toString("utf8")).equals(raw) &&
      parts.pop() === "" &&
      parts.length === changedFiles * 2,
    "REVIEW_FILE_COVERAGE",
  );
  const files = [];
  const seen = new Set();
  let total = 0;
  for (let i = 0; i < parts.length; i += 2) {
    const header =
      /^:(000000|100644) (100644) ([a-f0-9]{40}) ([a-f0-9]{40}) ([AM])$/.exec(
        parts[i],
      );
    const file = parts[i + 1];
    need(
      header &&
        header[0] === parts[i] &&
        match(DOC, file) &&
        allowedPaths.includes(file) &&
        !seen.has(file),
      "REVIEW_FILE_OUTSIDE_POLICY",
    );
    seen.add(file);
    const [, oldMode, newMode, oldBlob, newBlob, status] = header;
    need(
      status === "A"
        ? oldMode === "000000" && oldBlob === "0".repeat(40)
        : oldMode === "100644" && oldBlob !== "0".repeat(40),
      "REVIEW_FILE_MODE",
    );
    const before = status === "A" ? null : blob(repositoryPath, oldBlob);
    const after = blob(repositoryPath, newBlob);
    total += Buffer.byteLength(before ?? "") + Buffer.byteLength(after);
    need(total <= maxInputBytes, "REVIEW_INPUT_LIMIT");
    files.push({
      path: file,
      status: status === "A" ? "added" : "modified",
      oldMode,
      newMode,
      oldBlob,
      newBlob,
      before,
      after,
    });
  }
  const patch = utf8(
    git(repositoryPath, [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--no-color",
      "--text",
      "--full-index",
      mergeBase,
      head,
      "--",
      ...files.map((file) => file.path),
    ]),
  );
  const input = { head, base, mergeBase, files, patch };
  const encoded = JSON.stringify(input);
  need(
    patch.length > 0 && Buffer.byteLength(encoded) <= maxInputBytes,
    "REVIEW_INPUT_LIMIT",
  );
  return {
    ...input,
    inputDigest: createHash("sha256").update(encoded).digest("hex"),
    scope: "IMMUTABLE_SOURCE_ONLY",
    approvalSubmitted: false,
    mergeAuthorized: false,
  };
}
