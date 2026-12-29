import test from "node:test";
import assert from "node:assert/strict";
import { isolatedBuildCacheKey } from "../src/isolated-build-cache-key.js";

test("cache keys are partitioned by identity and exact lock/toolchain", () => {
  const fixture = {
    principal: "agent1",
    project: "repo1",
    lockDigest: "a".repeat(64),
    toolchainVersion: "24.21.0",
    platform: "linux",
    arch: "x64",
  };
  const key = isolatedBuildCacheKey(fixture);
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.equal(isolatedBuildCacheKey(fixture), key);
  for (const changed of [
    { principal: "agent2" },
    { project: "repo2" },
    { lockDigest: "b".repeat(64) },
    { toolchainVersion: "24.22.0" },
    { platform: "win32" },
    { arch: "arm64" },
  ]) {
    assert.notEqual(isolatedBuildCacheKey({ ...fixture, ...changed }), key);
  }
  assert.throws(() =>
    isolatedBuildCacheKey({ ...fixture, project: "../repo2" }),
  );
});
