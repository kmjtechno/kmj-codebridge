import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { analyzeMainPlatformReadback } from "../src/main-platform-baseline-reconcile.js";
import { createHash } from "node:crypto";
import {
  validateReceiptReadback,
  runReceiptReadback,
  RECEIPT_PINS,
  RECEIPT_ROOT,
  STAGED_READBACK_SCHEMA,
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
  const match = /PAYLOAD = json[.]loads[(]r'''(.*?)'''[)]/.exec(installer);
  assert.ok(match);
  const payload = JSON.parse(match[1]);
  const diagnostic = Buffer.from(
    payload["elite_release_receipt_readback.py"].base64,
    "base64",
  ).toString("utf8");
  assert.match(diagnostic, /def fast_stage_probe[(][)]:/);
  assert.match(diagnostic, /"--connect-timeout", "1"/);
  assert.match(diagnostic, /"--max-time", "1"/);
  assert.match(diagnostic, /timeout=1[.]25/);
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

function stagedReport() {
  const { receipts, ...fields } = snapshot();
  return {
    ...fields,
    schema: STAGED_READBACK_SCHEMA,
    approvedSha: "b".repeat(40),
    expectedCurrentRelease: "platform-" + "c".repeat(12),
    approvalStatus: "APPROVED_RELEASE_ALREADY_LIVE",
    stagingApprovedSha: sha,
    stagingExpectedProductionRelease: prev,
    stagingHttpsSha: null,
    approvalReceipts: receipts,
    stagingReceipts: Object.fromEntries(
      kinds.map((kind, i) => [
        kind,
        i < 2
          ? { status: "FRESH_PASS", ageSeconds: 1881 }
          : { status: "MISSING_OR_UNTRUSTED", ageSeconds: null },
      ]),
    ),
  };
}

test("v2 binds only the staging map to the actual candidate and predecessor", () => {
  const report = stagedReport();
  assert.deepEqual(validateReceiptReadback(report), report);
  const plan = analyzeMainPlatformReadback(report, {
    receiptRefreshVerified: false,
  });
  assert.equal(plan.readyForActivation, false);
  assert.equal(plan.stagingSha, sha);
  assert.equal(plan.stagingHttpsSha, null);
  assert.deepEqual(plan.missingReceipts, kinds.slice(2));
  assert.deepEqual(
    plan.actions.map((a) => a.action),
    [
      "REQUEST_CANDIDATE_APPROVAL",
      "REFRESH_RECOVERY_RECEIPTS",
      "VERIFY_ADMISSION_READY",
    ],
  );
  for (const change of [
    { stagingApprovedSha: "c".repeat(40) },
    { stagingSha: null },
    { stagingExpectedProductionRelease: "platform-" + "d".repeat(12) },
    { stagingHttpsSha: "c".repeat(40) },
    {
      liveRelease: "platform-" + sha.slice(0, 12),
      stagingExpectedProductionRelease: "platform-" + sha.slice(0, 12),
    },
  ]) {
    assert.throws(
      () => validateReceiptReadback({ ...report, ...change }),
      /SUPERVISOR_RECEIPT_INVALID/,
    );
    const unbound = analyzeMainPlatformReadback({
      ...report,
      ...change,
      stagingReceipts: {},
    });
    assert.deepEqual(unbound.missingReceipts, kinds);
    assert.deepEqual(
      unbound.actions.map((a) => a.action),
      ["VERIFY_STAGING_BINDING", "VERIFY_ADMISSION_READY"],
    );
  }
  for (const change of [
    { activationAuthorized: true },
    { receipts: report.approvalReceipts },
    { stagingHttpsSha: "private" },
    {
      stagingReceipts: {
        ...report.stagingReceipts,
        "public-qa": { status: "FRESH_PASS", ageSeconds: 14401 },
      },
    },
    {
      approvalReceipts: {
        ...report.approvalReceipts,
        "public-qa": { status: "FRESH_PASS", ageSeconds: 30, raw: "data" },
      },
    },
  ])
    assert.throws(
      () => validateReceiptReadback({ ...report, ...change }),
      /SUPERVISOR_RECEIPT_INVALID/,
    );
});

test("Supervisor pins the signed wrapper and the original six helpers before and after use", async () => {
  const installer = fs.readFileSync(
    "scripts/production/owner_install_receipt_readback.py",
    "utf8",
  );
  const payload = JSON.parse(
    installer.match(/PAYLOAD = json\.loads\(r'''(.*?)'''\)/)[1],
  );
  const wrapper = fileURLToPath(
    new URL(
      "../scripts/production/elite_staging_receipt_readback.py",
      import.meta.url,
    ),
  );
  const files = new Map(
    Object.entries(payload).map(([name, entry]) => [
      RECEIPT_ROOT + "/" + name,
      Buffer.from(entry.base64, "base64").toString(),
    ]),
  );
  files.set(wrapper, fs.readFileSync(wrapper, "utf8"));
  const report = stagedReport();
  let calls = 0;
  const adapters = {
    lstat(path) {
      const file = files.has(path);
      return {
        isFile: () => file,
        isDirectory: () => !file,
        isSymbolicLink: () => false,
        uid: 0,
        nlink: 1,
        size: file ? Buffer.byteLength(files.get(path)) : 0,
        mode: file ? 0o600 : 0o700,
      };
    },
    readFile: (path) => files.get(path),
    readdir: () => Object.keys(payload),
    run(command, args, options) {
      calls++;
      assert.equal(command, "/usr/bin/python3");
      assert.deepEqual(args, ["-I", "-B", "-S", wrapper]);
      assert.deepEqual(options, { timeout: 1800, maxBuffer: 8192, cwd: "/" });
      return JSON.stringify(report);
    },
  };
  const { response } = await createSupervisorHandler(adapters)({
    op: "main_platform_receipt_readback",
  });
  assert.deepEqual(validateReceiptReadback(response), report);
  assert.throws(
    () =>
      runReceiptReadback({
        ...adapters,
        run: () => JSON.stringify(snapshot()),
      }),
    /SUPERVISOR_RECEIPT_INVALID/,
  );
  assert.throws(
    () =>
      runReceiptReadback({
        ...adapters,
        run: () => {
          files.set(wrapper, "drift");
          return JSON.stringify(report);
        },
      }),
    /SUPERVISOR_RECEIPT_INVALID/,
  );
  assert.throws(
    () => runReceiptReadback(adapters),
    /SUPERVISOR_RECEIPT_READBACK_NOT_READY/,
  );
  assert.equal(calls, 1);
});

test(
  "staging wrapper uses real protected files and the pinned validator",
  { skip: process.platform === "win32" },
  () => {
    const result = spawnSync(
      "python3",
      ["-I", "-B", "-S", "tests/test_elite_staging_receipt_readback.py"],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(result.status, 0, result.stderr);
  },
);
