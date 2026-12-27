import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { materializeWindowsRuntimeArchive } from "../src/windows-runtime-materialize.js";
import { verifyWindowsInstalledDependencyContent } from "../src/windows-dependency-content.js";
import { verifyWindowsOfflineDependencyContentReadback } from "../src/windows-offline-dependencies.js";
import { verifyWindowsOfflineCache } from "../src/windows-offline-cache.js";

const revision = "a".repeat(40);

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

function fixture(
  extra = [],
  globalRevision = revision,
  lock = lockIdentity,
  identity = packageIdentity,
) {
  const version = identity.version;
  const fixtureRoot =
    "kmj-codebridge-" + version + "-" + revision.slice(0, 12);
  const tar = Buffer.concat([
    member("pax_global_header", "g", pax("comment", globalRevision)),
    member(fixtureRoot + "/", "5"),
    member(fixtureRoot + "/package.json", "0", JSON.stringify(identity)),
    member(fixtureRoot + "/package-lock.json", "0", JSON.stringify(lock)),
    member(fixtureRoot + "/src/", "5"),
    member(fixtureRoot + "/src/cli.js", "0", "console.log('fixture');"),
    ...extra,
    Buffer.alloc(1024),
  ]);
  const archive = gzipSync(tar);
  const manifest = {
    schema: 1,
    product: "KMJ CodeBridge",
    channel: "stable",
    sequence: 43,
    version,
    revision,
    archive:
      "https://kmjtechno.com/codebridge/releases/stable/" +
      revision +
      "/" +
      fixtureRoot +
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
    verifyCache: () => verifyWindowsOfflineCache(archive, manifest, parent),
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
  assert.throws(verifyCombined, /WINDOWS_UPDATE_DEPENDENCY_CONTENT_UNVERIFIED/);
  fs.writeFileSync(entry, "export const ready = true;");
  fs.writeFileSync(path.join(stage, "src", "cli.js"), "changed");
  assert.throws(verifyCombined, /WINDOWS_UPDATE_STAGE_CONTENT_MISMATCH/);
});

test(
  "CI production dependency cache verifies actual locked packages offline",
  { skip: process.env.GITHUB_ACTIONS !== "true", timeout: 240000 },
  (t) => {
    const identity = JSON.parse(
      fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    );
    const lock = JSON.parse(
      fs.readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"),
    );
    const parent = fs.mkdtempSync(
      path.join(fs.realpathSync.native(os.tmpdir()), "kmj-real-cache-"),
    );
    t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
    // GitHub Actions invokes node --test directly, not through npm, so
    // npm_execpath is often unset. Locate the already-installed npm CLI
    // next to the pinned Node runtime without a shell or any download.
    const nodeDirectory = path.dirname(process.execPath);
    const candidates = [
      process.env.npm_execpath,
      path.resolve(nodeDirectory, "node_modules/npm/bin/npm-cli.js"),
      path.resolve(nodeDirectory, "../lib/node_modules/npm/bin/npm-cli.js"),
    ];
    const npm = candidates.find((candidate) => {
      if (!candidate || !path.isAbsolute(candidate)) return false;
      try {
        const info = fs.lstatSync(candidate);
        return info.isFile() && !info.isSymbolicLink();
      } catch {
        return false;
      }
    });
    assert.ok(npm, "CI npm executable is required");
    const locate = spawnSync(
      process.execPath,
      [npm, "config", "get", "cache"],
      {
        encoding: "utf8",
        timeout: 10000,
        windowsHide: true,
        shell: false,
      },
    );
    assert.equal(locate.status, 0, "CI npm cache location unavailable");
    const existingCache = path.resolve(locate.stdout.trim());
    const stages = path.join(parent, "stages");
    const privateCache = path.join(parent, "npm-cache");
    fs.mkdirSync(stages);
    fs.mkdirSync(privateCache);
    const { archive, manifest } = fixture([], revision, lock, identity);
    const { stage } = materializeWindowsRuntimeArchive(
      archive,
      manifest,
      stages,
    );
    const config = path.join(parent, "user.npmrc");
    const globalConfig = path.join(parent, "global.npmrc");
    fs.writeFileSync(config, "", { flag: "wx" });
    fs.writeFileSync(globalConfig, "", { flag: "wx" });
    const result = spawnSync(
      process.execPath,
      [
        npm,
        "ci",
        "--offline",
        "--omit=dev",
        "--ignore-scripts",
        "--bin-links=false",
        "--no-audit",
        "--no-fund",
        "--cache=" + existingCache,
        "--userconfig=" + config,
        "--globalconfig=" + globalConfig,
      ],
      {
        cwd: stage,
        encoding: "utf8",
        // Actual locked offline installation can exceed two minutes under
        // concurrent hosted Windows CI load. Still fail if the fixed bounded
        // operation cannot complete; never skip cache/integrity readback.
        timeout: 180000,
        windowsHide: true,
        shell: false,
      },
    );
    assert.equal(result.status, 0, "actual production offline install failed");
    const production = Object.entries(lock.packages).filter(
      ([key, spec]) => key && !spec.dev,
    );
    for (const [, spec] of production) {
      const digest = Buffer.from(spec.integrity.slice(7), "base64").toString(
        "hex",
      );
      const relative = path.join(
        "_cacache",
        "content-v2",
        "sha512",
        digest.slice(0, 2),
        digest.slice(2, 4),
        digest.slice(4),
      );
      const target = path.join(privateCache, relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (!fs.existsSync(target)) {
        fs.copyFileSync(
          path.join(existingCache, relative),
          target,
          fs.constants.COPYFILE_EXCL,
        );
      }
    }
    const receipt = verifyWindowsOfflineDependencyContentReadback(
      archive,
      manifest,
      parent,
      path.basename(stage),
    );
    assert.equal(receipt.dependencies, production.length);
    assert.equal(receipt.dependencyContentVerified, true);
    assert.equal(receipt.postInstallSourceVerified, true);
    assert.equal(receipt.runtimePreflightVerified, false);
    assert.equal(receipt.activationAttempted, false);
  },
);

test("offline cache admission verifies locked tarballs independently of installation", (t) => {
  const { verifyCache, cached, entry } = setup(t);
  const receipt = verifyCache();
  assert.equal(receipt.cacheTarballsVerified, true);
  assert.equal(receipt.cacheTarballs, 1);
  assert.equal(receipt.productionDependencies, 1);
  assert.equal(receipt.protectedCacheVerified, false);
  assert.equal(receipt.dependencyContentVerified, false);
  assert.equal(receipt.activationAttempted, false);
  fs.writeFileSync(entry, "changed");
  assert.equal(verifyCache().cacheTarballsVerified, true);
  const bytes = fs.readFileSync(cached);
  bytes[bytes.length - 1] ^= 1;
  fs.writeFileSync(cached, bytes);
  assert.throws(verifyCache, /WINDOWS_UPDATE_CACHE_UNVERIFIED/);
});

test("offline cache admission rejects missing and linked tarballs", (t) => {
  const { verifyCache, cached } = setup(t);
  fs.linkSync(cached, cached + ".alias");
  assert.throws(verifyCache, /WINDOWS_UPDATE_CACHE_UNVERIFIED/);
  fs.unlinkSync(cached + ".alias");
  fs.unlinkSync(cached);
  assert.throws(verifyCache);
});
