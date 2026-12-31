import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import {
  STAGE_DIAGNOSTIC_UNIT,
  attestStageDiagnostic,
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

test("attestStageDiagnostic recovers GC-cleared inactive oneshot invocation only with PID 1 completion proof", () => {
  const root = "/opt/kmj-main-platform-stage-diagnostic";
  const unitPath = "/etc/systemd/system/" + STAGE_DIAGNOSTIC_UNIT;
  const files = {
    [root + "/elite_stage_diagnostic_coordinator.py"]: fs.readFileSync(
      "scripts/production/elite_stage_diagnostic_coordinator.py",
    ),
    [root + "/elite_stage_diagnostic_isolated_runner.py"]: fs.readFileSync(
      "scripts/production/elite_stage_diagnostic_isolated_runner.py",
    ),
    [root + "/elite_stage_exact_11_rehearsal.py"]: fs.readFileSync(
      "scripts/production/elite_stage_exact_11_rehearsal.py",
    ),
    [root + "/elite-preapproval-disposable-rehearsal.py"]: fs.readFileSync(
      "scripts/production/elite-preapproval-disposable-rehearsal.py",
    ),
    [root + "/rehearse-app-http-db-rollback-20261029.py"]: fs.readFileSync(
      "scripts/production/rehearse-app-http-db-rollback-20261029.py",
    ),
    [unitPath]: fs.readFileSync(
      "scripts/production/kmj-main-platform-stage-diagnostic.service",
    ),
    [root + "/identity.json"]: Buffer.from(
      JSON.stringify({
        schema: "kmj.elite.stage-diagnostic-binding.v1",
        stageSeal: "a".repeat(64),
        candidateSeal: "b".repeat(64),
      }),
    ),
  };
  const dirs = new Set([
    "/",
    "/opt",
    root,
    "/etc",
    "/etc/systemd",
    "/etc/systemd/system",
  ]);
  const lstat = (p) => {
    if (dirs.has(p)) {
      return {
        isDirectory: () => true,
        isFile: () => false,
        isSymbolicLink: () => false,
        uid: 0,
        gid: 0,
        mode: p === root ? 0o40700 : 0o40755,
      };
    }
    const buf = files[p];
    assert.ok(buf, "unexpected path " + p);
    return {
      isDirectory: () => false,
      isFile: () => true,
      isSymbolicLink: () => false,
      uid: 0,
      gid: 0,
      nlink: 1,
      mode: p === unitPath ? 0o100644 : 0o100600,
      size: buf.length,
    };
  };
  const readFile = (p) => files[p];
  const gcShow = [
    "LoadState=loaded",
    "FragmentPath=" + unitPath,
    "DropInPaths=",
    "NeedDaemonReload=no",
    "User=root",
    "Group=root",
    "Type=oneshot",
    "NoNewPrivileges=yes",
    "ProtectSystem=strict",
    "ProtectHome=read-only",
    "PrivateTmp=yes",
    "PrivateDevices=yes",
    "ProtectKernelTunables=yes",
    "ProtectKernelModules=yes",
    "ProtectControlGroups=yes",
    "RestrictSUIDSGID=yes",
    "RestrictAddressFamilies=AF_UNIX",
    "AmbientCapabilities=",
    "ReadWritePaths=/var/lib /run/lock",
    "ActiveState=inactive",
    "Result=success",
    "ExecMainStatus=0",
    "ExecMainStartTimestampMonotonic=0",
    "InvocationID=",
  ].join("\n");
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

  const runWithManager = (managerJson, catOutput) => (cmd, args) => {
    if (cmd === "/usr/bin/systemctl") return gcShow;
    if (args.includes("--reverse")) {
      return JSON.stringify({
        _SYSTEMD_UNIT: STAGE_DIAGNOSTIC_UNIT,
        _SYSTEMD_INVOCATION_ID: invId,
      });
    }
    if (args.includes("_PID=1")) return managerJson;
    if (args.includes("--output=cat")) return catOutput;
    assert.fail("unexpected command: " + cmd + " " + args.join(" "));
  };

  const passResult = attestStageDiagnostic({
    lstat,
    readFile,
    run: runWithManager(
      JSON.stringify({
        UNIT: STAGE_DIAGNOSTIC_UNIT,
        INVOCATION_ID: invId,
        UNIT_RESULT: "done",
      }),
      passMarkers,
    ),
  });
  assert.equal(passResult.ready, true);
  assert.equal(passResult.lastUnitSuccess, true);
  assert.equal(passResult.lastDiagnostic, "ISOLATED_DIAGNOSTIC_PASS");
  assert.equal(passResult.all11MigrationsVerified, true);
  assert.equal(passResult.exact11SchemaClass, "PHYSICAL_SLOT_ADVANCE_ONLY");
  assert.equal(passResult.exact11Failure, null);

  const failClosed = attestStageDiagnostic({
    lstat,
    readFile,
    run: runWithManager(
      JSON.stringify({
        UNIT: STAGE_DIAGNOSTIC_UNIT,
        INVOCATION_ID: invId,
        MESSAGE_ID: "be02cf6855d2428ba40df7e9d022f03d",
        UNIT_RESULT: "exit-code",
      }),
      "EXACT11_DISPOSABLE_REHEARSAL=FAIL:REAPPLY_SCHEMA_MISMATCH\n",
    ),
  });
  assert.equal(failClosed.lastUnitSuccess, false);
  assert.equal(failClosed.all11MigrationsVerified, false);
  assert.equal(failClosed.exact11Failure, "FAIL:REAPPLY_SCHEMA_MISMATCH");
});
