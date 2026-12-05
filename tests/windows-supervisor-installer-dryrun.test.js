import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const installer = path.resolve(
  "scripts/windows/install-windows-supervisor.ps1",
);
const source = fs.readFileSync(installer, "utf8");

test("legacy installer dry-run screens partial enrollment without changing apply gates", () => {
  assert.match(source, /function Get-DryRunCollisionReason/);
  assert.match(
    source,
    /if \(-not \$Apply\) \{\s*\$collision = Get-DryRunCollisionReason/,
  );
  assert.match(source, /SUPERVISOR_INSTALL_APPLY=NOT_AUTHORIZED/);
  assert.match(source, /SUPERVISOR_INSTALL_APPLY=REQUIRES_SEPARATE_REVIEW/);
  assert.doesNotMatch(source, /Re-run with -Apply to make these changes/);
  assert.match(
    source,
    /Assert-NoSupervisorTaskCollision -Tasks @\(Get-ScheduledTask -ErrorAction Stop\)/,
  );
  assert.match(
    source,
    /TOKEN_ALREADY_EXISTS: refusing to modify an existing token ACL/,
  );
  assert.match(source, /Register-ScheduledTask -TaskName \$TaskName -TaskPath/);
});

function quotePs(value) {
  return "'" + value.replaceAll("'", "''") + "'";
}

function runDisposableDryRun(
  t,
  { token = false, proposed = false, bound = false, taskMock = "" },
  blocked = false,
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-sup-dryrun-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runtime = path.join(root, "runtime");
  fs.mkdirSync(path.join(runtime, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(runtime, "src", "cli.js"),
    "// synthetic unused fixture\n",
  );
  const tokenPath = path.join(root, "synthetic.token");
  const configPath = path.join(root, "supervisor.json");
  const agentPath = path.join(root, "agent.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      pipeName: "kmj-codebridge-supervisor-fixture",
      tokenFile: tokenPath,
    }),
  );
  fs.writeFileSync(
    agentPath,
    JSON.stringify({
      id: "synthetic-fixture-only",
      ...(bound ? { supervisorPipe: "fixture-existing-binding" } : {}),
    }),
  );
  if (token) fs.writeFileSync(tokenPath, "synthetic-non-secret-token");
  if (proposed) fs.writeFileSync(agentPath + ".proposed", "{}");

  // Override only the Task Scheduler READ command in the disposable test
  // process. The installer is always invoked without -Apply.
  const harness = path.join(root, "inspect.ps1");
  fs.writeFileSync(
    harness,
    [
      "$ErrorActionPreference = 'Stop'",
      "function Get-ScheduledTask {",
      "  [CmdletBinding()] param()",
      "  " + taskMock,
      "}",
      "& " +
        quotePs(installer) +
        " -SupervisorConfig " +
        quotePs(configPath) +
        " -AgentConfig " +
        quotePs(agentPath) +
        " -RuntimeDir " +
        quotePs(runtime) +
        " -BackupRoot " +
        quotePs(path.join(root, "unused-backup-root")) +
        " -ServiceAccount 'synthetic-fixture-owner'",
    ].join("\n"),
  );
  const result = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "RemoteSigned",
      "-File",
      harness,
    ],
    { encoding: "utf8", timeout: 20000, windowsHide: true },
  );
  assert.equal(result.status, blocked ? 1 : 0, result.stdout + result.stderr);
  if (blocked) {
    assert.match(result.stderr, /SUPERVISOR_INSTALL_DRY_RUN_HOLD/);
    assert.doesNotMatch(
      result.stderr,
      /synthetic\.token|synthetic-fixture-owner/,
    );
  } else {
    assert.equal(result.stderr.trim(), "", result.stderr);
  }
  return result.stdout;
}

test(
  "legacy installer dry-run refuses token, proposed config and bound agent without leaking them",
  { skip: process.platform !== "win32" },
  (t) => {
    for (const [name, opts, blocker] of [
      ["token", { token: true }, "TOKEN_ALREADY_EXISTS"],
      ["proposed", { proposed: true }, "PROPOSED_AGENT_CONFIG_EXISTS"],
      ["agent binding", { bound: true }, "AGENT_SUPERVISOR_ALREADY_CONFIGURED"],
    ]) {
      const output = runDisposableDryRun(t, opts, true);
      assert.match(output, /SUPERVISOR_INSTALL_DRY_RUN=HOLD/, name);
      assert.ok(output.includes("SUPERVISOR_INSTALL_BLOCKER=" + blocker), name);
      assert.match(output, /SUPERVISOR_INSTALL_APPLY=NOT_AUTHORIZED/, name);
      assert.doesNotMatch(
        output,
        /Re-run with -Apply|synthetic.token|synthetic-fixture-owner/,
        name,
      );
    }
  },
);

test(
  "legacy installer dry-run rejects cross-namespace task collision and denied enumeration",
  { skip: process.platform !== "win32" },
  (t) => {
    const collision = runDisposableDryRun(
      t,
      {
        taskMock:
          "[pscustomobject]@{ TaskName = 'KMJ-CodeBridge-Supervisor'; TaskPath = '\\Other\\' }",
      },
      true,
    );
    assert.match(collision, /SUPERVISOR_INSTALL_BLOCKER=TASK_ALREADY_EXISTS/);
    assert.match(collision, /SUPERVISOR_INSTALL_APPLY=NOT_AUTHORIZED/);

    const denied = runDisposableDryRun(
      t,
      { taskMock: "throw 'synthetic-denied-task-namespace'" },
      true,
    );
    assert.match(
      denied,
      /SUPERVISOR_INSTALL_BLOCKER=TASK_INVENTORY_UNVERIFIED/,
    );
    assert.doesNotMatch(denied, /synthetic-denied-task-namespace/);
  },
);

test(
  "legacy installer clean disposable dry-run remains preview only, never installation approval",
  { skip: process.platform !== "win32" },
  (t) => {
    const output = runDisposableDryRun(t, { taskMock: "return" });
    assert.match(output, /SUPERVISOR_INSTALL_DRY_RUN=NO_KNOWN_COLLISION/);
    assert.match(output, /SUPERVISOR_INSTALL_APPLY=REQUIRES_SEPARATE_REVIEW/);
    assert.doesNotMatch(
      output,
      /Prepared\. Task|registered DISABLED|SUPERVISOR_INSTALL_APPLY=AUTHORIZED/,
    );
  },
);
