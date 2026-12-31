import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import {
  attestStageDiagnostic,
  exact11Evidence,
} from "../src/main-platform-stage-diagnostic-policy.js";
import { createSupervisorHandler } from "../src/supervisor.js";

test("fixed staging profile pins source bytes and refuses missing enrollment", () => {
  const pins = {
    "elite_stage_diagnostic_coordinator.py":
      "04479e10f9d4aab54badb06ab27b42f77e7dcf5b919e7f9957367935a2c6aca5",
    "elite_stage_diagnostic_isolated_runner.py":
      "ea6e772e9f50b49f56e805a878ac97774cb249ad3c98677b9480273f585197a7",
    "elite_stage_exact_11_rehearsal.py":
      "08ca13365d6f95db80b2b148bb9f079f1b2c6f3742048992bfe3f1da47f012cc",
    "kmj-main-platform-stage-diagnostic.service":
      "b6987300ca96dcbd68ef34663cd86af2cdb16d62605a743e019038eec18ba9ff",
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

test("all eleven evidence requires exact same-invocation counts and success", () => {
  const markers = [
    "KMJ_FIXED_STAGE_DIAGNOSTIC=PASS",
    "KMJ_FIXED_STAGE_EXACT11=PASS",
    "ALL_11_MIGRATIONS_REHEARSED=VERIFIED",
    "EXACT11_DB=DISPOSABLE_PG18_ATTESTED",
    "EXACT11_BASELINE_COUNT=77",
    "EXACT11_CANDIDATE_REGISTRY_COUNT=88",
    "EXACT11_PENDING_COUNT=11",
    "EXACT11_DIRECT_MIGRATE=PASS",
    "EXACT11_FORWARD_COUNT=88",
    "EXACT11_ADDITIVE_SCHEMA=PASS",
    "EXACT11_ROLLBACK_LEDGER_AND_SCHEMA=PASS",
    "EXACT11_ROLLBACK_COUNT=77",
    "EXACT11_REAPPLY_LEDGER_AND_SCHEMA=PASS",
    "EXACT11_REAPPLY_COUNT=88",
    "EXACT11_DISPOSABLE_REHEARSAL=PASS",
  ];
  assert.equal(exact11Evidence(markers, true), true);
  assert.equal(exact11Evidence(markers, false), false);
  assert.equal(exact11Evidence(markers.slice(1), true), false);
  assert.equal(
    exact11Evidence([...markers, "EXACT11_FORWARD_COUNT=83"], true),
    false,
  );
});
