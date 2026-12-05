import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { verifyDormantInstalledPairBytes } from "../src/windows-dormant-installed-binaries.js";

function fixture(t) {
  // GitHub Windows TEMP may have a different spelling from the canonical
  // volume path (short names, long names and drive letter casing).
  // Keep production's strict realpath gate; normalize only this test fixture.
  const base = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "kmj-native-installed-")),
  );
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "KMJ-CodeBridge-SignedUpdate");
  const dir = path.join(base, "KMJ");
  fs.mkdirSync(root);
  fs.mkdirSync(dir);
  const artifacts = {
    supervisorExe: Buffer.alloc(256, 0x41),
    ownerControlExe: Buffer.alloc(512, 0x42),
  };
  const supervisor = path.join(dir, "kmj-supervisor-v2.exe");
  const control = path.join(dir, "kmj-supervisorctl.exe");
  fs.writeFileSync(supervisor, artifacts.supervisorExe);
  fs.writeFileSync(control, artifacts.ownerControlExe);
  return { root, artifacts, supervisor, control };
}

test("installed native bytes are exact, without granting DACL or LIVE credit", (t) => {
  const f = fixture(t);
  const receipt = verifyDormantInstalledPairBytes(f.root, f.artifacts);
  assert.equal(receipt.installedNativePairBytesVerified, true);
  assert.equal(receipt.installedNativePairAclVerified, false);
  assert.equal(receipt.activationAuthorized, false);
  assert.equal(receipt.agentHealthVerified, false);
});

test("installed native image mismatch or missing file fails closed", (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.control, Buffer.alloc(512, 0x33));
  assert.throws(
    () => verifyDormantInstalledPairBytes(f.root, f.artifacts),
    /WINDOWS_DORMANT_INSTALLED_PAIR_BYTES_UNVERIFIED/,
  );
  fs.writeFileSync(f.control, f.artifacts.ownerControlExe);
  fs.unlinkSync(f.supervisor);
  assert.throws(() => verifyDormantInstalledPairBytes(f.root, f.artifacts));
});

test("installed native images reject links and nonfixed roots", (t) => {
  const f = fixture(t);
  assert.throws(
    () => verifyDormantInstalledPairBytes(path.dirname(f.root), f.artifacts),
    /WINDOWS_DORMANT_INSTALLED_PAIR_BYTES_UNVERIFIED/,
  );
  if (process.platform === "win32")
    return t.skip("Link creation requires host privileges on Windows");
  fs.renameSync(f.supervisor, f.supervisor + ".bak");
  fs.symlinkSync(f.supervisor + ".bak", f.supervisor);
  assert.throws(
    () => verifyDormantInstalledPairBytes(f.root, f.artifacts),
    /WINDOWS_DORMANT_INSTALLED_PAIR_BYTES_UNVERIFIED/,
  );
});
