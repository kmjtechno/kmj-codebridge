import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import {
  STAGE_DIAGNOSTIC_UNIT,
  attestStageDiagnostic,
  evaluateStageDiagnosticState,
  exact11Evidence,
} from "../src/main-platform-stage-diagnostic-policy.js";
import { createSupervisorHandler } from "../src/supervisor.js";

test("fixed staging profile pins source bytes and refuses missing enrollment", () => {
  const pins = {
    "elite_stage_diagnostic_coordinator.py":
      "93e640d6c33291845e879b02bbfc35cbd7354473226ed57c9bf9db61fc595b4f",
    "elite_stage_diagnostic_isolated_runner.py":
      "ea6e772e9f50b49f56e805a878ac97774cb249ad3c98677b9480273f585197a7",
    "elite_stage_exact_11_rehearsal.py":
      "32e0b62071f56fe1e7bf93ec6d31b9bec59897f69a0ed1dcfdf586c6459bd7b8",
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
    "EXACT11_REAPPLY_SCHEMA_CLASS=IDENTICAL",
    "EXACT11_REAPPLY_LEDGER_AND_SCHEMA=PASS",
    "EXACT11_REAPPLY_COUNT=88",
    "EXACT11_DISPOSABLE_REHEARSAL=PASS",
  ];
  assert.equal(exact11Evidence(markers, true), true);
  assert.equal(exact11Evidence(markers, false), false);
  assert.equal(
    exact11Evidence(
      markers.map((line) =>
        line === "EXACT11_REAPPLY_SCHEMA_CLASS=IDENTICAL"
          ? "EXACT11_REAPPLY_SCHEMA_CLASS=PHYSICAL_SLOT_ADVANCE_ONLY"
          : line,
      ),
      true,
    ),
    true,
  );
  assert.equal(
    exact11Evidence(
      [...markers, "EXACT11_REAPPLY_SCHEMA_CLASS=PHYSICAL_SLOT_ADVANCE_ONLY"],
      true,
    ),
    false,
  );
  assert.equal(
    exact11Evidence(
      markers.filter(
        (line) => !line.startsWith("EXACT11_REAPPLY_SCHEMA_CLASS="),
      ),
      true,
    ),
    false,
  );
  assert.equal(exact11Evidence(markers.slice(1), true), false);
  assert.equal(
    exact11Evidence([...markers, "EXACT11_FORWARD_COUNT=83"], true),
    false,
  );
});

test("evaluateStageDiagnosticState recovers GC-cleared inactive oneshot invocation only with PID 1 completion proof", () => {
  const gcState = {
    ActiveState: "inactive",
    Result: "success",
    ExecMainStatus: "0",
    ExecMainStartTimestampMonotonic: "0",
    InvocationID: "",
  };
  const invId = "1234567890abcdef1234567890abcdef";
  const passMarkers = [
    "PREAPPROVAL_ISOLATED_DB_AND_CODE_ROLLBACK=PASS",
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
    "EXACT11_REAPPLY_SCHEMA_CLASS=PHYSICAL_SLOT_ADVANCE_ONLY",
    "EXACT11_REAPPLY_LEDGER_AND_SCHEMA=PASS",
    "EXACT11_REAPPLY_COUNT=88",
    "EXACT11_DISPOSABLE_REHEARSAL=PASS",
  ].join("\n");

  const serviceEntry = {
    _SYSTEMD_UNIT: STAGE_DIAGNOSTIC_UNIT,
    _SYSTEMD_INVOCATION_ID: invId,
  };
  const runWithManager =
    (managerJson, catOutput, latest = serviceEntry) =>
    (cmd, args) => {
      assert.equal(cmd, "/usr/bin/journalctl");
      if (args.includes("--reverse")) return JSON.stringify(latest);
      if (args.includes("_PID=1")) {
        assert.ok(args.includes("INVOCATION_ID=" + invId));
        return managerJson;
      }
      if (args.includes("--output=cat")) {
        assert.ok(args.includes("_SYSTEMD_INVOCATION_ID=" + invId));
        return catOutput;
      }
      assert.fail("unexpected command: " + cmd + " " + args.join(" "));
    };

  const passResult = evaluateStageDiagnosticState(
    gcState,
    runWithManager(
      JSON.stringify({
        UNIT: STAGE_DIAGNOSTIC_UNIT,
        INVOCATION_ID: invId,
        UNIT_RESULT: "done",
      }),
      passMarkers,
    ),
  );
  assert.equal(passResult.lastUnitSuccess, true);
  assert.equal(passResult.lastDiagnostic, "ISOLATED_DIAGNOSTIC_PASS");
  assert.equal(passResult.all11MigrationsVerified, true);
  assert.equal(passResult.exact11SchemaClass, "PHYSICAL_SLOT_ADVANCE_ONLY");
  assert.equal(passResult.exact11Failure, null);

  // Real Ubuntu/systemd completion/accounting entries belong to PID 1
  // and init.scope, not the completed oneshot unit's emitter cgroup.
  const latestManager = {
    _PID: "1",
    _SYSTEMD_UNIT: "init.scope",
    UNIT: STAGE_DIAGNOSTIC_UNIT,
    INVOCATION_ID: invId,
    MESSAGE_ID: "ae8f7b866b0347b9af31fe1c80b127c0",
    _SYSTEMD_INVOCATION_ID: "f".repeat(32),
  };
  const managerFinished = JSON.stringify({
    _PID: "1",
    _SYSTEMD_UNIT: "init.scope",
    UNIT: STAGE_DIAGNOSTIC_UNIT,
    INVOCATION_ID: invId,
    MESSAGE_ID: "39f53479d3a045ac8e11786248231fbf",
  });
  const managerLatest = evaluateStageDiagnosticState(
    gcState,
    runWithManager(managerFinished, passMarkers, latestManager),
  );
  assert.equal(managerLatest.lastUnitSuccess, true);
  assert.equal(managerLatest.all11MigrationsVerified, true);
  assert.equal(managerLatest.exact11SchemaClass, "PHYSICAL_SLOT_ADVANCE_ONLY");

  // An ordinary process cannot use untrusted UNIT and INVOCATION_ID fields
  // to identify another unit. Do not search backwards for an older success.
  const spoofedManager = evaluateStageDiagnosticState(
    gcState,
    runWithManager(managerFinished, passMarkers, {
      ...latestManager,
      _PID: "42",
    }),
  );
  assert.equal(spoofedManager.lastUnitSuccess, false);
  assert.equal(spoofedManager.all11MigrationsVerified, false);

  const failClosed = evaluateStageDiagnosticState(
    gcState,
    runWithManager(
      JSON.stringify({
        UNIT: STAGE_DIAGNOSTIC_UNIT,
        INVOCATION_ID: invId,
        MESSAGE_ID: "be02cf6855d2428ba40df7e9d022f03d",
        UNIT_RESULT: "exit-code",
      }),
      "EXACT11_DISPOSABLE_REHEARSAL=FAIL:REAPPLY_SCHEMA_MISMATCH\n",
    ),
  );
  assert.equal(failClosed.lastUnitSuccess, false);
  assert.equal(failClosed.all11MigrationsVerified, false);
  assert.equal(failClosed.exact11Failure, "FAIL:REAPPLY_SCHEMA_MISMATCH");

  const missingProof = evaluateStageDiagnosticState(
    gcState,
    runWithManager("", passMarkers),
  );
  assert.equal(missingProof.lastUnitSuccess, false);
  assert.equal(missingProof.all11MigrationsVerified, false);
});
