import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const source = fs.readFileSync(
  "scripts/windows/PROJECT-DESKTOP-UI.ps1",
  "utf8",
);

test("non-Studio foreground is recoverable only with opt-in read-only profile", () => {
  assert.match(
    source,
    /if\(\!\$RecoverForeground -or \$reason -notin @\('[^']*','[^']*','DESKTOP_FOREGROUND_NOT_APPROVED_TARGET'\)\)\{throw\}/,
  );
  assert.match(
    source,
    /Require \(\!\$RecoverForeground -or \(\$Mode -in @\('Inspect','Capture'\)\)\) 'DESKTOP_FOCUS_SCOPE'/,
  );
  assert.match(source, /if\(\$Mode -eq 'Invoke'\)\{\s*\$target=TargetWindow/);
  assert.match(source, /\$target=FocusApprovedWindow \$approved \$session/);
  assert.match(
    source,
    /Require \(\$matches.Count -eq 1\) 'DESKTOP_FOCUS_TARGET_NOT_UNIQUE'/,
  );
  assert.match(
    source,
    /\$owner.Sid -cne \[Security.Principal.WindowsIdentity\]::GetCurrent\(\).User.Value/,
  );
  assert.match(
    source,
    /Require \(\$verified.Handle -eq \$selected.Handle -and \$verified.Pid -eq \$selected.Pid -and \$verified.Started -eq \$selected.Started\) 'DESKTOP_FOCUS_IDENTITY_CHANGED'/,
  );
});

test("default no-recovery path cannot focus arbitrary desktop windows", () => {
  assert.match(source, /if\(\!\$RecoverForeground -or \$reason -notin/);
  assert.match(
    source,
    /\[Parameter\(Mandatory\)\]\[ValidateSet\('Inspect','Invoke','Capture'\)\]\[string\]\$Mode/,
  );
  assert.doesNotMatch(source, /SendKeys|SendInput|mouse_event|keybd_event/i);
});
