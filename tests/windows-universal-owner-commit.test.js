import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  verifyWindowsNtfsAclDescriptor,
  verifyWindowsProcessIdentityCorrelation,
} from "../src/windows-ntfs-acl-verify.js";
import { commitUniversalWindowsOwnerStage } from "../src/windows-universal-owner-commit.js";

const OWNER_SID = "S-1-5-21-3623811015-3361044348-30300820-1001";
const SERVICE_SID =
  "S-1-5-80-123456789-987654321-111111111-222222222-333333333";
const SHA = (data) => createHash("sha256").update(data).digest("hex");

function cleanAcl(overrides = {}) {
  return {
    ownerSid: OWNER_SID,
    areAccessRulesProtected: true,
    isReparsePoint: false,
    isSymbolicLink: false,
    hardLinkCount: 1,
    accessRules: [
      { sid: OWNER_SID, type: "Allow", isInherited: false },
      { sid: "S-1-5-18", type: "Allow", isInherited: false },
      { sid: "S-1-5-32-544", type: "Allow", isInherited: false },
    ],
    ...overrides,
  };
}

test("NTFS ACL verifier accepts owner-private non-inherited descriptor and optional service SID", () => {
  const res = verifyWindowsNtfsAclDescriptor(cleanAcl(), {
    expectedOwnerSid: OWNER_SID,
  });
  assert.equal(res.verified, true);
  assert.equal(res.inheritanceDisabled, true);

  const svcAcl = cleanAcl({
    accessRules: [
      ...cleanAcl().accessRules,
      { sid: SERVICE_SID, type: "Allow", isInherited: false },
    ],
  });
  const resSvc = verifyWindowsNtfsAclDescriptor(svcAcl, {
    expectedOwnerSid: OWNER_SID,
    allowServiceSid: SERVICE_SID,
  });
  assert.equal(resSvc.verified, true);
});

test("NTFS ACL verifier rejects Everyone, Users, inheritance, reparse points, and hardlinks", () => {
  const badCases = [
    cleanAcl({ areAccessRulesProtected: false }),
    cleanAcl({ isReparsePoint: true }),
    cleanAcl({ isSymbolicLink: true }),
    cleanAcl({ hardLinkCount: 2 }),
    cleanAcl({ ownerSid: "S-1-5-21-1-2-3-9999" }),
    cleanAcl({
      accessRules: [
        { sid: OWNER_SID, type: "Allow", isInherited: false },
        { sid: "S-1-1-0", type: "Allow", isInherited: false },
      ],
    }),
    cleanAcl({
      accessRules: [
        { sid: OWNER_SID, type: "Allow", isInherited: false },
        { sid: "S-1-5-32-545", type: "Allow", isInherited: false },
      ],
    }),
    cleanAcl({
      accessRules: [{ sid: OWNER_SID, type: "Allow", isInherited: true }],
    }),
  ];
  for (const bad of badCases) {
    assert.throws(
      () =>
        verifyWindowsNtfsAclDescriptor(bad, { expectedOwnerSid: OWNER_SID }),
      /WINDOWS_ACL_UNVERIFIED/,
    );
  }
});

test("Windows process identity correlation verifies matching revision and rejects drift", () => {
  const revA = "0d0c1de75dc38b59b0c27f88cb605732f0621369";
  const revB = "4f0a96ceba203315262da219d51b554e716355c9";
  const observed = {
    pid: 4812,
    creationTimeIso: "2026-12-19T10:00:00.000Z",
    ownerSid: OWNER_SID,
    executablePath: String.raw`C:\Program Files\nodejs\node.exe`,
    configPath: String.raw`C:\Users\KMJ\AppData\Local\KMJ-CodeBridge\private\devices\kmj-codebridge-desktop-k3ahhem\agent.json`,
    runningRevision: revA,
  };
  const expected = {
    servicePid: 4812,
    ownerSid: OWNER_SID,
    executablePath: observed.executablePath,
    configPath: observed.configPath,
    supervisorReleaseMarkerRevision: revA,
  };
  const ok = verifyWindowsProcessIdentityCorrelation(observed, expected);
  assert.equal(ok.verified, true);
  assert.equal(ok.correlated, true);

  assert.throws(
    () =>
      verifyWindowsProcessIdentityCorrelation(
        { ...observed, runningRevision: revB },
        expected,
      ),
    /WINDOWS_PROCESS_IDENTITY_NOT_CORRELATED/,
  );
  assert.throws(
    () =>
      verifyWindowsProcessIdentityCorrelation(
        { ...observed, ownerSid: "S-1-5-21-9-9-9-9999" },
        expected,
      ),
    /WINDOWS_PROCESS_IDENTITY_UNVERIFIED/,
  );
});

test("universal Windows owner commit atomically swaps config and lease and rolls back on failure", (t) => {
  // Deterministically reproduce back-to-back commits within one millisecond.
  t.mock.method(Date, "now", () => 1798540090790);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-win-commit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const configPath = path.join(dir, "agent.json");
  const leasePath = path.join(dir, "owner-admin-entitlement.jws");
  const configStagePath = path.join(dir, "agent.stage.json");
  const leaseStagePath = path.join(dir, "lease.stage.jws");

  const currentCfg = JSON.stringify({
    id: "kmj-codebridge-desktop-k3ahhem",
    tenant: "tenant-01",
    stateDir: String.raw`C:\Users\Owner\AppData\Local\KMJ-CodeBridge\private\devices\kmj-codebridge-desktop-k3ahhem\state`,
    projects: [{ id: "kmj-codebridge", root: String.raw`D:\KMJ CodeBridge` }],
    license: { mode: "free" },
  });
  const stagedCfg = JSON.stringify({
    id: "kmj-codebridge-desktop-k3ahhem",
    tenant: "tenant-01",
    stateDir: String.raw`C:\Users\Owner\AppData\Local\KMJ-CodeBridge\private\devices\kmj-codebridge-desktop-k3ahhem\state`,
    projects: [{ id: "kmj-codebridge", root: String.raw`D:\KMJ CodeBridge` }],
    license: { mode: "signed", fallbackToFree: false },
  });
  const stagedLease = "signed.owner.lease.token\n";

  fs.writeFileSync(configPath, currentCfg);
  fs.writeFileSync(configStagePath, stagedCfg);
  fs.writeFileSync(leaseStagePath, stagedLease);

  const aclDescriptors = {
    baseDir: cleanAcl(),
    stateDir: cleanAcl(),
    configStage: cleanAcl(),
    leaseStage: cleanAcl(),
  };

  // 1. Rollback test when post-commit verification fails.
  const rolledBack = commitUniversalWindowsOwnerStage({
    configPath,
    leasePath,
    configStagePath,
    leaseStagePath,
    expectedCurrentConfigSha256: SHA(currentCfg),
    expectedStagedConfigSha256: SHA(stagedCfg),
    expectedStagedLeaseSha256: SHA(stagedLease),
    expectedOwnerSid: OWNER_SID,
    aclDescriptors,
    ownerConfirmed: true,
    agentIdleOrStopped: true,
    postCommitVerify: () => {
      const e = new Error("POST_HEALTH_FAILED");
      e.code = "POST_HEALTH_FAILED";
      throw e;
    },
  });
  assert.equal(rolledBack.state, "ROLLED_BACK");
  assert.equal(rolledBack.secretOutput, "NONE");
  assert.equal(fs.readFileSync(configPath, "utf8"), currentCfg);
  assert.equal(fs.existsSync(leasePath), false);

  // 2. Clean commit test.
  const committed = commitUniversalWindowsOwnerStage({
    configPath,
    leasePath,
    configStagePath,
    leaseStagePath,
    expectedCurrentConfigSha256: SHA(currentCfg),
    expectedStagedConfigSha256: SHA(stagedCfg),
    expectedStagedLeaseSha256: SHA(stagedLease),
    expectedOwnerSid: OWNER_SID,
    aclDescriptors,
    ownerConfirmed: true,
    agentIdleOrStopped: true,
  });
  assert.equal(committed.state, "COMMITTED");
  assert.equal(committed.secretOutput, "NONE");
  assert.notEqual(committed.configBackupName, rolledBack.configBackupName);
  for (const name of [
    rolledBack.configBackupName,
    committed.configBackupName,
  ]) {
    assert.equal(fs.readFileSync(path.join(dir, name), "utf8"), currentCfg);
  }
  assert.equal(fs.readFileSync(configPath, "utf8"), stagedCfg);
  assert.equal(fs.readFileSync(leasePath, "utf8"), stagedLease);

  // 3. PowerShell wrapper contract check (no machine-specific hardcoding).
  const ps1 = fs.readFileSync(
    path.resolve("scripts/windows/commit-universal-owner-signed-runtime.ps1"),
    "utf8",
  );
  assert.match(ps1, /ConfirmOwnerReviewedCommit/);
  assert.match(ps1, /AreAccessRulesProtected/);
  assert.match(ps1, /ReparsePoint/);
  assert.match(ps1, /SECRET_OUTPUT=NONE/);
  assert.doesNotMatch(ps1, /DESKTOP-5FVJMET|P520/i);
});
