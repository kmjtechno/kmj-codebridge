import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const source = fs.readFileSync(
  new URL(
    "../scripts/windows/ONE-CLICK-WINDOWS-SUPERVISOR.ps1",
    import.meta.url,
  ),
  "utf8",
);

test("universal legacy recovery binds exact owner/task without P520 identifiers", () => {
  assert.match(source, /ONE_APPROVED_OWNER_TASK_REQUIRED/);
  assert.match(source, /TASK_NAMESPACE_COLLISION/);
  assert.match(source, /TASK_OWNER_MISMATCH/);
  assert.match(source, /TOKEN_ACL_UNSAFE/);
  assert.match(source, /HasLogon/);
  assert.match(source, /TASK_ROLLBACK/);
  assert.doesNotMatch(source, /DESKTOP-5FVJMET|P520|P720/);
  assert.doesNotMatch(source, /icacls\.exe|git\s+reset|Remove-ScheduledTask/);
});

test(
  "Windows PowerShell 5.1 accepts universal recovery syntax",
  {
    skip: process.platform !== "win32",
  },
  () => {
    const filename = path.resolve(
      "scripts/windows/ONE-CLICK-WINDOWS-SUPERVISOR.ps1",
    );
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$t=$null;$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('" +
          filename.replace(/'/g, "''") +
          "',[ref]$t,[ref]$e);if($e.Count -gt 0){exit 1}",
      ],
      { encoding: "utf8", timeout: 30000, windowsHide: true },
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
  },
);

test("a busy Windows owner task is never stopped by universal recovery", () => {
  assert.match(source, /ACTIVE_SUPERVISOR_REQUIRES_IDLE_HANDOFF/);
  assert.match(source, /\$fresh\.State -eq 'Running'/);
  assert.match(source, /ACTIVE_SUPERVISOR_ROLLBACK_REQUIRES_REVIEW/);
  assert.doesNotMatch(source, /\bStop-ScheduledTask\b/);
  assert.match(source, /TASK_ROLLBACK=RESTORED/);
});
