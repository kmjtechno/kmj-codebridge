import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  materializeWindowsRuntimeArchive,
  verifyWindowsPostInstallSource,
  verifyWindowsFinalizedSource,
  verifyWindowsStagedSource,
} from "../src/windows-runtime-materialize.js";
import { inspectWindowsRuntimeArchive } from "../src/windows-runtime-archive.js";
import { checkWindowsSignedSourceSyntax } from "../src/windows-source-syntax.js";
import { windowsReleaseMarkerBytes } from "../src/windows-reserved-release-marker.js";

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

test("verified regular files and directories are admitted without extraction", () => {
  const { archive, manifest } = fixture();
  const result = inspectWindowsRuntimeArchive(archive, manifest);
  assert.equal(result.archiveVerified, true);
  assert.equal(result.activationAttempted, false);
  assert.equal(result.entries.length, 5);
  assert.equal(result.sourceDependencyContractVerified, true);
  assert.equal(result.revision, revision);
});

test("reject archive digest mismatch and wrong Git archive provenance", () => {
  const { archive, manifest } = fixture();
  assert.throws(() =>
    inspectWindowsRuntimeArchive(archive, {
      ...manifest,
      sha256: "b".repeat(64),
    }),
  );
  const wrong = fixture([], "b".repeat(40));
  assert.throws(
    () => inspectWindowsRuntimeArchive(wrong.archive, wrong.manifest),
    /WINDOWS_UPDATE_ARCHIVE_REJECTED/,
  );
});

test("reject links, traversal, aliases and case-insensitive collisions", () => {
  for (const entry of [
    member(root + "/link", "2"),
    member(root + "/../escape.js", "0", "x"),
    member(root + "/CON.txt", "0", "x"),
    member(root + "/src/CLI.js", "0", "x"),
    member(root + "/file.js:stream", "0", "x"),
  ]) {
    const { archive, manifest } = fixture([entry]);
    assert.throws(() => inspectWindowsRuntimeArchive(archive, manifest));
  }
});

test("only local PAX path overrides are accepted; size override is refused", () => {
  const longName = root + "/src/" + "b".repeat(120) + ".js";
  const valid = fixture([
    member("pax", "x", pax("path", longName)),
    member("placeholder", "0", "x"),
  ]);
  assert.equal(
    inspectWindowsRuntimeArchive(valid.archive, valid.manifest).entries.at(-1)
      .name,
    longName,
  );
  const bad = fixture([
    member("pax", "x", pax("size", "1000")),
    member("placeholder", "0", "x"),
  ]);
  assert.throws(() => inspectWindowsRuntimeArchive(bad.archive, bad.manifest));
});

test("materialization uses a fresh stage without creating a release marker", (t) => {
  const parent = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-stage-test-"),
  );
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const { archive, manifest } = fixture();
  const first = materializeWindowsRuntimeArchive(archive, manifest, parent);
  const second = materializeWindowsRuntimeArchive(archive, manifest, parent);
  assert.notEqual(first.stage, second.stage);
  assert.equal(first.files, 3);
  assert.equal(first.materializationVerified, true);
  assert.equal(first.sourceTreeVerified, true);
  assert.equal(first.objects, 4);
  assert.equal(first.protectedStageVerified, false);
  assert.equal(first.activationAttempted, false);
  assert.equal(
    fs.readFileSync(path.join(first.stage, "src", "cli.js"), "utf8"),
    "console.log('fixture');",
  );
  assert.equal(
    fs.existsSync(path.join(first.stage, ".codebridge-release.json")),
    false,
  );
});

test("reject an invalid archive or reserved marker before writing a stage", (t) => {
  const parent = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-stage-test-"),
  );
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const { archive, manifest } = fixture();
  assert.throws(() =>
    materializeWindowsRuntimeArchive(
      archive,
      { ...manifest, sha256: "b".repeat(64) },
      parent,
    ),
  );
  const reserved = fixture([
    member(root + "/.CODEBRIDGE-RELEASE.JSON", "0", "{}"),
  ]);
  assert.throws(
    () =>
      materializeWindowsRuntimeArchive(
        reserved.archive,
        reserved.manifest,
        parent,
      ),
    /WINDOWS_UPDATE_RESERVED_MARKER/,
  );
  assert.deepEqual(fs.readdirSync(parent), []);
});

test("reject a missing or linked staging root", (t) => {
  const parent = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-stage-test-"),
  );
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const { archive, manifest } = fixture();
  assert.throws(() =>
    materializeWindowsRuntimeArchive(
      archive,
      manifest,
      path.join(parent, "missing"),
    ),
  );
  const target = path.join(parent, "target");
  const alias = path.join(parent, "alias");
  fs.mkdirSync(target);
  fs.symlinkSync(
    target,
    alias,
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.throws(
    () => materializeWindowsRuntimeArchive(archive, manifest, alias),
    /WINDOWS_UPDATE_STAGE_ROOT_UNTRUSTED/,
  );
  assert.deepEqual(fs.readdirSync(target), []);
});

test("reject inconsistent or unpinned runtime dependencies", () => {
  for (const patch of [
    { lockfileVersion: 2 },
    { packages: { "": lockIdentity.packages[""] } },
    {
      packages: {
        ...lockIdentity.packages,
        "node_modules/fixture": {
          ...lockIdentity.packages["node_modules/fixture"],
          resolved: "https://example.com/fixture.tgz",
        },
      },
    },
    {
      packages: {
        ...lockIdentity.packages,
        "node_modules/fixture": {
          ...lockIdentity.packages["node_modules/fixture"],
          integrity: "sha1-invalid",
        },
      },
    },
  ]) {
    const { archive, manifest } = fixture([], revision, {
      ...lockIdentity,
      ...patch,
    });
    assert.throws(
      () => inspectWindowsRuntimeArchive(archive, manifest),
      /WINDOWS_UPDATE_ARCHIVE_REJECTED/,
    );
  }
});

test("stage readback rejects changed, missing and extra source files", (t) => {
  const parent = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-stage-test-"),
  );
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const { archive, manifest } = fixture();
  const fresh = () =>
    materializeWindowsRuntimeArchive(archive, manifest, parent).stage;
  const clean = fresh();
  const receipt = verifyWindowsStagedSource(archive, manifest, clean);
  assert.equal(receipt.sourceTreeVerified, true);
  assert.equal(receipt.protectedStageVerified, false);
  assert.equal(receipt.runtimePreflightVerified, false);
  const changed = fresh();
  fs.writeFileSync(path.join(changed, "src", "cli.js"), "changed");
  const missing = fresh();
  fs.unlinkSync(path.join(missing, "src", "cli.js"));
  const extra = fresh();
  fs.writeFileSync(path.join(extra, "unexpected.js"), "extra");
  for (const stage of [changed, missing, extra]) {
    assert.throws(
      () => verifyWindowsStagedSource(archive, manifest, stage),
      /WINDOWS_UPDATE_STAGE_CONTENT_MISMATCH/,
    );
  }
});

test("stage readback rejects linked source even with identical bytes", (t) => {
  const parent = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-stage-test-"),
  );
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const { archive, manifest } = fixture();
  const { stage } = materializeWindowsRuntimeArchive(archive, manifest, parent);
  const original = path.join(stage, "src", "cli.js");
  const link = path.join(parent, "linked.js");
  fs.linkSync(original, link);
  assert.throws(
    () => verifyWindowsStagedSource(archive, manifest, stage),
    /WINDOWS_UPDATE_STAGE_CONTENT_MISMATCH/,
  );
});

test("signed entrypoint syntax is parsed without executing source", () => {
  const extra = [
    "agent.js",
    "windows-supervisor.js",
    "supervisor-client.js",
    "runtime-revision.js",
  ].map((name) =>
    member(root + "/src/" + name, "0", "throw new Error('never executed');"),
  );
  const valid = fixture(extra);
  const receipt = checkWindowsSignedSourceSyntax(valid.archive, valid.manifest);
  assert.equal(receipt.sourceSyntaxVerified, true);
  assert.equal(receipt.checkedEntrypoints, 5);
  assert.equal(receipt.runtimePreflightVerified, false);
  const missing = fixture();
  assert.throws(
    () => checkWindowsSignedSourceSyntax(missing.archive, missing.manifest),
    /WINDOWS_UPDATE_REQUIRED_SOURCE_MISSING/,
  );
  const malformed = fixture([
    ...extra.slice(0, -1),
    member(root + "/src/runtime-revision.js", "0", "export const broken = ;"),
  ]);
  assert.throws(
    () => checkWindowsSignedSourceSyntax(malformed.archive, malformed.manifest),
    /WINDOWS_UPDATE_SOURCE_SYNTAX_REJECTED/,
  );
});

test("post-install source readback excludes only the exact derived dependency root", (t) => {
  const parent = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-stage-test-"),
  );
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const { archive, manifest } = fixture();
  const { stage } = materializeWindowsRuntimeArchive(archive, manifest, parent);
  const verify = () => verifyWindowsPostInstallSource(archive, manifest, stage);
  assert.throws(verify, /WINDOWS_UPDATE_STAGE_CONTENT_MISMATCH/);
  fs.mkdirSync(path.join(stage, "node_modules"));
  const receipt = verify();
  assert.equal(receipt.postInstallSourceVerified, true);
  assert.equal(receipt.dependencyContentVerified, false);
  assert.equal(receipt.dependencyInventoryVerified, false);
  assert.equal(receipt.runtimePreflightVerified, false);
  assert.throws(
    () => verifyWindowsStagedSource(archive, manifest, stage),
    /WINDOWS_UPDATE_STAGE_CONTENT_MISMATCH/,
  );
  fs.writeFileSync(path.join(stage, "package-lock.json"), "{}");
  assert.throws(verify, /WINDOWS_UPDATE_STAGE_CONTENT_MISMATCH/);
});

test("post-install source readback refuses linked dependency root and extra source", (t) => {
  const parent = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-stage-test-"),
  );
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const { archive, manifest } = fixture();
  const { stage } = materializeWindowsRuntimeArchive(archive, manifest, parent);
  const target = path.join(parent, "external");
  fs.mkdirSync(target);
  const modules = path.join(stage, "node_modules");
  fs.symlinkSync(
    target,
    modules,
    process.platform === "win32" ? "junction" : "dir",
  );
  const verify = () => verifyWindowsPostInstallSource(archive, manifest, stage);
  assert.throws(verify, /WINDOWS_UPDATE_STAGE_CONTENT_MISMATCH/);
  const clean = materializeWindowsRuntimeArchive(archive, manifest, parent);
  fs.mkdirSync(path.join(clean.stage, "node_modules"));
  fs.mkdirSync(path.join(clean.stage, "src", "node_modules"));
  assert.throws(
    () => verifyWindowsPostInstallSource(archive, manifest, clean.stage),
    /WINDOWS_UPDATE_STAGE_CONTENT_MISMATCH/,
  );
});

test("finalized native runtime requires its exact marker and signed source", (t) => {
  const parent = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-stage-test-"),
  );
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const { archive, manifest } = fixture();
  const { stage } = materializeWindowsRuntimeArchive(archive, manifest, parent);
  fs.mkdirSync(path.join(stage, "node_modules"));
  const identity = {
    sequence: manifest.sequence,
    revision: manifest.revision,
    archiveSha256: manifest.sha256,
    archiveBytes: manifest.bytes,
    manifestSha256: "c".repeat(64),
    nativePairManifestSha256: "d".repeat(64),
    nativePairCandidateName: "candidate-" + manifest.revision + "-A1b2C3",
    nativeRuntimeCandidateName: path.basename(stage),
  };
  const verify = () =>
    verifyWindowsFinalizedSource(archive, manifest, stage, identity);
  assert.throws(verify);
  const marker = path.join(stage, ".codebridge-release.json");
  const bytes = windowsReleaseMarkerBytes(identity);
  fs.writeFileSync(marker, bytes);
  assert.equal(verify().finalizedMarkerVerified, true);
  assert.equal(verify().runtimePreflightVerified, false);
  assert.throws(() => verifyWindowsPostInstallSource(archive, manifest, stage));
  fs.writeFileSync(
    marker,
    windowsReleaseMarkerBytes({
      ...identity,
      nativePairManifestSha256: "e".repeat(64),
    }),
  );
  assert.throws(verify);
  fs.writeFileSync(marker, bytes);
  fs.writeFileSync(path.join(stage, "src", "cli.js"), "changed");
  assert.throws(verify);
});
