import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { attestStageDiagnostic } from "../src/main-platform-stage-diagnostic-policy.js";
import { createSupervisorHandler } from "../src/supervisor.js";

test("fixed staging profile pins source bytes and refuses missing enrollment", () => {
  const pins = {
    "elite_stage_diagnostic_coordinator.py":
      "f33a3b65540e1a4f367243e5d229e2606e9ea25efd0965bfc6fef96735721a75",
    "elite_stage_diagnostic_isolated_runner.py":
      "ea6e772e9f50b49f56e805a878ac97774cb249ad3c98677b9480273f585197a7",
    "kmj-main-platform-stage-diagnostic.service":
      "d6dac8ddd2a4558c390a0e0a9d53350750b0d007d96db21be8f400888bfa0321",
  };
  for (const [name, digest] of Object.entries(pins))
    assert.equal(
      createHash("sha256")
        .update(fs.readFileSync("scripts/production/" + name))
        .digest("hex"),
      digest,
    );
  const result = attestStageDiagnostic({
    lstat() {
      throw new Error("absent");
    },
    run() {
      assert.fail("no command before enrollment");
    },
    readFile() {
      assert.fail("no file before enrollment");
    },
  });
  assert.equal(result.ready, false);
  assert.equal(result.all11MigrationsVerified, false);
  assert.equal(result.approvalMutation, false);
});

test("fixed staging start denies caller-selected arguments and non-Elite root", async () => {
  let starts = 0;
  const handler = createSupervisorHandler({
    checkV3RootHost: () => false,
    start: () => starts++,
  });
  await assert.rejects(
    handler({
      op: "main_platform_stage_diagnostic_start",
      confirmation: "RUN_FIXED_STAGE_DIAGNOSTIC",
      command: "id",
    }),
    /INVALID_SUPERVISOR_REQUEST/,
  );
  await assert.rejects(
    handler({
      op: "main_platform_stage_diagnostic_start",
      confirmation: "RUN_FIXED_STAGE_DIAGNOSTIC",
    }),
    /INVALID_SUPERVISOR_REQUEST/,
  );
  assert.equal(starts, 0);
});
