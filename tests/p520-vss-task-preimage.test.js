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
  "../scripts/windows/P520-VSS-TASK-PREIMAGE-READONLY.ps1",
);
const script = fs.readFileSync(source, "utf8");

test("P520 VSS preimage inventory is source-level read-only and fail closed", () => {
  assert.match(script, /param\(\[switch\]\$SelfTest\)/);
  assert.match(script, /\[System\.IO\.File\]::Open\(/);
  assert.match(script, /System\.IO\.FileAccess\]::Read/);
  assert.match(script, /XmlReaderSettings/);
  assert.match(script, /DtdProcessing\]::Prohibit/);
  assert.match(script, /\$settings\.XmlResolver = \$null/);
  assert.match(script, /INTERACTIVE_OWNER_CANDIDATE_UNATTESTED/);
  assert.match(script, /'P520_RUNTIME_SIGNATURE' 'NOT_VERIFIED'/);
  assert.match(script, /'P520_RESTORE_ELIGIBLE' 'FALSE'/);
  assert.match(script, /'P520_AGENT_MUTATION' 'NONE'/);
  assert.doesNotMatch(
    script,
    /\b(?:Register|Unregister|Enable|Disable|Start|Stop)-ScheduledTask\b|\b(?:Remove|Move|Copy|Set|New)-Item\b|\bSet-(?:Content|Acl)\b|\bVSSADMIN\b|\bDISKSHADOW\b/i,
  );
  assert.doesNotMatch(script, /\[switch\]\$Apply\b/);
});

test("P520 VSS inventory never reports snapshot XML as signed", () => {
  assert.match(script, /'INTERACTIVE_OWNER_CANDIDATE_UNATTESTED'/);
  assert.match(script, /'P520_RUNTIME_SIGNATURE' 'NOT_VERIFIED'/);
  assert.doesNotMatch(script, /'P520_RUNTIME_SIGNATURE' 'PASS'/);
  assert.doesNotMatch(script, /'P520_RESTORE_ELIGIBLE' 'TRUE'/);
});

test("P520 VSS policy reporting permits only owner-bound limited S4U and interactive candidates", () => {
  assert.match(script, /S4U_OWNER_CANDIDATE_UNATTESTED/);
  assert.match(script, /INTERACTIVE_OWNER_CANDIDATE_UNATTESTED/);
  assert.match(script, /'S4U', 'InteractiveToken'/);
  assert.match(script, /PRINCIPAL_LOGON_UNRECOGNIZED/);
  assert.match(script, /PRINCIPAL_RUNLEVEL_NOT_LIMITED/);
  assert.match(script, /PRINCIPAL_OWNER_DIFFERENT/);
  assert.match(script, /S4U_TRIGGER_POLICY_DIFFERENT/);
  assert.match(script, /INTERACTIVE_TRIGGER_POLICY_DIFFERENT/);
  assert.match(script, /INTERACTIVE_TRIGGER_OWNER_DIFFERENT/);
  assert.match(script, /TASK_NOT_DISABLED/);
  assert.match(script, /Exact-ScalarFields/);
  assert.match(script, /ACTION_FIELDS_DIFFERENT/);
  assert.match(script, /PRINCIPAL_FIELDS_DIFFERENT/);
  assert.match(script, /ACTION_CONTEXT_DIFFERENT/);
  assert.match(script, /PRINCIPAL_ID_DIFFERENT/);
  assert.match(script, /Classify-TaskXml \$wrongContext/);
  assert.match(script, /Classify-TaskXml \$validContext/);
  assert.match(script, /Classify-TaskXml \$validS4U/);
  assert.match(script, /Classify-TaskXml \$validInteractive/);
  assert.doesNotMatch(script, /'P520_RESTORE_ELIGIBLE' 'TRUE'/);
});

test(
  "P520 VSS snapshot-device allowlist self-test (Windows PowerShell)",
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
    assert.match(result.stdout, /P520_VSS_SELFTEST=PASS/);
  },
);
