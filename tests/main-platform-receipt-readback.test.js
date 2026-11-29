import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import {
  validateReceiptReadback,
  runReceiptReadback,
  RECEIPT_PINS,
} from "../src/main-platform-receipt-readback-policy.js";
import { createSupervisorHandler } from "../src/supervisor.js";

const sha = "a".repeat(40);
const prev = "platform-" + "b".repeat(12);
const kinds = [
  "staging-origin",
  "public-qa",
  "backup-witness",
  "disposable-restore",
  "rollback-rehearsal",
  "migration-storage",
];

function snapshot() {
  return {
    schema: "kmj.elite.release-receipt-readback.v1",
    mode: "READ_ONLY",
    approvalStatus: "PREDECESSOR_MATCH",
    approvedSha: sha,
    expectedCurrentRelease: prev,
    liveRelease: prev,
    stagingSha: sha,
    admissionStatus: "MISSING_OR_UNTRUSTED",
    receipts: Object.fromEntries(
      kinds.map((kind) => [kind, { status: "FRESH_PASS", ageSeconds: 30 }]),
    ),
    ownerQa: "SEPARATE_OWNER_STEP_REQUIRED",
    activationAuthorized: false,
  };
}

test("receipt readback preserves six categorical observations, not authorization", () => {
  assert.deepEqual(validateReceiptReadback(snapshot()), snapshot());
  for (const value of [
    { ...snapshot(), rawReceipt: "private" },
    { ...snapshot(), activationAuthorized: true },
    { ...snapshot(), stagingSha: "private" },
    { ...snapshot(), receipts: {} },
    {
      ...snapshot(),
      receipts: {
        ...snapshot().receipts,
        "public-qa": { status: "FRESH_PASS", ageSeconds: 14401 },
      },
    },
    {
      ...snapshot(),
      receipts: {
        ...snapshot().receipts,
        "public-qa": { status: "secret", ageSeconds: 30 },
      },
    },
  ]) {
    assert.throws(
      () => validateReceiptReadback(value),
      /SUPERVISOR_RECEIPT_INVALID/,
    );
  }
});

test("bundled receipt source uses an HTTPS observation bounded below Supervisor deadline", () => {
  const installer = fs.readFileSync(
    "scripts/production/owner_install_receipt_readback.py",
    "utf8",
  );
  const match = /PAYLOAD = json\\.loads\\(r'''([^\\n]+)'''\\)/.exec(installer);
  assert.ok(match);
  const payload = JSON.parse(match[1]);
  const diagnostic = Buffer.from(
    payload["elite_release_receipt_readback.py"].base64,
    "base64",
  ).toString("utf8");
  assert.match(diagnostic, /def fast_stage_probe\\(\\):/);
  assert.match(diagnostic, /"--connect-timeout", "1"/);
  assert.match(diagnostic, /"--max-time", "1"/);
  assert.match(diagnostic, /timeout=1\\.25/);
  assert.match(diagnostic, /fetch=fast_stage_probe/);
  assert.match(diagnostic, /"activationAuthorized": False/);
});

test("missing or untrusted helper closure cannot start a privileged process", () => {
  let executions = 0;
  assert.throws(
    () =>
      runReceiptReadback({
        lstat() {
          throw Error("untrusted path");
        },
        run() {
          executions++;
        },
      }),
    /SUPERVISOR_RECEIPT_READBACK_NOT_READY/,
  );
  assert.equal(executions, 0);
});

test("Supervisor rejects receipt readback on other host profiles or with caller arguments", async () => {
  const handle = createSupervisorHandler({
    profile: "codebridge-dev-elite",
    run() {
      throw Error("must not execute");
    },
  });
  await assert.rejects(
    handle({ op: "main_platform_receipt_readback" }),
    /SUPERVISOR_OPERATION_NOT_ALLOWED/,
  );
  const ownerHandle = createSupervisorHandler({
    run() {
      throw Error("must not execute");
    },
  });
  await assert.rejects(
    ownerHandle({
      op: "main_platform_receipt_readback",
      path: "/root",
    }),
    /INVALID_SUPERVISOR_REQUEST/,
  );
});

test("offline installer embeds exactly the pinned six-file helper closure", () => {
  const script = fs.readFileSync(
    "scripts/production/owner_install_receipt_readback.py",
    "utf8",
  );
  const match = /PAYLOAD = json\.loads\(r'''([^\n]+)'''\)/.exec(script);
  assert.ok(match);
  const payload = JSON.parse(match[1]);
  assert.deepEqual(
    Object.keys(payload).sort(),
    Object.keys(RECEIPT_PINS).sort(),
  );
  for (const [name, pin] of Object.entries(RECEIPT_PINS)) {
    const entry = payload[name];
    assert.equal(entry.sha256, pin);
    const bytes = Buffer.from(entry.base64, "base64");
    assert.equal(createHash("sha256").update(bytes).digest("hex"), pin);
  }
});
