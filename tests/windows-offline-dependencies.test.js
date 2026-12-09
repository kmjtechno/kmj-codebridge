import test from "node:test";
import assert from "node:assert/strict";
import {
  assertWindowsOfflineNpmResult,
  installWindowsOfflineDependencies,
  WINDOWS_OFFLINE_NPM_TIMEOUT_MS,
  windowsOfflineNpmArguments,
} from "../src/windows-offline-dependencies.js";

test("offline npm invocation has fixed safety flags and no shell launcher", () => {
  const args = windowsOfflineNpmArguments(
    "npm-cli.js",
    "cache",
    "user.npmrc",
    "global.npmrc",
  );
  assert.deepEqual(args, [
    "npm-cli.js",
    "ci",
    "--offline",
    "--omit=dev",
    "--ignore-scripts",
    "--bin-links=false",
    "--no-audit",
    "--no-fund",
    "--registry=https://registry.npmjs.org/",
    "--cache=cache",
    "--userconfig=user.npmrc",
    "--globalconfig=global.npmrc",
  ]);
});

test("invalid candidate is rejected before filesystem or npm execution", () => {
  assert.throws(
    () => installWindowsOfflineDependencies(null, null, null, "../other"),
    /WINDOWS_UPDATE_DEPENDENCY_INSTALL_UNVERIFIED/,
  );
});

test("offline npm rejects an aliased user and global configuration path", () => {
  assert.throws(
    () =>
      windowsOfflineNpmArguments("npm-cli.js", "cache", "config", "./config"),
    /WINDOWS_UPDATE_DEPENDENCY_INSTALL_UNVERIFIED/,
  );
});

test("offline npm child failures are categorical and never authorize readback", () => {
  assert.equal(WINDOWS_OFFLINE_NPM_TIMEOUT_MS, 180000);
  assert.doesNotThrow(() =>
    assertWindowsOfflineNpmResult({ status: 0, signal: null }),
  );
  for (const [result, reason] of [
    [{ error: { code: "ETIMEDOUT" } }, "TIMEOUT"],
    [{ error: { code: "ENOBUFS" } }, "OUTPUT_LIMIT"],
    [{ error: { code: "ENOENT", message: "private path" } }, "SPAWN_FAILED"],
    [{ status: 0, signal: "SIGTERM" }, "TERMINATED"],
    [{ status: 1, stderr: "private output" }, "NONZERO_EXIT"],
    [null, "EXIT_UNVERIFIED"],
  ]) {
    assert.throws(() => assertWindowsOfflineNpmResult(result), {
      message: "WINDOWS_UPDATE_DEPENDENCY_INSTALL_UNVERIFIED:" + reason,
    });
  }
});
