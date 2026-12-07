#!/usr/bin/env node
// Local owner preparation only. No network, credential loading, agent
// configuration changes, task enqueue or inference. Prompt bytes stay in a
// new private file outside the repository, never in console output.
import fs from "node:fs";
import path from "node:path";
import { prepareNativeDevicePilotReview } from "../src/autopilot-coding-worker.js";

const fail = () => {
  throw new Error("NATIVE_DEVICE_PILOT_OFFLINE_REVIEW_DENIED");
};
const inside = (root, candidate) => {
  const rel = path.relative(root, candidate);
  return (
    rel === "" ||
    (!path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep))
  );
};

function privateDirectory(directory, uid) {
  if (
    !path.isAbsolute(directory) ||
    fs.realpathSync(directory) !== path.resolve(directory)
  )
    fail();
  const stat = fs.lstatSync(directory);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    stat.uid !== uid ||
    (stat.mode & 0o077) !== 0
  )
    fail();
}

function readSpec(filename, uid) {
  privateDirectory(path.dirname(filename), uid);
  const fd = fs.openSync(
    filename,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
  );
  try {
    const stat = fs.fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== uid ||
      (stat.mode & 0o077) !== 0 ||
      stat.size < 1 ||
      stat.size > 16384
    )
      fail();
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const size = fs.readSync(
        fd,
        bytes,
        offset,
        bytes.length - offset,
        offset,
      );
      if (size < 1) fail();
      offset += size;
    }
    const after = fs.fstatSync(fd);
    if (
      after.size !== stat.size ||
      after.mtimeMs !== stat.mtimeMs ||
      after.ctimeMs !== stat.ctimeMs
    )
      fail();
    return JSON.parse(bytes.toString("utf8"));
  } finally {
    fs.closeSync(fd);
  }
}

try {
  const [specFlag, specPath, outFlag, outPath, confirmation, ...rest] =
    process.argv.slice(2);
  const uid = process.getuid?.();
  if (
    process.platform !== "linux" ||
    !Number.isSafeInteger(uid) ||
    specFlag !== "--spec" ||
    outFlag !== "--output" ||
    confirmation !== "--confirm-offline-review" ||
    rest.length !== 0 ||
    typeof specPath !== "string" ||
    typeof outPath !== "string" ||
    !path.isAbsolute(specPath) ||
    !path.isAbsolute(outPath)
  )
    fail();

  const spec = readSpec(specPath, uid);
  if (
    !spec ||
    typeof spec !== "object" ||
    Array.isArray(spec) ||
    Object.keys(spec).sort().join(",") !==
      "device,head,maxTokens,objective,project,recipe,root,tenant" ||
    typeof spec.root !== "string" ||
    !path.isAbsolute(spec.root) ||
    !spec.recipe ||
    Object.keys(spec.recipe).sort().join(",") !==
      "approvedSourceHead,contextPaths,paths,verifyGate"
  )
    fail();

  const root = fs.realpathSync(spec.root);
  const output = path.resolve(outPath);
  privateDirectory(path.dirname(output), uid);
  if (inside(root, output) || inside(root, path.resolve(specPath))) fail();
  const prepared = prepareNativeDevicePilotReview({ ...spec, root });
  const fd = fs.openSync(
    output,
    fs.constants.O_WRONLY |
      fs.constants.O_CREAT |
      fs.constants.O_EXCL |
      fs.constants.O_NOFOLLOW,
    0o600,
  );
  try {
    fs.writeFileSync(fd, prepared.body, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }

  console.log(
    JSON.stringify({
      status: "OFFLINE_REVIEW_PREPARED_NOT_APPROVED",
      head: prepared.head,
      bodySha256: prepared.bodySha256,
      scopeDigest: prepared.scopeDigest,
      inference: "NOT_EXECUTED",
      approval: "NOT_GRANTED",
    }),
  );
} catch {
  console.error("NATIVE_DEVICE_PILOT_OFFLINE_REVIEW_DENIED");
  process.exitCode = 1;
}
