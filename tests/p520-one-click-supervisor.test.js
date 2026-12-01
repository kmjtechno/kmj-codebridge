import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test(
  "P520 one-click recovery parses in Windows PowerShell 5.1 without applying",
  { skip: process.platform !== "win32" },
  () => {
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$tokens=$null; $errors=$null; " +
          "[void][System.Management.Automation.Language.Parser]::ParseFile(" +
          "(Join-Path (Get-Location) 'scripts/windows/ONE-CLICK-P520-SUPERVISOR.ps1')," +
          "[ref]$tokens,[ref]$errors); " +
          "if($errors.Count -ne 0){$errors | Out-String | Write-Error; exit 1}",
      ],
      { encoding: "utf8", timeout: 30000, windowsHide: true },
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
  },
);
