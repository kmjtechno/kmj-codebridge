import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  attestRecoveryReceiptRefresh,
  RECOVERY_REFRESH_HELPER,
  RECOVERY_REFRESH_UNIT_PATH,
  RECOVERY_REFRESH_UNIT_CONTENT,
  RECOVERY_REFRESH_SHA256,
} from "../src/main-platform-recovery-refresh-policy.js";
import { createSupervisorHandler } from "../src/supervisor.js";

const helper = fs.readFileSync(
  "scripts/production/elite_recovery_receipt_refresh.py",
  "utf8",
);
const installer = fs.readFileSync(
  "scripts/production/owner_install_recovery_receipt_refresh.py",
  "utf8",
);
const digest = (value) => createHash("sha256").update(value).digest("hex");

function adapters(overrides = {}) {
  const props = {
    LoadState: "loaded",
    FragmentPath: RECOVERY_REFRESH_UNIT_PATH,
    DropInPaths: "",
    NeedDaemonReload: "no",
    User: "",
    Group: "",
    NoNewPrivileges: "yes",
    ProtectSystem: "strict",
    ProtectHome: "read-only",
    AmbientCapabilities: "",
    TemporaryFileSystem: "/root:rw,mode=0700",
    PrivateDevices: "yes",
    PrivateTmp: "yes",
    ReadOnlyPaths: "/etc/kmj-codebridge/main-platform-production-release.json",
    CapabilityBoundingSet:
      "cap_chown cap_dac_override cap_fowner cap_kill cap_setgid cap_setuid",
    ReadWritePaths:
      "/root /etc/kmj-codebridge /var/lib/kmj-release-rehearsal /var/lib/kmj-release-receipts /var/backups/kmj-platform /run/lock",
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
        path === RECOVERY_REFRESH_HELPER || path === RECOVERY_REFRESH_UNIT_PATH;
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
      path === RECOVERY_REFRESH_UNIT_PATH
        ? RECOVERY_REFRESH_UNIT_CONTENT
        : helper,
  };
}

test("installer contains precisely the reviewed collector bytes and fixed unit", () => {
  assert.equal(digest(helper), RECOVERY_REFRESH_SHA256);
  assert.equal(
    installer.match(/^DIGEST = "([a-f0-9]{64})"$/m)[1],
    RECOVERY_REFRESH_SHA256,
  );
  assert.equal(
    JSON.parse(installer.match(/^UNIT_BYTES = (".*")\.encode\("ascii"\)$/m)[1]),
    RECOVERY_REFRESH_UNIT_CONTENT,
  );
  const pins = JSON.parse(helper.match(/^PINS = (\{[\s\S]*?\n\})/m)[1]);
  const payload = JSON.parse(
    installer.match(/^PAYLOAD = json\.loads\(r'''(.*)'''\)$/m)[1],
  );
  assert.equal(Object.keys(payload).length, 14);
  assert.deepEqual(Object.keys(payload).sort(), Object.keys(pins).sort());
  for (const [name, record] of Object.entries(payload)) {
    assert.equal(record.sha256, pins[name]);
    assert.equal(digest(Buffer.from(record.base64, "base64")), pins[name]);
  }
});

test("recovery service attestation fails closed and never invents receipt proof", () => {
  const state = attestRecoveryReceiptRefresh(adapters());
  assert.equal(state.ready, true);
  assert.equal(state.lastUnitSuccess, false);
  assert.equal(state.receiptRefreshVerified, false);
  assert.equal(state.approvalMutation, false);
  for (const drift of [
    { DropInPaths: "/unsafe" },
    { NeedDaemonReload: "yes" },
    { User: "root" },
    { Group: "root" },
    { TemporaryFileSystem: "" },
    { CapabilityBoundingSet: "cap_sys_admin" },
    { ReadWritePaths: "/home/kmjprod" },
    { ReadOnlyPaths: "" },
    { ActiveState: "activating" },
  ]) {
    assert.equal(attestRecoveryReceiptRefresh(adapters(drift)).ready, false);
  }
  const unsafe = adapters();
  unsafe.readFile = () => "modified";
  assert.equal(attestRecoveryReceiptRefresh(unsafe).ready, false);
});

test("recovery execution is fixed, scoped, reattested and not an approval", async () => {
  const started = [];
  const handle = createSupervisorHandler({
    ...adapters(),
    start: (unit) => started.push(unit),
  });
  await assert.rejects(
    handle({
      op: "main_platform_recovery_receipt_refresh",
      confirmation: "REFRESH_FIXED_RECOVERY_RECEIPTS",
      command: "id",
    }),
    /INVALID_SUPERVISOR_REQUEST/,
  );
  await assert.rejects(
    handle({
      op: "main_platform_recovery_receipt_refresh",
      confirmation: "WRONG",
    }),
    /INVALID_SUPERVISOR_REQUEST/,
  );
  const ack = await handle({
    op: "main_platform_recovery_receipt_refresh",
    confirmation: "REFRESH_FIXED_RECOVERY_RECEIPTS",
  });
  assert.equal(ack.response.accepted, true);
  assert.equal(ack.response.approvalMutation, false);
  assert.equal(ack.response.productionActivation, false);
  assert.deepEqual(started, []);
  ack.afterSend();
  assert.deepEqual(started, ["kmj-main-platform-recovery-refresh.service"]);
  const dev = createSupervisorHandler({
    ...adapters(),
    profile: "codebridge-dev-elite",
  });
  await assert.rejects(
    dev({ op: "main_platform_recovery_receipt_refresh_status" }),
    /SUPERVISOR_OPERATION_NOT_ALLOWED/,
  );
});

test(
  "recovery coordinator validates identity, freshness, rehearsal order and cleanup",
  { skip: process.platform === "win32" },
  () => {
    const result = spawnSync(
      "python3",
      [
        "-I",
        "-B",
        "-c",
        `import runpy
from types import SimpleNamespace
m = runpy.run_path("scripts/production/elite_recovery_receipt_refresh.py")
sha, prev = "a"*40, "platform-"+"b"*12
kinds = m["KINDS"]
def scenario(fresh=(), workspace=False, fail_rollback=False, drift=False):
    receipts, calls = set(fresh), []
    state = {"workspace": workspace, "live": prev}
    def action(name, outputs=()):
        def run(s,p):
            assert (s,p) == (sha,prev)
            calls.append(name)
            if name == "prepare": state["workspace"] = True
            if name == "cleanup": state["workspace"] = False
            if name == "rollback" and fail_rollback: raise ValueError("ROLLBACK_FAILED")
            if name == "backup" and drift: state["live"] = "platform-"+"c"*12
            receipts.update(outputs)
        return run
    deps = SimpleNamespace(remote=lambda:sha, live=lambda:state["live"],
        candidate=lambda s:s, stage_check=action("stage_check"),
        fresh=lambda kind,s,p:kind in receipts,
        workspace_exists=lambda s:state["workspace"],
        backup=action("backup", kinds[2:4]), prepare=action("prepare"),
        rollback=action("rollback", kinds[4:5]), cleanup=action("cleanup"),
        derive=action("derive", kinds[5:]), public_refresh=action("public_refresh",kinds[:2]),
        approval_inspect=action("approval_inspect"))
    return deps, calls, state
def blocked(deps, wanted):
    try: m["coordinate"](deps)
    except ValueError as exc: assert wanted in str(exc), str(exc)
    else: raise AssertionError("unsafe operation accepted")
deps, calls, state = scenario()
assert m["coordinate"](deps) == (sha,prev)
assert calls == ["stage_check","backup","prepare","rollback","cleanup","derive","public_refresh","approval_inspect"]
assert not state["workspace"]
deps, calls, state = scenario(kinds[2:])
m["coordinate"](deps)
assert calls == ["stage_check","public_refresh","approval_inspect"]
deps, calls, state = scenario(kinds, workspace=True)
blocked(deps,"EXISTING_REHEARSAL")
assert calls == ["stage_check"] and state["workspace"]
deps, calls, state = scenario(fail_rollback=True)
blocked(deps,"ROLLBACK_FAILED")
assert calls == ["stage_check","backup","prepare","rollback"] and state["workspace"]
deps, calls, state = scenario(drift=True)
blocked(deps,"LIVE_DRIFT")
assert calls == ["stage_check","backup"]
`,
      ],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
  },
);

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
  const result = attestRecoveryReceiptRefresh(fake);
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
