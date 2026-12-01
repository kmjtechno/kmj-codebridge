import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test(
  "universal supervisor preparation parses in Windows PowerShell",
  { skip: process.platform !== "win32" },
  () => {
    const command = [
      "$tokens=$null; $errors=$null;",
      "[void][System.Management.Automation.Language.Parser]::ParseFile(",
      "(Join-Path (Get-Location) 'scripts/windows/install-windows-supervisor.ps1'),",
      "[ref]$tokens,[ref]$errors);",
      "if($errors.Count -ne 0){$errors | Out-String | Write-Error; exit 1}",
    ].join(" ");
    const result = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", command],
      { encoding: "utf8", timeout: 30000, windowsHide: true },
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
  },
);
