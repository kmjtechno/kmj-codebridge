import test from "node:test";
import assert from "node:assert/strict";
import {
  installWindowsOfflineDependencies,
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
