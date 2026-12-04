import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { requireLegacyReleaseChannel as legacy } from "../scripts/production/owner-auto-sign-stable.mjs";
import { requireLegacyReleaseChannel as v2 } from "../scripts/production/owner-auto-sign-stable-v2.mjs";

for (const [name, guard] of [
  ["V1", legacy],
  ["V2", v2],
]) {
  test(`${name} refuses V3 enrollment, durable sequence ownership and ambiguous filesystem state`, (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-legacy-v3-fence-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const policy = path.join(root, "policy.json");
    const ledger = path.join(root, "release-sequence-ledger-v3.json");
    const invoke = () =>
      guard({ stateDirectory: root, enrollmentPolicy: policy });
    assert.doesNotThrow(invoke);
    fs.writeFileSync(policy, "malformed\n");
    assert.throws(invoke, /V3_ARTIFACT_CHANNEL_ENROLLED_OR_UNCERTAIN/);
    fs.unlinkSync(policy);
    fs.symlinkSync(path.join(root, "missing"), policy);
    assert.throws(invoke, /V3_ARTIFACT_CHANNEL_ENROLLED_OR_UNCERTAIN/);
    fs.unlinkSync(policy);
    fs.writeFileSync(ledger, "{}\n");
    assert.throws(invoke, /V3_ARTIFACT_CHANNEL_ENROLLED_OR_UNCERTAIN/);
    fs.unlinkSync(ledger);
    assert.throws(
      () =>
        guard({
          filesystem: {
            lstatSync() {
              const error = Error("permission");
              error.code = "EACCES";
              throw error;
            },
          },
          stateDirectory: root,
          enrollmentPolicy: policy,
        }),
      /V3_ARTIFACT_CHANNEL_ENROLLED_OR_UNCERTAIN/,
    );
  });
}
