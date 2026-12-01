import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";

const script = "scripts/windows/PROJECT-DESKTOP-UI.ps1";
const source = fs.readFileSync(script, "utf8");

function section(start, end) {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a);
  return source.slice(a, b);
}

test("native read-only capture never steals desktop focus", () => {
  const recovery = section(
    "function SelectApprovedWindow",
    "# The MCP agent/result transport",
  );
  assert.doesNotMatch(
    recovery,
    /SetForegroundWindow|ShowWindow|TargetWindow|SendInput|InvokePattern/,
  );
  assert.match(recovery, /VerifyApprovedHandle \$handle \$Path \$Session/);
  assert.match(recovery, /VerifyApprovedHandle \$selected.Handle \$Path/);
  assert.match(
    recovery,
    /Require \(\$matches.Count -eq 1\) 'DESKTOP_APPROVED_WINDOW_NOT_UNIQUE'/,
  );
  assert.match(recovery, /Require \(\$observed -le 200\)/);
});

test("every selected window validates owner SID, exact path and process lifetime", () => {
  const check = section(
    "function VerifyApprovedHandle",
    "function SelectApprovedWindow",
  );
  assert.match(check, /\$p.SessionId -eq \$Session -and \$p.Path -ieq \$Path/);
  assert.match(check, /GetWindowThreadProcessId\(\$Handle/);
  // PowerShell variables are case-insensitive. $PID is read-only.
  assert.doesNotMatch(check, /\$pid\b/i);
  assert.match(check, /\[uint32\]\$windowProcessId=0/);
  assert.match(check, /GetOwnerSid/);
  assert.match(
    check,
    /\$owner.Sid -ceq \[Security.Principal.WindowsIdentity\]::GetCurrent\(\).User.Value/,
  );
  assert.match(check, /IsWindowVisible\(\$Handle\)/);
  assert.match(check, /!.*IsIconic\(\$Handle\)/);
  assert.match(check, /StartTime.ToUniversalTime\(\).Ticks/);
});

test("capture rechecks the same exact window rather than foreground or another PID", () => {
  const capture = section("function CaptureEvidence", "\ntry {\n    Require");
  assert.match(capture, /PrintWindow\(\$Target.Handle/);
  assert.match(
    capture,
    /\$again=VerifyApprovedHandle \$Target.Handle \$Path \(AssertInteractive\)/,
  );
  assert.match(capture, /\$again.Handle -eq \$Target.Handle/);
  assert.match(capture, /\$again.Pid -eq \$Target.Pid/);
  assert.match(capture, /\$again.Started -eq \$Target.Started/);
  assert.doesNotMatch(capture, /GetForegroundWindow|ApprovedAppWindow/);
  assert.match(capture, /FileMode\]::CreateNew/);
});

test("background fallback is owner-opt-in and cannot enable Invoke actions", () => {
  const code = section("    if($Mode -eq 'Invoke'){", "    # Enumerate only");
  assert.match(code, /\$target=TargetWindow \$approved \$session/);
  assert.match(
    code,
    /if\(!\$RecoverForeground -or \$reason -notin @\('DESKTOP_APPROVED_WINDOW_NOT_UNIQUE','DESKTOP_WINDOW_NOT_VISIBLE'\)\)\{throw\}/,
  );
  assert.match(code, /\$target=SelectApprovedWindow \$approved \$session/);
  assert.match(
    source,
    /Require \(!\$RecoverForeground -or \(\$Mode -in @\('Inspect','Capture'\)\)\) 'DESKTOP_FOCUS_SCOPE'/,
  );
  assert.match(source, /\$again=TargetWindow \$approved \(AssertInteractive\)/);
  assert.doesNotMatch(source, /SendKeys|SendInput|mouse_event|keybd_event/i);
});

test(
  "Windows PowerShell parser accepts the fixed native helper",
  { skip: process.platform !== "win32" },
  () => {
    const command = [
      "$tokens=$null",
      "$errors=$null",
      "[System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path -LiteralPath 'scripts/windows/PROJECT-DESKTOP-UI.ps1').Path,[ref]$tokens,[ref]$errors)|Out-Null",
      "if($errors.Count -ne 0){exit 1}",
    ].join(";");
    const run = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", command],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(run.status, 0, String(run.stdout) + "\n" + String(run.stderr));
  },
);
