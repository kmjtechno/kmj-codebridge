import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  attestInstalledV3ExactController,
  createSupervisorHandler,
} from "../src/supervisor.js";

const SHA = "a".repeat(40);
const ROOT = "/usr/local/lib/kmj-codebridge-release-v3";
const CONTROLLER =
  ROOT + "/scripts/production/owner_elite_artifact_release_v3.py";
const DIRECTORIES = [
  "/usr",
  "/usr/local",
  "/usr/local/lib",
  ROOT,
  ROOT + "/scripts",
  ROOT + "/scripts/production",
];

test("V3 controller pin verifies every root-owned parent and exact bytes", () => {
  const raw = Buffer.alloc(1024, 65);
  const expectedSha256 = createHash("sha256").update(raw).digest("hex");
  const folder = {
    isDirectory: () => true,
    isSymbolicLink: () => false,
    uid: 0,
    mode: 0o40755,
  };
  const leaf = {
    isFile: () => true,
    isSymbolicLink: () => false,
    uid: 0,
    mode: 0o100644,
    nlink: 1,
    size: raw.length,
  };
  const attest = (overrides = {}, data = raw) =>
    attestInstalledV3ExactController({
      lstat: (path) => overrides[path] ?? (path === CONTROLLER ? leaf : folder),
      readBytes: () => data,
      expectedSha256,
    });
  assert.equal(attest(), true);
  assert.equal(attest({}, Buffer.alloc(1024, 66)), false);
  assert.equal(attest({ [CONTROLLER]: { ...leaf, uid: 1000 } }), false);
  assert.equal(attest({ [CONTROLLER]: { ...leaf, nlink: 2 } }), false);
  assert.equal(attest({ [CONTROLLER]: { ...leaf, mode: 0o100666 } }), false);
  assert.equal(
    attest({ [DIRECTORIES[1]]: { ...folder, mode: 0o40777 } }),
    false,
  );
  assert.equal(
    attest({ [DIRECTORIES[1]]: { ...folder, isSymbolicLink: () => true } }),
    false,
  );
  assert.equal(attest({ [DIRECTORIES[3]]: { ...folder, uid: 1001 } }), false);
});

test("ELITE dev only accepts exact fixed request with enrolled controller", async () => {
  const sent = [];
  const h = createSupervisorHandler({
    profile: "codebridge-dev-elite",
    lstat: (path) => {
      const rootDirs = new Set(DIRECTORIES);
      if (rootDirs.has(path))
        return {
          isDirectory: () => true,
          isSymbolicLink: () => false,
          uid: 0,
          mode: 0o40755,
        };
      return {
        isFile: () => true,
        isSymbolicLink: () => false,
        uid: 0,
        mode: 0o100644,
        nlink: 1,
        size: 10000,
      };
    },
    readV3Bytes: () => Buffer.alloc(10000, 65),
    startV3ExactRequest: (value) => sent.push(value),
  });
  const payload = {
    op: "artifact_v3_exact_request",
    revision: SHA,
    confirmation: "RELEASE_CURRENT_HEAD_V3_EXACT",
  };
  // The fake source is NOT the production-pinned successor; fail closed.
  await assert.rejects(
    () => h(payload),
    /SUPERVISOR_V3_EXACT_CONTROLLER_NOT_INSTALLED/,
  );
  await assert.rejects(
    () => h({ ...payload, revision: "../etc/passwd" }),
    /SUPERVISOR_V3_REQUEST_NOT_APPROVED/,
  );
  await assert.rejects(
    () => h({ ...payload, confirmation: "WRONG" }),
    /SUPERVISOR_V3_REQUEST_NOT_APPROVED/,
  );
  await assert.rejects(
    () => h({ ...payload, cmd: "whoami" }),
    /INVALID_SUPERVISOR_REQUEST/,
  );
  assert.deepEqual(sent, []);
  const cloud = createSupervisorHandler({ profile: "cloudos-elite" });
  await assert.rejects(
    () => cloud(payload),
    /SUPERVISOR_OPERATION_NOT_ALLOWED/,
  );
});
