import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const file = path.join(
  import.meta.dirname,
  "..",
  "scripts",
  "windows",
  "PROJECT-DESKTOP-UI.ps1",
);
const source = fs.readFileSync(file, "utf8");

test("read-only desktop inspection requires a unique owner-session executable window", () => {
  assert.match(source, /function ApprovedAppWindow\(/);
  assert.match(source, /\$candidates\.Count -eq 1/);
  assert.match(source, /\$_.SessionId -eq \$Session/);
  assert.match(source, /\$_.Path -ieq \$Path/);
  assert.match(source, /GetOwnerSid/);
  assert.match(source, /MainWindowHandle/);
  assert.match(source, /IsWindowVisible/);
  assert.match(source, /IsIconic/);
  assert.match(source, /if\(\$Mode -eq 'Invoke'\)\{/);
  assert.match(source, /\$target=TargetWindow \$approved \$session/);
});

test("capture retains no-input and private local-only evidence boundaries", () => {
  assert.match(
    source,
    /\$again=VerifyApprovedHandle \$Target.Handle \$Path \(AssertInteractive\)/,
  );
  assert.match(source, /\$again.Handle -eq \$Target.Handle/);
  assert.match(source, /\$again.Pid -eq \$Target.Pid/);
  assert.match(source, /\$again.Started -eq \$Target.Started/);
  assert.match(source, /DESKTOP_CAPTURE=LOCAL_PNG_ONLY/);
  assert.match(source, /DESKTOP_SCREENSHOT_TRANSFER=NOT_ATTEMPTED/);
  assert.match(source, /DESKTOP_EVIDENCE_RETENTION_LIMIT/);
  assert.doesNotMatch(source, /SendInput|keybd_event|mouse_event/);
  assert.match(source, /\$target=ApprovedAppWindow \$approved \$session/);
  assert.match(source, /if\(!\$RecoverForeground/);
});

test("invoke still requires the exact foreground app and reviewed executable digest", () => {
  assert.match(source, /function TargetWindow\(/);
  assert.match(source, /GetForegroundWindow/);
  assert.match(source, /DESKTOP_FOREGROUND_NOT_APPROVED_TARGET/);
  assert.match(source, /DESKTOP_EXECUTABLE_HASH_CHANGED/);
  assert.match(source, /\$again=TargetWindow \$approved \(AssertInteractive\)/);
  assert.match(source, /DESKTOP_CONTROL_NOT_UNIQUE/);
});
