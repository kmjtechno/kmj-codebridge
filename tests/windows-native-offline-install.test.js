import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { packageRuntime } from "../scripts/package-runtime.js";
import { materializeWindowsRuntimeArchive } from "../src/windows-runtime-materialize.js";
import { installWindowsOfflineDependencies } from "../src/windows-offline-dependencies.js";
import { verifyWindowsInstalledRuntimeImports } from "../src/windows-runtime-import-preflight.js";

const windowsCI = {
  skip: process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true",
  timeout: 300000,
};

// Use the actual CI checkout and its already-populated locked npm cache.
// This is an isolated runner fixture, not a native ACL or activation receipt.
test(
  "Windows native offline installer accepts the exact runtime and lock",
  windowsCI,
  (t) => {
    const parent = fs.mkdtempSync(
      path.join(fs.realpathSync.native(os.tmpdir()), "kmj-native-cache-"),
    );
    t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
    const root = fileURLToPath(new URL("../", import.meta.url));
    const lock = JSON.parse(
      fs.readFileSync(path.join(root, "package-lock.json"), "utf8"),
    );
    const built = packageRuntime(root, path.join(parent, "archive"));
    const metadata = JSON.parse(fs.readFileSync(built.manifest, "utf8"));
    const archive = fs.readFileSync(built.archive);
    const manifest = {
      schema: 1,
      product: "KMJ CodeBridge",
      channel: "stable",
      sequence: 48,
      version: metadata.version,
      revision: metadata.revision,
      archive:
        "https://kmjtechno.com/codebridge/releases/stable/" +
        metadata.revision +
        "/" +
        metadata.archive,
      sha256: metadata.sha256,
      bytes: metadata.bytes,
      nodeMajor: 24,
      publishedAt: "2026-11-29T00:00:00.000Z",
      keyId: "kmj-release-2026",
    };
    // This test is run by both npm test and the direct node --test CI
    // annotations pass. Direct Node intentionally has no npm_execpath.
    // Resolve only existing local npm CLI files next to the pinned runtime;
    // never invoke cmd.exe, PATH search, a remote source, or a package install.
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
    const located = spawnSync(
      process.execPath,
      [npm, "config", "get", "cache"],
      {
        encoding: "utf8",
        timeout: 10000,
        shell: false,
        windowsHide: true,
      },
    );
    assert.equal(located.status, 0, "CI npm cache location unavailable");
    const existingCache = path.resolve(located.stdout.trim());
    const stages = path.join(parent, "stages");
    const cache = path.join(parent, "npm-cache");
    fs.mkdirSync(stages);
    fs.mkdirSync(cache);
    fs.mkdirSync(path.join(parent, "downloads"));
    const production = Object.entries(lock.packages).filter(
      ([key, spec]) => key && !spec.dev,
    );
    for (const [, spec] of production) {
      assert.match(spec.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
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
      const bytes = fs.readFileSync(path.join(existingCache, relative));
      assert.equal(createHash("sha512").update(bytes).digest("hex"), digest);
      const target = path.join(cache, relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (!fs.existsSync(target))
        fs.writeFileSync(target, bytes, { flag: "wx" });
    }
    const { stage } = materializeWindowsRuntimeArchive(
      archive,
      manifest,
      stages,
    );
    const receipt = installWindowsOfflineDependencies(
      archive,
      manifest,
      parent,
      path.basename(stage),
    );
    assert.equal(receipt.offlineNpmExitVerified, true);
    assert.equal(receipt.postInstallSourceVerified, true);
    assert.equal(receipt.dependencyInventoryVerified, true);
    assert.equal(receipt.dependencyContentVerified, true);
    assert.equal(receipt.dependencies, production.length);
    assert.equal(receipt.runtimePreflightVerified, false);
    assert.equal(receipt.protectedStageVerified, false);
    assert.equal(receipt.activationAttempted, false);
    const imports = verifyWindowsInstalledRuntimeImports(
      archive,
      manifest,
      parent,
      path.basename(stage),
    );
    assert.equal(imports.runtimeImportsVerified, true);
    assert.equal(imports.runtimePreflightVerified, false);
    assert.equal(imports.protectedStageVerified, false);
    assert.equal(imports.activationAttempted, false);
    fs.appendFileSync(path.join(stage, "src", "agent.js"), "\n// tampered\n");
    assert.throws(() =>
      verifyWindowsInstalledRuntimeImports(
        archive,
        manifest,
        parent,
        path.basename(stage),
      ),
    );
  },
);
