import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { agentSchema } from "../src/config.js";

const SCRIPT = "scripts/production/owner_enable_dev_autopilot.py";
const script = fs.readFileSync(SCRIPT, "utf8");

function py(body) {
  const code = `
import importlib.util, json
spec = importlib.util.spec_from_file_location("r", ${JSON.stringify(SCRIPT)})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
${body}`;
  const r = spawnSync("python3", ["-I", "-B", "-c", code], {
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split("\n").pop());
}

const BASE = {
  gateway: "https://kmjtechno.com",
  token: "t".repeat(48),
  id: "kmj-codebridge-elite",
  tenant: "t1",
  stateDir: "/var/lib/kmj-codebridge-dev",
  pollMs: 100,
  projects: [
    {
      id: "kmj-codebridge",
      root: "/srv/kmj-codebridge-dev/kmj-codebridge",
      writable: true,
      gates: {},
      commandPresets: ["node-standard"],
    },
  ],
  license: { mode: "free" },
};

function enable(cfg, enableGate = false) {
  return py(`
try:
    n, c = m.enable(json.loads(${JSON.stringify(JSON.stringify(cfg))}), enable_gate=${enableGate ? "True" : "False"})
    print(json.dumps({"cfg": n, "changed": c}))
except ValueError as e:
    print(json.dumps({"err": e.args[0]}))`);
}

test("enabled config parses against the real agent schema and adds only the bounded loops", () => {
  const r = enable(BASE);
  assert.equal(r.changed, true);
  assert.ok(agentSchema.safeParse(r.cfg).success);
  const p = r.cfg.projects[0];
  assert.deepEqual(Object.keys(p.gates).sort(), ["fast_check", "format_src"]);
  assert.equal(p.autopilotCiWatch.publicReadOnly, true);
  assert.equal(p.autopilotCiWatch.intervalSeconds, 900);
  assert.equal(p.autopilotRepairWorker.recipes.format.fixGate, "format_src");
  assert.deepEqual(p.autopilotRepairWorker.recipes.format.paths, [
    "src/",
    "scripts/",
    "tests/",
    "plugin/",
    "docs/",
    "README.md",
  ]);
  for (const k of [
    "autopilotCodingWorker",
    "autopilotLocalWorker",
    "autopilotGateWorker",
  ])
    assert.equal(p[k], undefined, k);
  assert.equal(r.cfg.token, BASE.token, "credentials untouched");
});

test("is idempotent and refuses conflicting or unsafe existing config", () => {
  const once = enable(BASE).cfg;
  assert.equal(enable(once).changed, false);
  const conflict = structuredClone(BASE);
  conflict.projects[0].gates.fast_check = { command: "rm", args: ["-rf", "/"] };
  assert.match(enable(conflict).err, /^GATE_CONFLICT:fast_check/);
  const ro = structuredClone(BASE);
  ro.projects[0].writable = false;
  assert.equal(enable(ro).err, "PROJECT_NOT_WRITABLE");
  const coding = structuredClone(BASE);
  coding.projects[0].autopilotCodingWorker = { enabled: true };
  assert.match(enable(coding).err, /^CONFLICT|UNEXPECTED_WORKER/);
});

test("exact opt-in only enrolls existing non-writing fast_check and keeps owner controls", () => {
  const r = enable(BASE, true);
  assert.equal(r.changed, true);
  assert.ok(agentSchema.safeParse(r.cfg).success);
  const p = r.cfg.projects[0];
  assert.deepEqual(p.autopilotGateWorker, {
    enabled: true,
    gates: ["fast_check"],
    isolatedWorktree: false,
  });
  assert.equal(
    p.gates.fast_check.command,
    p.root + "/node_modules/.bin/prettier",
  );
  assert.equal(p.gates.fast_check.args[0], "--check");
  assert.equal(p.gates.format_src.args[0], "--write");
  assert.equal(p.autopilotCiWatch.publicReadOnly, true);
  assert.equal(p.autopilotCodingWorker, undefined);
  assert.equal(p.autopilotLocalWorker, undefined);
  assert.equal(r.cfg.token, BASE.token, "credentials untouched");
  assert.equal(enable(r.cfg, true).changed, false);
  assert.equal(enable(r.cfg).err, "UNEXPECTED_WORKER:autopilotGateWorker");
});

test("gate opt-in rejects conflicting scope, destructive gates and autonomous inference", () => {
  for (const disallowed of [
    { enabled: true, gates: ["format_src"], isolatedWorktree: false },
    { enabled: true, gates: ["fast_check"], isolatedWorktree: true },
    {
      enabled: true,
      gates: ["fast_check", "format_src"],
      isolatedWorktree: false,
    },
    { enabled: false, gates: ["fast_check"], isolatedWorktree: false },
  ]) {
    const cfg = structuredClone(BASE);
    cfg.projects[0].autopilotGateWorker = disallowed;
    assert.equal(enable(cfg, true).err, "GATE_WORKER_CONFLICT");
  }
  const modified = structuredClone(BASE);
  modified.projects[0].gates.fast_check = {
    command: "/usr/bin/sh",
    args: ["-c", "rm -rf /"],
  };
  assert.equal(enable(modified, true).err, "GATE_CONFLICT:fast_check");
  const coding = structuredClone(BASE);
  coding.projects[0].autopilotCodingWorker = { enabled: true };
  assert.equal(
    enable(coding, true).err,
    "UNEXPECTED_WORKER:autopilotCodingWorker",
  );
  const local = structuredClone(BASE);
  local.projects[0].autopilotLocalWorker = { enabled: true };
  assert.equal(
    enable(local, true).err,
    "UNEXPECTED_WORKER:autopilotLocalWorker",
  );
});

test("gate enrollment requires separate explicit owner confirmation, and remains dry-run first", () => {
  assert.match(script, /--enable-fast-check-gate/);
  assert.match(script, /--confirm-enable-reviewed-fast-check-gate/);
  assert.match(script, /apply and enable_gate and not gate_confirmed/);
  assert.match(script, /GATE_WORKER_EXECUTION=NOT_CLAIMED/);
  assert.match(script, /RESULT=DRY_RUN_UNCHANGED/);
});

test("schema admits only explicit bounded existing-lane opt-in with isolated worktree", () => {
  const config = structuredClone(BASE);
  config.projects[0].gates.fast_check = {
    command: config.projects[0].root + "/node_modules/.bin/prettier",
    args: ["--check", "src"],
    timeoutMs: 120000,
    autopilotExistingLaneSafe: true,
  };
  config.projects[0].autopilotGateWorker = {
    enabled: true,
    gates: ["fast_check"],
    isolatedWorktree: true,
    existingLaneReuse: {
      laneIds: ["one-pass-main-bd4b8fa5"],
      gates: ["fast_check"],
    },
  };
  assert.ok(agentSchema.safeParse(config).success);
  const noOwnerGateAttestation = structuredClone(config);
  delete noOwnerGateAttestation.projects[0].gates.fast_check
    .autopilotExistingLaneSafe;
  assert.equal(agentSchema.safeParse(noOwnerGateAttestation).success, false);
  const modifyingGate = structuredClone(config);
  modifyingGate.projects[0].autopilotGateWorker.existingLaneReuse.gates = [
    "format_src",
  ];
  assert.equal(agentSchema.safeParse(modifyingGate).success, false);
  const unlistedGate = structuredClone(config);
  unlistedGate.projects[0].autopilotGateWorker.gates = ["other_gate"];
  assert.equal(agentSchema.safeParse(unlistedGate).success, false);
  const rootMode = structuredClone(config);
  rootMode.projects[0].autopilotGateWorker.isolatedWorktree = false;
  assert.equal(agentSchema.safeParse(rootMode).success, false);
  const arbitraryPath = structuredClone(config);
  arbitraryPath.projects[0].autopilotGateWorker.existingLaneReuse.laneIds = [
    "../other-project",
  ];
  assert.equal(agentSchema.safeParse(arbitraryPath).success, false);
  const wideScope = structuredClone(config);
  wideScope.projects[0].autopilotGateWorker.existingLaneReuse.laneIds =
    Array.from({ length: 9 }, (_, i) => "lane_" + i);
  assert.equal(agentSchema.safeParse(wideScope).success, false);
  assert.equal(config.token, BASE.token);
});

test("the sync timer only fast-forwards a clean main checkout as the unprivileged user", () => {
  const r = py(
    `s,t = m.sync_units("/srv/x/y"); print(json.dumps({"s": s, "t": t}))`,
  );
  assert.match(r.s, /User=kmjdev/);
  assert.match(r.s, /ExecCondition=.*rev-parse --abbrev-ref HEAD.*= main/);
  assert.match(r.s, /status --porcelain/);
  assert.match(r.s, /merge --ff-only/);
  assert.doesNotMatch(r.s, /--force|git -C \S+ (reset|checkout|clean|stash)/);
  assert.match(r.s, /NoNewPrivileges=true/);
  assert.match(r.s, /ReadWritePaths=\/srv\/x\/y/);
  assert.match(r.t, /OnUnitActiveSec=5min/);
});

test("script is dry-run by default, host-pinned and installs no model or network service", () => {
  assert.match(script, /--confirm-restart-dev-agent/);
  assert.match(script, /RESULT=DRY_RUN_UNCHANGED/);
  assert.match(script, /\.lower\(\) != "kmj-elite"/);
  assert.match(script, /geteuid/);
  assert.doesNotMatch(
    script,
    /curl|wget|pip |apt |ollama|localProcessingApproved/,
  );
});
