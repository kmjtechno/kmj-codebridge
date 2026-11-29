import assert from "node:assert/strict";
import test from "node:test";
import { assertProtectedGatewayWritePath } from "../src/protected-gateway-write-path.js";

const target = "/etc/kmj-codebridge/gateway.json";
const directories = ["/", "/etc", "/etc/kmj-codebridge"];

function mockPolicy(overrides = {}) {
  const files = new Map([
    [target, { type: "file", uid: 0, nlink: 1, mode: 0o100600 }],
    ...directories.map((entry) => [
      entry,
      { type: "directory", uid: 0, mode: 0o40755 },
    ]),
  ]);
  for (const [name, patch] of Object.entries(overrides))
    files.set(name, { ...files.get(name), ...patch });
  return {
    lstat: (name) => {
      const value = files.get(name);
      if (!value) throw new Error("Unexpected path");
      return {
        ...value,
        isFile: () => value.type === "file",
        isDirectory: () => value.type === "directory",
        isSymbolicLink: () => value.type === "symlink",
      };
    },
    realpath: (name) => name,
  };
}

test("guard accepts only canonical root-owned protected hierarchy", () => {
  assert.equal(assertProtectedGatewayWritePath(target, mockPolicy()), true);
  assert.throws(
    () =>
      assertProtectedGatewayWritePath(
        "/etc/kmj-codebridge/../gateway.json",
        mockPolicy(),
      ),
    /REPO_REPAIR_CONFIG_PATH_UNSAFE/,
  );
});

test("guard rejects unsafe config owner, mode, hardlinks and aliases", () => {
  const modifications = [
    { uid: 1000 },
    { nlink: 2 },
    { mode: 0o100640 },
    { type: "symlink" },
  ];
  for (const change of modifications) {
    assert.throws(
      () =>
        assertProtectedGatewayWritePath(
          target,
          mockPolicy({ [target]: change }),
        ),
      /REPO_REPAIR_CONFIG_OWNER_UNTRUSTED/,
    );
  }
  const policy = mockPolicy();
  policy.realpath = (name) =>
    name === target ? "/tmp/untrusted-gateway.json" : name;
  assert.throws(
    () => assertProtectedGatewayWritePath(target, policy),
    /REPO_REPAIR_CONFIG_OWNER_UNTRUSTED/,
  );
});

test("guard rejects untrusted parents at every depth", () => {
  for (const parent of directories) {
    for (const change of [
      { uid: 1000 },
      { mode: 0o40777 },
      { type: "symlink" },
      { type: "file" },
    ]) {
      assert.throws(
        () =>
          assertProtectedGatewayWritePath(
            target,
            mockPolicy({ [parent]: change }),
          ),
        /REPO_REPAIR_PARENT_UNTRUSTED/,
      );
    }
  }
  const policy = mockPolicy();
  policy.realpath = (name) => (name === "/etc" ? "/tmp/redirect" : name);
  assert.throws(
    () => assertProtectedGatewayWritePath(target, policy),
    /REPO_REPAIR_PARENT_UNTRUSTED/,
  );
});

test("stage gateway admits only the existing protected group-read layout", () => {
  const stage = "/etc/kmj-codebridge-stage/gateway.json";
  const parent = "/etc/kmj-codebridge-stage";
  const config = { type: "file", uid: 0, gid: 42, nlink: 1, mode: 0o100640 };
  const directory = { type: "directory", uid: 0, gid: 42, mode: 0o40750 };
  const policy = (file = {}, dir = {}) =>
    mockPolicy({
      [stage]: { ...config, ...file },
      [parent]: { ...directory, ...dir },
    });
  assert.equal(assertProtectedGatewayWritePath(stage, policy()), true);
  for (const change of [
    { mode: 0o100644 },
    { mode: 0o100660 },
    { mode: 0o100740 },
    { mode: 0o104640 },
    { uid: 1000 },
    { nlink: 2 },
  ]) {
    assert.throws(
      () => assertProtectedGatewayWritePath(stage, policy(change)),
      /REPO_REPAIR_CONFIG_OWNER_UNTRUSTED/,
    );
  }
  assert.throws(
    () => assertProtectedGatewayWritePath(stage, policy({ gid: 43 })),
    /REPO_REPAIR_STAGE_GROUP_UNTRUSTED/,
  );
  assert.throws(
    () => assertProtectedGatewayWritePath(stage, policy({}, { mode: 0o40755 })),
    /REPO_REPAIR_STAGE_GROUP_UNTRUSTED/,
  );
  assert.throws(
    () => assertProtectedGatewayWritePath(stage, policy({}, { mode: 0o40770 })),
    /REPO_REPAIR_PARENT_UNTRUSTED/,
  );
});
