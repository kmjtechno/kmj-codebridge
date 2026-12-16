import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createSupervisorHandler } from "../src/supervisor.js";
import { STAGING_DEPLOY_UNIT } from "../src/main-platform-staging-unit-policy.js";

const old = "9d15e14e39564ffb1e66085a483feb8331f9718f";
const next = "cd503e0137fbad2d8796709629e4d79bb7eceff3";
const root =
  "/usr/local/libexec/kmj-codebridge/kmj-main-platform-staging-deploy.sh";
const unit = "/etc/systemd/system/" + STAGING_DEPLOY_UNIT;
const manifest = "/etc/kmj-codebridge/main-platform-staging-approval.json";
const stageLink = "/home/kmjstage/htdocs/staging.kmjtechno.com";
const prodLink = "/home/kmjprod/current";
const hash = (s) => createHash("sha256").update(s).digest("hex");

function setup() {
  const script = "#!/bin/bash\nset -Eeuo pipefail\nexit 0\n";
  const service =
    "[Service]\nType=oneshot\nExecStart=/usr/bin/bash " + root + "\n";
  const approval = {
    schema: "kmj.main-platform.staging-approval.v1",
    approvedSha: next,
    expectedCurrentSha: old,
    expectedProductionRelease: "platform-8070dad72c55",
    runnerSha256: hash(script),
    unitSha256: hash(service),
    backupVerified: true,
    rollbackVerified: true,
    storageVerified: true,
    zeroAdditionalCostVerified: true,
  };
  const files = {
    [manifest]: JSON.stringify(approval),
    [root]: script,
    [unit]: service,
  };
  const links = {
    [stageLink]: "/home/kmjstage/releases/" + old + "/apps/platform",
    [prodLink]: "/home/kmjprod/releases/platform-8070dad72c55",
  };
  const overrides = {};
  const directoryOverrides = {};
  const missingDirectories = new Set();
  const directories = new Set([
    "/",
    "/etc",
    "/etc/kmj-codebridge",
    "/etc/systemd",
    "/etc/systemd/system",
    "/usr",
    "/usr/local",
    "/usr/local/libexec",
    "/usr/local/libexec/kmj-codebridge",
  ]);
  const started = [];
  let state = "inactive",
    dropin = "",
    needReload = "no",
    nginx = "active",
    socket = true,
    systemdOverride = null;
  const handle = createSupervisorHandler({
    lstat: (p) => {
      if (directories.has(p) && !missingDirectories.has(p)) {
        const value = directoryOverrides[p] ?? {};
        return {
          isDirectory: () => true,
          isSymbolicLink: () => value.symlink ?? false,
          uid: value.uid ?? 0,
          mode: value.mode ?? 0o40755,
        };
      }
      if (Object.hasOwn(files, p)) {
        const value = overrides[p] ?? {};
        return {
          isFile: () => true,
          isSymbolicLink: () => false,
          uid: value.uid ?? 0,
          nlink: 1,
          mode: value.mode ?? 0o100600,
          size: Buffer.byteLength(files[p]),
        };
      }
      if (Object.hasOwn(links, p)) return { isSymbolicLink: () => true };
      throw new Error("NO_FILE");
    },
    readFile: (p) => files[p],
    readlink: (p) => links[p],
    stat: () => ({ isSocket: () => socket }),
    run: (bin, args) => {
      assert.equal(bin, "/usr/bin/systemctl");
      const name = args[1];
      if (name === STAGING_DEPLOY_UNIT && systemdOverride !== null)
        return systemdOverride;
      if (name === STAGING_DEPLOY_UNIT)
        return (
          "LoadState=loaded\nActiveState=" +
          state +
          "\nFragmentPath=" +
          unit +
          "\nDropInPaths=" +
          dropin +
          "\nNeedDaemonReload=" +
          needReload +
          "\n"
        );
      return (
        "LoadState=loaded\nActiveState=" +
        (name === "nginx.service" ? nginx : "active") +
        "\n"
      );
    },
    start: (name) => started.push(name),
  });
  return {
    handle,
    files,
    links,
    approval,
    overrides,
    directoryOverrides,
    missingDirectories,
    started,
    systemdOutput: (x) => {
      systemdOverride = x;
    },
    unitState: (x) => {
      state = x;
    },
    dropIns: (x) => {
      dropin = x;
    },
    needReload: (x) => {
      needReload = x;
    },
    nginx: (x) => {
      nginx = x;
    },
    socket: (x) => {
      socket = x;
    },
  };
}
const request = {
  op: "main_platform_staging_deploy",
  approvedSha: next,
  expectedCurrentSha: old,
  confirmation: "DEPLOY_APPROVED_STAGING_RELEASE",
};

test("root-pinned staging control ACK is not deployment verification", async () => {
  const x = setup();
  const status = (await x.handle({ op: "main_platform_staging_status" }))
    .response;
  assert.equal(status.ready, true);
  assert.equal(status.currentSha, old);
  assert.equal(status.approvedSha, next);
  assert.equal(status.expectedProductionRelease, "platform-8070dad72c55");
  assert.equal(status.currentProductionRelease, "platform-8070dad72c55");
  assert.equal(JSON.stringify(status).includes(root), false);
  const result = await x.handle(request);
  assert.equal(result.response.accepted, true);
  assert.equal(result.response.deploymentVerified, false);
  assert.deepEqual(x.started, []);
  result.afterSend();
  assert.deepEqual(x.started, [STAGING_DEPLOY_UNIT]);
});

test("canonical fixed relative release symlinks attest exactly like absolute links", async () => {
  const x = setup();
  // Relative to /home/kmjstage/htdocs and /home/kmjprod, respectively.
  x.links[stageLink] = "../releases/" + old + "/apps/platform";
  x.links[prodLink] = "releases/platform-8070dad72c55";
  const status = (await x.handle({ op: "main_platform_staging_status" }))
    .response;
  assert.equal(status.currentSha, old);
  assert.equal(status.productionUnchanged, true);
  assert.equal(status.ready, true);
  assert.deepEqual(status.blockers, []);
  const ack = await x.handle(request);
  assert.equal(ack.response.accepted, true);
  assert.deepEqual(x.started, []);
  ack.afterSend();
  assert.deepEqual(x.started, [STAGING_DEPLOY_UNIT]);
});

test("relative release pointers cannot traverse, alias, or change baseline", async () => {
  const badStage = [
    "releases/" + old + "/apps/platform",
    "./../releases/" + old + "/apps/platform",
    "../../releases/" + old + "/apps/platform",
    "../releases//" + old + "/apps/platform",
    "../releases/" + old + "/apps/platform/.",
    "../releases/" + old.toUpperCase() + "/apps/platform",
    "../releases/" + next + "/apps/platform",
    "/home/kmjstage/releases/" + next + "/apps/platform",
  ];
  const badProduction = [
    "../releases/platform-8070dad72c55",
    "./releases/platform-8070dad72c55",
    "releases//platform-8070dad72c55",
    "releases/platform-8070dad72c55/.",
    "releases/platform-574e443a2c75",
    "/home/kmjprod/releases/platform-574e443a2c75",
    "releases/platform-8070dad72c55/../platform-8070dad72c55",
    "releases/" + "x".repeat(250),
  ];
  for (const [link, values] of [
    [stageLink, badStage],
    [prodLink, badProduction],
  ]) {
    for (const value of values) {
      const x = setup();
      x.links[link] = value;
      const status = (await x.handle({ op: "main_platform_staging_status" }))
        .response;
      assert.equal(status.ready, false, value);
      assert.ok(
        status.blockers.some(
          (b) => b.includes("POINTER") || b.includes("DRIFT"),
        ),
        value,
      );
      await assert.rejects(
        x.handle(request),
        /SUPERVISOR_STAGING_NOT_READY/,
        value,
      );
      assert.deepEqual(x.started, []);
    }
  }
});

test("staging root broker forbids caller commands and invalid approval", async () => {
  const x = setup();
  for (const change of [
    { command: "/bin/bash" },
    { path: "/root/.ssh" },
    { approvedSha: "main" },
    { expectedCurrentSha: next },
    { confirmation: "YES" },
  ])
    await assert.rejects(
      x.handle({ ...request, ...change }),
      /INVALID_SUPERVISOR_REQUEST/,
    );
  assert.deepEqual(x.started, []);
});

test("staging diagnostics do not invent digest failures without valid approval", async () => {
  const absent = setup();
  delete absent.files[manifest];
  const status = (await absent.handle({ op: "main_platform_staging_status" }))
    .response;
  assert.equal(status.ready, false);
  // An installed runtime without this marker predates the approved
  // missing-approval diagnostic policy. This is NOT signer attestation.
  assert.equal(status.stagingPolicyContract, "approval-gated-digests-v2");
  assert.ok(status.blockers.includes("PROTECTED_STAGING_APPROVAL_INVALID"));
  assert.ok(!status.blockers.includes("STAGING_RUNNER_ATTESTATION_FAILED"));
  assert.ok(!status.blockers.includes("STAGING_UNIT_ATTESTATION_FAILED"));
  assert.ok(!status.blockers.includes("STAGING_RUNNER_UNTRUSTED_OR_MISSING"));
  assert.ok(!status.blockers.includes("STAGING_UNIT_UNTRUSTED_OR_MISSING"));
  await assert.rejects(absent.handle(request), /SUPERVISOR_STAGING_NOT_READY/);
  assert.deepEqual(absent.started, []);
});

test("staging distinguishes a missing installed file from a real digest mismatch", async () => {
  const missing = setup();
  delete missing.files[root];
  let status = (await missing.handle({ op: "main_platform_staging_status" }))
    .response;
  assert.ok(status.blockers.includes("STAGING_RUNNER_UNTRUSTED_OR_MISSING"));
  assert.ok(!status.blockers.includes("STAGING_RUNNER_ATTESTATION_FAILED"));
  await assert.rejects(missing.handle(request), /SUPERVISOR_STAGING_NOT_READY/);
  const drift = setup();
  drift.files[root] += "# altered by unintended deploy\n";
  drift.files[unit] += "# altered unit\n";
  status = (await drift.handle({ op: "main_platform_staging_status" }))
    .response;
  assert.ok(status.blockers.includes("STAGING_RUNNER_ATTESTATION_FAILED"));
  assert.ok(status.blockers.includes("STAGING_UNIT_ATTESTATION_FAILED"));
  assert.ok(!status.blockers.includes("PROTECTED_STAGING_APPROVAL_INVALID"));
  await assert.rejects(drift.handle(request), /SUPERVISOR_STAGING_NOT_READY/);
  assert.deepEqual(drift.started, []);
});

test("staging fails closed on every privileged trust boundary", async () => {
  const mutations = [
    (x) => {
      delete x.files[manifest];
    },
    (x) => {
      x.overrides[manifest] = { mode: 0o100666 };
    },
    (x) => {
      x.overrides[root] = { uid: 1000 };
    },
    (x) => {
      x.files[root] += "echo unsafe\n";
    },
    (x) => {
      x.files[unit] += "ExecStartPre=/bin/sh\n";
    },
    (x) => {
      x.approval.backupVerified = false;
      x.files[manifest] = JSON.stringify(x.approval);
    },
    (x) => {
      x.approval.zeroAdditionalCostVerified = false;
      x.files[manifest] = JSON.stringify(x.approval);
    },
    (x) => {
      x.approval.command = "/bin/sh";
      x.files[manifest] = JSON.stringify(x.approval);
    },
    (x) => {
      x.links[stageLink] = "/home/kmjstage/releases/" + next + "/apps/platform";
    },
    (x) => {
      x.links[prodLink] = "/home/kmjprod/releases/unapproved";
    },
    (x) => {
      x.unitState("active");
    },
    (x) => {
      x.dropIns("/etc/systemd/system/override.conf");
    },
    (x) => {
      x.needReload("yes");
    },
    (x) => {
      x.needReload("");
    },
    (x) => {
      x.directoryOverrides["/usr/local/libexec"] = { mode: 0o40777 };
    },
    (x) => {
      x.directoryOverrides["/etc/kmj-codebridge"] = { uid: 1000 };
    },
    (x) => {
      x.directoryOverrides["/etc/systemd"] = { symlink: true };
    },
    (x) => {
      x.missingDirectories.add("/usr/local/libexec/kmj-codebridge");
    },
    (x) => {
      x.nginx("failed");
    },
    (x) => {
      x.socket(false);
    },
  ];
  for (const mutate of mutations) {
    const x = setup();
    mutate(x);
    assert.equal(
      (await x.handle({ op: "main_platform_staging_status" })).response.ready,
      false,
    );
    await assert.rejects(x.handle(request), /SUPERVISOR_STAGING_NOT_READY/);
    assert.deepEqual(x.started, []);
  }
});

test("post-ACK pointer drift prevents fixed unit from starting", async () => {
  const x = setup();
  const ack = await x.handle(request);
  x.links[stageLink] = "/home/kmjstage/releases/" + next + "/apps/platform";
  ack.afterSend();
  assert.deepEqual(x.started, []);
});

test("post-ACK runner replacement and stale systemd cache block start", async () => {
  for (const mutate of [
    (x) => {
      x.files[root] += "# changed after acknowledgement\n";
    },
    (x) => {
      x.needReload("yes");
    },
    (x) => {
      x.directoryOverrides["/usr/local/libexec"] = { mode: 0o40777 };
    },
  ]) {
    const x = setup();
    const ack = await x.handle(request);
    assert.equal(ack.response.accepted, true);
    mutate(x);
    ack.afterSend();
    assert.deepEqual(x.started, []);
  }
});

test("ambiguous systemctl output cannot authorize guarded staging", async () => {
  const normal =
    [
      "LoadState=loaded",
      "ActiveState=inactive",
      "FragmentPath=" + unit,
      "DropInPaths=",
      "NeedDaemonReload=no",
    ].join("\n") + "\n";
  const ambiguous = [
    "LoadState=not-found\n" + normal,
    normal + "LoadState=loaded\n",
    normal.replace("ActiveState=inactive\n", ""),
    normal + "ExecStart=/bin/sh\n",
    normal.replace("NeedDaemonReload=no\n", "NeedDaemonReload=no"),
    normal.replace("DropInPaths=\n", "DropInPaths\n"),
    normal + "\n",
    normal.replace("LoadState=loaded\n", "LoadState=loaded\r\n"),
    normal + "\0",
  ];
  for (const bad of ambiguous) {
    const x = setup();
    x.systemdOutput(bad);
    assert.equal(
      (await x.handle({ op: "main_platform_staging_status" })).response.ready,
      false,
    );
    await assert.rejects(x.handle(request), /SUPERVISOR_STAGING_NOT_READY/);
    assert.deepEqual(x.started, []);
  }
});

test("post-ACK simultaneous approval and production drift cannot start unit", async () => {
  const x = setup();
  const ack = await x.handle(request);
  x.approval.expectedProductionRelease = "platform-574e443a2c75";
  x.files[manifest] = JSON.stringify(x.approval);
  x.links[prodLink] = "/home/kmjprod/releases/platform-574e443a2c75";
  const fresh = (await x.handle({ op: "main_platform_staging_status" }))
    .response;
  assert.equal(fresh.ready, true);
  assert.equal(fresh.productionUnchanged, true);
  ack.afterSend();
  assert.deepEqual(x.started, []);
});

test("post-ACK same tuple approval replacement cannot start unit", async () => {
  const x = setup();
  const ack = await x.handle(request);
  x.files[manifest] = JSON.stringify(x.approval, null, 2);
  const fresh = (await x.handle({ op: "main_platform_staging_status" }))
    .response;
  assert.equal(fresh.ready, true);
  ack.afterSend();
  assert.deepEqual(x.started, []);
});

test("approval field types cannot be coerced into valid digests", async () => {
  for (const key of [
    "approvedSha",
    "expectedCurrentSha",
    "expectedProductionRelease",
    "runnerSha256",
    "unitSha256",
  ]) {
    const x = setup();
    x.approval[key] = [x.approval[key]];
    x.files[manifest] = JSON.stringify(x.approval);
    const status = (await x.handle({ op: "main_platform_staging_status" }))
      .response;
    assert.equal(status.ready, false);
    assert.ok(status.blockers.includes("PROTECTED_STAGING_APPROVAL_INVALID"));
    await assert.rejects(x.handle(request), /SUPERVISOR_STAGING_NOT_READY/);
    assert.deepEqual(x.started, []);
  }
});

test("staging attestation rejects ambiguous JSON and control characters", async () => {
  const edits = [
    (x) => {
      x.files[manifest] =
        '{"backupVerified":false,' + x.files[manifest].slice(1);
    },
    (x) => {
      x.files[manifest] =
        '{"\\u0062ackupVerified":false,' + x.files[manifest].slice(1);
    },
    (x) => {
      x.files[manifest] = x.files[manifest].replace(
        '"backupVerified":true',
        '"backupVerified":{"nested":true}',
      );
    },
    (x) => {
      x.files[manifest] += "{}";
    },
    (x) => {
      x.approval.approvedSha += "\n";
      x.files[manifest] = JSON.stringify(x.approval);
    },
    (x) => {
      x.approval.runnerSha256 += "\n";
      x.files[manifest] = JSON.stringify(x.approval);
    },
    (x) => {
      x.links[stageLink] += "\n";
    },
    (x) => {
      x.links[prodLink] += "\n";
    },
  ];
  for (const edit of edits) {
    const x = setup();
    edit(x);
    const status = (await x.handle({ op: "main_platform_staging_status" }))
      .response;
    assert.equal(status.ready, false);
    await assert.rejects(x.handle(request), /SUPERVISOR_STAGING_NOT_READY/);
    assert.deepEqual(x.started, []);
  }
});

test("staging attestation supports reordered fields and ordinary JSON whitespace", async () => {
  const x = setup();
  x.files[manifest] =
    " \n" +
    JSON.stringify(
      Object.fromEntries(Object.entries(x.approval).reverse()),
      null,
      2,
    ) +
    "\r\n";
  const status = (await x.handle({ op: "main_platform_staging_status" }))
    .response;
  assert.equal(status.ready, true);
  assert.deepEqual(x.started, []);
});
