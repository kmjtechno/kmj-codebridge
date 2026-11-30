import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const sourcePath = path.resolve(
  "scripts/windows/P520-AGENT-PROCESS-IDENTITY-READBACK.ps1",
);
const source = fs.readFileSync(sourcePath, "utf8");
const enrollment = fs.readFileSync(
  "scripts/windows/ENABLE-CALIBRATION-STUDIO-DEVELOPMENT.ps1",
  "utf8",
);

test("P520 probe matches owner-private Studio Supervisor and interactive agent", () => {
  assert.match(source, /\[CmdletBinding\(\)\]\s*param\(\)/);
  assert.match(source, /DESKTOP-5FVJMET/);
  assert.match(source, /kmj-kmj-calibration-studio-desktop-5fvjmet/);
  assert.match(source, /studio-supervisor[.]json/);
  assert.match(source, /studio-supervisor[.]token/);
  assert.match(source, /KMJ-CodeBridge\\private\\devices\\/);
  assert.match(source, /kmj-codebridge-supervisor-p520-studio/);
  assert.match(source, /AGENT_RESTART_SCOPE_UNEXPECTED/);
  assert.match(source, /P520_AGENT_TASK=NOT_REQUIRED_OWNER_SCOPE/);
  assert.match(source, /P520_AGENT_PROCESS_IDENTITY=CORRELATED_READ_ONLY/);
  assert.match(source, /P520_SIGNED_RUNTIME=NOT_ATTESTED/);
  assert.match(source, /P520_RESTART_AUTHORIZATION=NOT_GRANTED/);
  assert.match(source, /P520_AUTOMATIC_UPDATE=NOT_ACTIVATED/);
  assert.match(enrollment, /studio-supervisor[.]json/);
  assert.match(enrollment, /Owner-scoped native supervisor/);
  assert.match(enrollment, /no elevated service, restart task or other/);
});

test("P520 Studio probe checks independent native process, SID and protected ACL", () => {
  for (const required of [
    "Get-CimInstance Win32_Process",
    "GetOwnerSid",
    "AGENT_PROCESS_OWNER_MISMATCH",
    "AGENT_PROCESS_REPLACED",
    "AGENT_CONFIG_ACL_UNPROTECTED",
    "AGENT_CONFIG_OWNER_UNTRUSTED",
    "AGENT_CONFIG_ACL_WIDE",
    "AGENT_ENROLLMENT_SCOPE_MISMATCH",
    "AGENT_CONFIG_PATH_MISMATCH",
    "AGENT_PROCESS_IDENTITY_NOT_UNIQUE",
    "AGENT_REPARSE_POINT",
    "AGENT_SUPERVISOR_CONFIG_INVALID",
  ]) {
    assert.ok(source.includes(required), required);
  }
  assert.doesNotMatch(
    source,
    /\b(?:Start|Stop|Set|Register|Unregister|Disable|Enable)-ScheduledTask\b|\b(?:Start|Stop)-Process\b|\b(?:Remove|Move|Copy|New|Set)-Item\b|\bInvoke-Expression\b|\bStart-Job\b/i,
  );
  assert.doesNotMatch(
    source,
    /Get-ScheduledTask|Restart-Computer|Stop-Service/,
  );
  assert.doesNotMatch(source, /Write-(?:Output|Host)\s+\$\w+/);
  assert.doesNotMatch(
    source,
    /\b(?:Invoke-WebRequest|Invoke-RestMethod|curl|wget|ssh|scp|gh)\b/i,
  );
});

test(
  "P520 Studio readback source parses on native Windows PowerShell without running",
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
      "PowerShell AST parser rejected P520 Studio identity readback",
    );
  },
);
