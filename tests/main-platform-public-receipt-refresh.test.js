import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  attestPublicReceiptRefresh,
  PUBLIC_REFRESH_HELPER,
  PUBLIC_REFRESH_UNIT_PATH,
  PUBLIC_REFRESH_UNIT_CONTENT,
  PUBLIC_REFRESH_SHA256,
} from "../src/main-platform-public-receipt-refresh-policy.js";
import { createSupervisorHandler } from "../src/supervisor.js";

const helper = fs.readFileSync(
  "scripts/production/elite_public_receipt_refresh.py",
  "utf8",
);

function adapters(overrides = {}) {
  const props = {
    LoadState: "loaded",
    FragmentPath: PUBLIC_REFRESH_UNIT_PATH,
    DropInPaths: "",
    NeedDaemonReload: "no",
    User: "root",
    Group: "root",
    NoNewPrivileges: "yes",
    ProtectSystem: "strict",
    ProtectHome: "read-only",
    CapabilityBoundingSet: "",
    AmbientCapabilities: "",
    ReadWritePaths: "/var/lib/kmj-release-receipts",
    ActiveState: "inactive",
    Result: "success",
    ExecMainStatus: "0",
    ExecMainStartTimestampMonotonic: "0",
    ...overrides,
  };
  return {
    run: () =>
      Object.entries(props)
        .map(([key, value]) => key + "=" + value)
        .join("\n"),
    lstat(path) {
      const file =
        path === PUBLIC_REFRESH_HELPER || path === PUBLIC_REFRESH_UNIT_PATH;
      return {
        isDirectory: () => !file,
        isFile: () => file,
        isSymbolicLink: () => false,
        uid: 0,
        mode: file ? 0o600 : 0o700,
        nlink: 1,
        size: 100,
      };
    },
    readFile: (path) =>
      path === PUBLIC_REFRESH_UNIT_PATH ? PUBLIC_REFRESH_UNIT_CONTENT : helper,
  };
}

test("receipt refresh binds fixed source and rejects unverified effective units", () => {
  assert.equal(
    createHash("sha256").update(helper).digest("hex"),
    PUBLIC_REFRESH_SHA256,
  );
  const state = attestPublicReceiptRefresh(adapters());
  assert.equal(state.ready, true);
  assert.equal(state.lastUnitSuccess, false);
  assert.equal(state.receiptRefreshVerified, false);
  assert.equal(
    attestPublicReceiptRefresh(
      adapters({ ExecMainStartTimestampMonotonic: "123" }),
    ).lastUnitSuccess,
    true,
  );
  for (const drift of [
    { DropInPaths: "/unsafe" },
    { NeedDaemonReload: "yes" },
    { ReadWritePaths: "/home/kmjprod" },
    { CapabilityBoundingSet: "cap_dac_override" },
    { ActiveState: "activating" },
  ]) {
    assert.equal(attestPublicReceiptRefresh(adapters(drift)).ready, false);
  }
  const unsafe = adapters();
  unsafe.readFile = () => "modified";
  assert.equal(attestPublicReceiptRefresh(unsafe).ready, false);
});

test("Supervisor accepts only fixed confirmation and main-platform profile", async () => {
  const started = [];
  const handle = createSupervisorHandler({
    ...adapters(),
    start: (unit) => started.push(unit),
  });
  await assert.rejects(
    handle({
      op: "main_platform_public_receipt_refresh",
      confirmation: "REFRESH_FIXED_PUBLIC_RECEIPTS",
      approvedSha: "a".repeat(40),
    }),
    /INVALID_SUPERVISOR_REQUEST/,
  );
  const ack = await handle({
    op: "main_platform_public_receipt_refresh",
    confirmation: "REFRESH_FIXED_PUBLIC_RECEIPTS",
  });
  assert.equal(ack.response.accepted, true);
  assert.equal(ack.response.productionActivation, false);
  assert.deepEqual(started, []);
  ack.afterSend();
  assert.deepEqual(started, [
    "kmj-main-platform-public-receipt-refresh.service",
  ]);
  const dev = createSupervisorHandler({
    ...adapters(),
    profile: "codebridge-dev-elite",
  });
  await assert.rejects(
    dev({ op: "main_platform_public_receipt_refresh_status" }),
    /SUPERVISOR_OPERATION_NOT_ALLOWED/,
  );
});

test(
  "Python refresh requires both sets of exact stage probes and stable identities",
  { skip: process.platform === "win32" },
  () => {
    const result = spawnSync(
      "python3",
      [
        "-I",
        "-B",
        "-c",
        `import runpy
m = runpy.run_path("scripts/production/elite_public_receipt_refresh.py")
sha, prev = "a"*40, "platform-"+"b"*12
remote, live = lambda:sha, lambda:prev
assert m["parse_refs"](sha+" refs/heads/main\\n"+sha+" refs/heads/staging-approved") == sha
for text in (sha+" refs/heads/main", sha+" refs/heads/main\\n"+"b"*40+" refs/heads/staging-approved"):
    try: m["parse_refs"](text)
    except ValueError: pass
    else: raise AssertionError("bad ref accepted")
writes = []
fetch = lambda route, local: ("200", route)
def valid(candidate, header, status):
    assert candidate == sha and status == "200"
m["refresh"](remote, live, fetch, valid, writes.append, lambda:123, stage=remote)
assert [r["kind"] for r in writes] == ["staging-origin", "public-qa"]
assert all(r["approvedSha"] == sha and r["expectedCurrentRelease"] == prev for r in writes)
writes.clear()
def fail(candidate, header, status):
    if header == "/login": raise ValueError("header mismatch")
try: m["refresh"](remote, live, fetch, fail, writes.append, stage=remote)
except ValueError: pass
else: raise AssertionError("bad probe accepted")
assert not writes
refs = iter([sha, "c"*40])
try: m["refresh"](lambda:next(refs), live, fetch, valid, writes.append, stage=remote)
except ValueError: pass
else: raise AssertionError("drift accepted")
assert not writes
`,
      ],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
  },
);

test("refresh guards", { skip: process.platform === "win32" }, () => {
  const result = spawnSync(
    "python3",
    ["-I", "-B", "tests/test_elite_public_receipt_refresh.py"],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
});

test("effective unit mismatches disclose only fixed property names", () => {
  const fake = adapters({
    DropInPaths: "/private/override",
    AmbientCapabilities: "unsafe",
  });
  const observed = fake.run();
  let args;
  fake.run = (_, argv) => {
    args = argv;
    return observed.replace("NeedDaemonReload=no\n", "");
  };
  const result = attestPublicReceiptRefresh(fake);
  assert.ok(args.includes("--all"));
  assert.equal(result.ready, false);
  assert.equal(result.reason, "UNIT_PROPERTIES_UNSAFE");
  assert.deepEqual(result.mismatchedProperties, [
    "DropInPaths",
    "NeedDaemonReload",
    "AmbientCapabilities",
  ]);
  assert.doesNotMatch(JSON.stringify(result), /private|unsafe/);
});
