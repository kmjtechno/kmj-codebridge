import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";

const desktop = fs.readFileSync(
  "scripts/windows/PROJECT-DESKTOP-UI.ps1",
  "utf8",
);
const enrollment = fs.readFileSync(
  "scripts/windows/ENABLE-CALIBRATION-STUDIO-DEVELOPMENT.ps1",
  "utf8",
);

test("read-only Studio recovery selects only an exact, same-owner visible window", () => {
  assert.match(desktop, /\[switch\]\$RecoverForeground/);
  assert.match(desktop, /\$Mode -in @\('Inspect','Capture'\)/);
  assert.match(desktop, /AssertInteractive/);
  assert.match(desktop, /DESKTOP_NOT_DEFAULT/);
  assert.match(desktop, /function SelectApprovedWindow/);
  assert.match(desktop, /\$matches.Count -eq 1/);
  assert.match(desktop, /DESKTOP_APPROVED_WINDOW_NOT_UNIQUE/);
  assert.match(desktop, /\$candidate.SessionId -ne \$Session/);
  assert.match(desktop, /\$candidate.Path -ine \$Path/);
  assert.match(desktop, /GetOwnerSid/);
  assert.match(desktop, /IsWindowVisible/);
  assert.match(desktop, /IsIconic/);
  assert.match(desktop, /VerifyApprovedHandle \$selected.Handle \$Path/);
  const selection = desktop.slice(
    desktop.indexOf("function SelectApprovedWindow"),
    desktop.indexOf("# The MCP agent/result transport"),
  );
  assert.doesNotMatch(
    selection,
    /SetForegroundWindow|ShowWindow|GetForegroundWindow|SendInput|TargetWindow/,
  );
  assert.match(desktop, /DESKTOP_TARGET_CHANGED/);
  assert.doesNotMatch(desktop, /SendInput|mouse_event|keybd_event/);
});

test("trusted Studio desktop profiles opt into bounded exact-app recovery", () => {
  assert.equal((enrollment.match(/'-RecoverForeground'/g) ?? []).length, 5);
  assert.match(enrollment, /function StudioDesktopProfile/);
  assert.match(enrollment, /function StudioDesktopCaptureProfile/);
  assert.match(desktop, /DESKTOP_SCREENSHOT_TRANSFER=NOT_ATTEMPTED/);
});

test(
  "Windows parses the reviewed PowerShell helper and native window declarations",
  {
    skip: process.platform !== "win32",
  },
  () => {
    const command = String.raw`$tokens=$null; $errors=$null; $script=Get-Content -LiteralPath 'scripts/windows/PROJECT-DESKTOP-UI.ps1' -Raw; $null=[System.Management.Automation.Language.Parser]::ParseInput($script,[ref]$tokens,[ref]$errors); if($errors.Count -ne 0){exit 2}; $c=[regex]::Match($script,"Add-Type -TypeDefinition @'\r?\n(?<body>[\s\S]*?)\r?\n'@"); if(!$c.Success){exit 3}; Add-Type -TypeDefinition $c.Groups['body'].Value -ErrorAction Stop; exit 0`;
    const encoded = Buffer.from(command, "utf16le").toString("base64");
    const result = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
      { cwd: process.cwd(), timeout: 20000, encoding: "utf8" },
    );
    assert.equal(
      result.status,
      0,
      "PowerShell AST and native C# declaration syntax",
    );
  },
);
