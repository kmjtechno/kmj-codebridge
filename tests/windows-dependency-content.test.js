import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { materializeWindowsRuntimeArchive } from "../src/windows-runtime-materialize.js";
import { verifyWindowsInstalledDependencyContent } from "../src/windows-dependency-content.js";
import { verifyWindowsOfflineDependencyContentReadback } from "../src/windows-offline-dependencies.js";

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

function setup(t, extra = []) {
  const parent = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-content-"),
  );
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const metadata = JSON.stringify({ name: "fixture", version: "1.0.0" });
  const source = "export const ready = true;";
  const tarball = gzipSync(
    Buffer.concat([
      member("package/package.json", "0", metadata),
      member("package/index.js", "0", source),
      ...extra,
      Buffer.alloc(1024),
    ]),
  );
  const hash = createHash("sha512").update(tarball).digest();
  const lock = structuredClone(lockIdentity);
  lock.packages["node_modules/fixture"].integrity =
    "sha512-" + hash.toString("base64");
  const { archive, manifest } = fixture([], revision, lock);
  const stages = path.join(parent, "stages");
  fs.mkdirSync(stages);
  const { stage } = materializeWindowsRuntimeArchive(archive, manifest, stages);
  const pkg = path.join(stage, "node_modules", "fixture");
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, "package.json"), metadata);
  const entry = path.join(pkg, "index.js");
  fs.writeFileSync(entry, source);
  const hex = hash.toString("hex");
  const cache = path.join(
    parent,
    "npm-cache",
    "_cacache",
    "content-v2",
    "sha512",
    hex.slice(0, 2),
    hex.slice(2, 4),
  );
  fs.mkdirSync(cache, { recursive: true });
  const cached = path.join(cache, hex.slice(4));
  fs.writeFileSync(cached, tarball);
  return {
    entry,
    pkg,
    cached,
    stage,
    verifyCombined: () =>
      verifyWindowsOfflineDependencyContentReadback(
        archive,
        manifest,
        parent,
        path.basename(stage),
      ),
    verify: () =>
      verifyWindowsInstalledDependencyContent(
        archive,
        manifest,
        parent,
        path.basename(stage),
      ),
  };
}

test("dependency content matches every byte of the locked cache archive", (t) => {
  const receipt = setup(t).verify();
  assert.equal(receipt.dependencyContentVerified, true);
  assert.equal(receipt.dependencyInventoryVerified, true);
  assert.equal(receipt.dependencyContentEntries, 2);
  assert.equal(receipt.runtimePreflightVerified, false);
  assert.equal(receipt.protectedStageVerified, false);
  assert.equal(receipt.activationAttempted, false);
});

test("dependency content rejects modified source and extra files", (t) => {
  const { entry, pkg, verify } = setup(t);
  fs.writeFileSync(entry, "export const ready = null;");
  assert.throws(verify, /WINDOWS_UPDATE_DEPENDENCY_CONTENT_UNVERIFIED/);
  fs.writeFileSync(entry, "export const ready = true;");
  fs.writeFileSync(path.join(pkg, "extra.js"), "extra");
  assert.throws(verify, /WINDOWS_UPDATE_DEPENDENCY_CONTENT_UNVERIFIED/);
});

test("dependency content rejects altered cache bytes", (t) => {
  const { cached, verify } = setup(t);
  const bytes = fs.readFileSync(cached);
  bytes[bytes.length - 1] ^= 1;
  fs.writeFileSync(cached, bytes);
  assert.throws(verify, /WINDOWS_UPDATE_DEPENDENCY_CONTENT_UNVERIFIED/);
});

test("dependency content rejects archive traversal and aliases", (t) => {
  for (const name of ["package/../outside", "package/INDEX.js"]) {
    const { verify } = setup(t, [member(name, "0", "unsafe")]);
    assert.throws(verify, /WINDOWS_UPDATE_DEPENDENCY_CONTENT_UNVERIFIED/);
  }
});

test("combined content readback requires both signed source and locked packages", (t) => {
  const { verifyCombined, stage, entry } = setup(t);
  const receipt = verifyCombined();
  assert.equal(receipt.postInstallSourceVerified, true);
  assert.equal(receipt.dependencyContentVerified, true);
  assert.equal(receipt.runtimePreflightVerified, false);
  assert.equal(receipt.protectedStageVerified, false);
  assert.equal(receipt.activationAttempted, false);
  fs.writeFileSync(entry, "changed");
  assert.throws(
    verifyCombined,
    /WINDOWS_UPDATE_DEPENDENCY_CONTENT_UNVERIFIED/,
  );
  fs.writeFileSync(entry, "export const ready = true;");
  fs.writeFileSync(path.join(stage, "src", "cli.js"), "changed");
  assert.throws(verifyCombined, /WINDOWS_UPDATE_STAGE_CONTENT_MISMATCH/);
});
