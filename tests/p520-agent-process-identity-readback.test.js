import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const sourcePath = path.resolve(
  "scripts/windows/P520-AGENT-PROCESS-IDENTITY-READBACK.ps1",
);
const source = fs.readFileSync(sourcePath, "utf8");

test("P520 agent identity probe is strictly read-only and emits no sensitive process data", () => {
  assert.match(source, /\[CmdletBinding\(\)\]\s*param\(\)/);
  assert.match(source, /DESKTOP-5FVJMET/);
  assert.match(source, /P520_AGENT_PROCESS_IDENTITY=CORRELATED_READ_ONLY/);
  assert.match(source, /P520_SIGNED_RUNTIME=NOT_ATTESTED/);
  assert.match(source, /P520_RESTART_AUTHORIZATION=NOT_GRANTED/);
  assert.match(source, /P520_AUTOMATIC_UPDATE=NOT_ACTIVATED/);
  assert.match(source, /Ordinary \$taskExe \$false 268435456/);
  assert.match(source, /Ordinary \$entry \$false 4194304/);
  for (const required of [
    "Get-ScheduledTask",
    "Get-CimInstance Win32_Process",
    "GetOwnerSid",
    "AGENT_PROCESS_OWNER_MISMATCH",
    "AGENT_PROCESS_REPLACED",
    "AGENT_TASK_ACTION_MISMATCH",
    "AGENT_TASK_WORKDIR_MISMATCH",
    "AGENT_RESTART_TASK_NOT_CONFIGURED",
    "AGENT_CONFIG_ACL_UNPROTECTED",
    "AGENT_RUNTIME_REVISION_INVALID",
    "AGENT_PROCESS_IDENTITY_NOT_UNIQUE",
    "AGENT_ENROLLMENT_PROCESS_AMBIGUOUS",
    "AGENT_REPARSE_POINT",
  ]) {
    assert.ok(source.includes(required), required);
  }
  assert.doesNotMatch(
    source,
    /\b(?:Start|Stop|Set|Register|Unregister|Disable|Enable)-ScheduledTask\b|\b(?:Start|Stop)-Process\b|\b(?:Remove|Move|Copy|New|Set)-Item\b|\bInvoke-Expression\b|\bStart-Job\b/i,
  );
  assert.doesNotMatch(source, /Write-(?:Output|Host)\s+\$\w+/);
  assert.doesNotMatch(
    source,
    /\b(?:Invoke-WebRequest|Invoke-RestMethod|curl|wget|ssh|scp|gh)\b/i,
  );
});

test(
  "P520 identity source parses on native Windows PowerShell without running",
  { skip: process.platform !== "win32" },
  () => {
    const quotedPath = sourcePath.replaceAll("'", "''");
    const code = [
      "$tokens=$null",
      "$errors=$null",
      "[System.Management.Automation.Language.Parser]::ParseFile('" +
        quotedPath +
        "',[ref]$tokens,[ref]$errors)|Out-Null",
      "if ($errors.Count -ne 0) { exit 2 }",
    ].join("; ");
    const parsed = spawnSync(
      "powershell.exe",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", code],
      { encoding: "utf8", timeout: 20000, windowsHide: true },
    );
    assert.equal(
      parsed.status,
      0,
      "PowerShell AST parser rejected identity probe",
    );
  },
);
