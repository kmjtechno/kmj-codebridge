import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(
  here,
  "../scripts/windows/P520-LIVE-TASK-CUSTODY-READONLY.ps1",
);
const script = fs.readFileSync(source, "utf8");

test("P520 live Task Scheduler inventory is strictly read-only", () => {
  assert.match(script, /param\(\[switch\]\$SelfTest\)/);
  assert.match(script, /Get-ScheduledTask -ErrorAction Stop/);
  assert.match(script, /TASK_NAMESPACE_AMBIGUOUS/);
  assert.match(script, /TASK_NOT_OBSERVED_UNATTESTED/);
  assert.match(script, /'P520_TASK_INVENTORY' 'OBSERVED_NOT_ATTESTED'/);
  assert.doesNotMatch(script, /'P520_TASK_INVENTORY' 'COMPLETE_READ_ONLY'/);
  assert.match(script, /TASK_INVENTORY_TOO_LARGE/);
  assert.match(script, /INVENTORY_NOT_VERIFIED/);
  assert.doesNotMatch(
    script,
    /\b(?:Register|Unregister|Enable|Disable|Start|Stop|Set)-ScheduledTask\b|\b(?:Remove|Move|Copy|Set|New)-Item\b|\bSet-(?:Content|Acl)\b|\b(?:schtasks|sc|icacls|net|vssadmin)\.exe\b/i,
  );
  assert.doesNotMatch(script, /\[switch\]\$Apply\b/);
});

test("P520 task custody requires the pinned Lenovo model before live inventory", () => {
  assert.match(script, /function Test-P520Hardware/);
  assert.match(
    script,
    /Get-CimInstance Win32_ComputerSystem -ErrorAction Stop/,
  );
  assert.match(script, /Test-P520Hardware \$pc/);
  assert.match(script, /WRONG_HARDWARE/);
  assert.match(script, /30BFS1JG13/);
});

test("P520 live task policy never confuses task observation with signing or repair eligibility", () => {
  assert.match(script, /DISABLED_OWNER_CANDIDATE_UNATTESTED/);
  assert.match(script, /RUNNING_OWNER_CANDIDATE_UNATTESTED/);
  assert.match(script, /'P520_TASK_SD' 'NOT_ATTESTED'/);
  assert.match(script, /'P520_SIGNED_RUNTIME' 'NOT_ATTESTED'/);
  assert.match(script, /'P520_PROCESS_IDENTITY' 'NOT_ATTESTED'/);
  assert.match(script, /'P520_RESTORE_ELIGIBLE' 'FALSE'/);
  assert.match(script, /'P520_AGENT_MUTATION' 'NONE'/);
  assert.doesNotMatch(script, /'P520_RESTORE_ELIGIBLE' 'TRUE'/);
  assert.doesNotMatch(script, /'P520_AGENT_MUTATION' 'EXECUTED'/);
  assert.match(script, /TASK_ACTION_BINDING_DIFFERENT/);
  assert.match(script, /TASK_OWNER_DIFFERENT/);
  assert.match(script, /TASK_PRIVILEGE_NOT_LIMITED/);
  // An S4U boot preimage is not interchangeable with a limited interactive
  // owner-logon task, even when its CLI path and owner SID match.
  assert.match(script, /TASK_S4U_REQUIRES_SEPARATE_REVIEW/);
  assert.match(script, /TASK_TRIGGER_OWNER_DIFFERENT/);
  assert.match(script, /TASK_EXECUTABLE_UNTRUSTED/);
});

test(
  "P520 live task inventory offline negative fixtures (Windows PowerShell)",
  { skip: os.platform() !== "win32" },
  () => {
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "RemoteSigned",
        "-File",
        source,
        "-SelfTest",
      ],
      { encoding: "utf8", timeout: 15000, windowsHide: true },
    );
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /P520_LIVE_TASK_SELFTEST=PASS/);
  },
);
