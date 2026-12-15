import test from "node:test";
import assert from "node:assert/strict";
import {
  parseAutoOpsFixedReceipt,
  requestAutoOpsFixedMaintenance,
} from "../src/autoops-fixed-request.js";

const scoped = {
  device: "kmj-codebridge-elite",
  project: "kmj-codebridge",
  confirmation: "RUN_FIXED_KMJ_AUTOOPS_MAINTENANCE",
};
const runtime = {
  platform: "linux",
  host: "KMJ-elite",
  user: { username: "kmjdev", uid: 1500 },
};
const complete =
  '{"status":"FIXED_JOB_COMPLETED","lastRunSucceeded":true,"triggerProven":false,"arbitraryRootAuthorized":false}\n';

test("fixed AutoOps request executes only pinned local client", async () => {
  let invoked = false;
  const result = await requestAutoOpsFixedMaintenance(scoped, {
    ...runtime,
    run: async (binary, argv, opts) => {
      invoked = true;
      assert.equal(binary, "/usr/bin/python3");
      assert.deepEqual(argv, [
        "-I",
        "-B",
        "/usr/local/libexec/kmj-autoops-client.py",
      ]);
      assert.equal(opts.env.LC_ALL, "C.UTF-8");
      return { stdout: complete };
    },
  });
  assert.equal(invoked, true);
  assert.equal(result.status, "FIXED_JOB_COMPLETED");
  assert.equal(result.arbitraryRootAuthorized, false);
  assert.equal(result.triggerProven, false);
});

test("fixed AutoOps request rejects other scopes before any invocation", async () => {
  let invoked = false;
  const run = async () => {
    invoked = true;
  };
  for (const changed of [
    { ...scoped, device: "other" },
    { ...scoped, project: "other" },
    { ...scoped, confirmation: "no" },
  ]) {
    assert.equal(
      (await requestAutoOpsFixedMaintenance(changed, { ...runtime, run }))
        .status,
      "BLOCKED",
    );
  }
  for (const changed of [
    { ...runtime, platform: "win32" },
    { ...runtime, host: "other" },
    { ...runtime, user: { username: "root", uid: 0 } },
  ]) {
    assert.equal(
      (await requestAutoOpsFixedMaintenance(scoped, { ...changed, run }))
        .status,
      "BLOCKED",
    );
  }
  assert.equal(invoked, false);
});

test("fixed AutoOps response refuses fabricated success and extra fields", () => {
  for (const output of [
    '{"status":"FIXED_JOB_COMPLETED","lastRunSucceeded":true}\n',
    complete + complete,
    complete.replace("false}", "true}"),
    complete.replace("true,", 'true,"status":"FIXED_JOB_COMPLETED",'),
    complete.trim(),
  ]) {
    assert.equal(parseAutoOpsFixedReceipt(output, 0).status, "BLOCKED");
  }
  assert.equal(parseAutoOpsFixedReceipt(complete, 2).status, "BLOCKED");
});

test("fixed AutoOps request preserves known blocking reason", async () => {
  const result = await requestAutoOpsFixedMaintenance(scoped, {
    ...runtime,
    run: async () => {
      const error = new Error("blocked");
      error.code = 2;
      error.stdout =
        '{"status":"BLOCKED","reason":"RECENT_RUN_RATE_LIMIT","lastRunSucceeded":false}\n';
      throw error;
    },
  });
  assert.deepEqual(result, {
    status: "BLOCKED",
    reason: "RECENT_RUN_RATE_LIMIT",
    lastRunSucceeded: false,
  });
});

test("fixed AutoOps request rejects arbitrary error text", async () => {
  const result = await requestAutoOpsFixedMaintenance(scoped, {
    ...runtime,
    run: async () => {
      const error = new Error("injected");
      error.code = 2;
      error.stdout =
        '{"status":"BLOCKED","reason":"OWNER_APPROVED","lastRunSucceeded":false}\n';
      throw error;
    },
  });
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.reason, "RECEIPT_UNVERIFIED");
});
