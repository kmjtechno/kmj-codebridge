import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const desktop = fs.readFileSync("scripts/windows/PROJECT-DESKTOP-UI.ps1", "utf8");
const enrollment = fs.readFileSync(
  "scripts/windows/ENABLE-CALIBRATION-STUDIO-DEVELOPMENT.ps1",
  "utf8",
);

test("interactive Studio focus recovery is limited to inspect and capture", () => {
  assert.match(desktop, /\[switch\]\$RecoverForeground/);
  assert.match(desktop, /\$Mode -in @\('Inspect','Capture'\)/);
  assert.match(desktop, /AssertInteractive/);
  assert.match(desktop, /DESKTOP_NOT_DEFAULT/);
  assert.match(desktop, /DESKTOP_FOCUS_TARGET_NOT_UNIQUE/);
  assert.match(desktop, /\$matches\.Count -eq 1/);
  assert.match(desktop, /\$process\.SessionId -ne \$Session/);
  assert.match(desktop, /\$process\.Path -ine \$Path/);
  assert.match(desktop, /DESKTOP_FOCUS_IDENTITY_CHANGED/);
  assert.match(desktop, /DESKTOP_FOCUS_DENIED/);
  assert.doesNotMatch(desktop, /SendInput|mouse_event|keybd_event/);
});

test("trusted Studio desktop profiles opt into bounded exact-app recovery", () => {
  assert.equal((enrollment.match(/'-RecoverForeground'/g) ?? []).length, 4);
  assert.match(enrollment, /function StudioDesktopProfile/);
  assert.match(enrollment, /function StudioDesktopCaptureProfile/);
  assert.match(desktop, /DESKTOP_SCREENSHOT_TRANSFER=NOT_ATTEMPTED/);
});
