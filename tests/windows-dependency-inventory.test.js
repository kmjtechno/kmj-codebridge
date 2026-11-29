import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { materializeWindowsRuntimeArchive } from "../src/windows-runtime-materialize.js";
import { verifyWindowsInstalledDependencyInventory } from "../src/windows-dependency-inventory.js";
import { verifyWindowsOfflineDependencyReadback } from "../src/windows-offline-dependencies.js";

const revision = "a".repeat(40);
const root = "kmj-codebridge-0.3.2-" + revision.slice(0, 12);

function member(name, type, data = "") {
  const bytes = Buffer.from(data);
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "ascii");
  header.write(bytes.length.toString(8).padStart(11, "0"), 124);
  header[156] = type.charCodeAt(0);
  header.write("ustar", 257);
  header.write("00", 263);
  header.fill(32, 148, 156);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(sum.toString(8).padStart(6, "0"), 148);
  header[154] = 0;
  return Buffer.concat([
    header,
    bytes,
    Buffer.alloc((512 - (bytes.length % 512)) % 512),
  ]);
}

function pax(key, value) {
  const row = " " + key + "=" + value + "\n";
  let length = row.length + 1;
  while (String(length).length + row.length !== length) {
    length = String(length).length + row.length;
  }
  return String(length) + row;
}

const packageIdentity = {
  name: "@kmjtechno/codebridge",
  version: "0.3.2",
  type: "module",
  codebridgeAgentUpdateProtocol: 1,
  dependencies: { fixture: "1.0.0" },
};
const lockIdentity = {
  name: packageIdentity.name,
  version: packageIdentity.version,
  lockfileVersion: 3,
  packages: {
    "": {
      name: packageIdentity.name,
      version: packageIdentity.version,
      dependencies: packageIdentity.dependencies,
    },
    "node_modules/fixture": {
      version: "1.0.0",
      resolved: "https://registry.npmjs.org/fixture/-/fixture-1.0.0.tgz",
      integrity: "sha512-" + "A".repeat(86) + "==",
    },
  },
};

function fixture(extra = [], globalRevision = revision, lock = lockIdentity) {
  const tar = Buffer.concat([
    member("pax_global_header", "g", pax("comment", globalRevision)),
    member(root + "/", "5"),
    member(root + "/package.json", "0", JSON.stringify(packageIdentity)),
    member(root + "/package-lock.json", "0", JSON.stringify(lock)),
    member(root + "/src/", "5"),
    member(root + "/src/cli.js", "0", "console.log('fixture');"),
    ...extra,
    Buffer.alloc(1024),
  ]);
  const archive = gzipSync(tar);
  const manifest = {
    schema: 1,
    product: "KMJ CodeBridge",
    channel: "stable",
    sequence: 43,
    version: "0.3.2",
    revision,
    archive:
      "https://kmjtechno.com/codebridge/releases/stable/" +
      revision +
      "/" +
      root +
      ".tar.gz",
    sha256: createHash("sha256").update(archive).digest("hex"),
    bytes: archive.length,
    nodeMajor: 24,
    publishedAt: "2026-11-28T07:28:16.932Z",
    keyId: "kmj-release-2026",
  };
  return { archive, manifest };
}

function setup(t) {
  const parent = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-dependency-"),
  );
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const { archive, manifest } = fixture();
  const { stage } = materializeWindowsRuntimeArchive(archive, manifest, parent);
  const modules = path.join(stage, "node_modules");
  const pkg = path.join(modules, "fixture");
  fs.mkdirSync(pkg, { recursive: true });
  const metadata = path.join(pkg, "package.json");
  fs.writeFileSync(
    metadata,
    JSON.stringify({ name: "fixture", version: "1.0.0" }),
  );
  return {
    modules,
    pkg,
    metadata,
    stage,
    verifyCombined: () =>
      verifyWindowsOfflineDependencyReadback(archive, manifest, stage),
    verify: () =>
      verifyWindowsInstalledDependencyInventory(archive, manifest, stage),
  };
}

test("dependency inventory verifies exact identity without claiming content", (t) => {
  const { verify } = setup(t);
  const receipt = verify();
  assert.equal(receipt.dependencyInventoryVerified, true);
  assert.equal(receipt.dependencies, 1);
  assert.equal(receipt.dependencyContentVerified, false);
  assert.equal(receipt.runtimePreflightVerified, false);
});

test("dependency inventory rejects wrong version or undeclared package", (t) => {
  const { verify, metadata, modules } = setup(t);
  fs.writeFileSync(
    metadata,
    JSON.stringify({ name: "fixture", version: "2.0.0" }),
  );
  assert.throws(verify, /WINDOWS_UPDATE_DEPENDENCY_TREE_UNVERIFIED/);
  fs.writeFileSync(
    metadata,
    JSON.stringify({ name: "fixture", version: "1.0.0" }),
  );
  fs.mkdirSync(path.join(modules, "extra"));
  assert.throws(verify, /WINDOWS_UPDATE_DEPENDENCY_TREE_UNVERIFIED/);
});

test("dependency inventory rejects linked package metadata", (t) => {
  const { verify, metadata, pkg } = setup(t);
  fs.linkSync(metadata, path.join(pkg, "alias.json"));
  assert.throws(verify, /WINDOWS_UPDATE_DEPENDENCY_TREE_UNVERIFIED/);
});

test("combined offline readback requires signed source and exact dependency identity", (t) => {
  const { verifyCombined, stage, metadata } = setup(t);
  const receipt = verifyCombined();
  assert.equal(receipt.postInstallSourceVerified, true);
  assert.equal(receipt.dependencyInventoryVerified, true);
  assert.equal(receipt.dependencyContentVerified, false);
  assert.equal(receipt.protectedStageVerified, false);
  assert.equal(receipt.runtimePreflightVerified, false);
  assert.equal(receipt.activationAttempted, false);
  fs.writeFileSync(
    metadata,
    JSON.stringify({ name: "fixture", version: "2.0.0" }),
  );
  assert.throws(verifyCombined, /WINDOWS_UPDATE_DEPENDENCY_TREE_UNVERIFIED/);
  fs.writeFileSync(
    metadata,
    JSON.stringify({ name: "fixture", version: "1.0.0" }),
  );
  fs.writeFileSync(path.join(stage, "src", "cli.js"), "changed");
  assert.throws(verifyCombined, /WINDOWS_UPDATE_STAGE_CONTENT_MISMATCH/);
});
