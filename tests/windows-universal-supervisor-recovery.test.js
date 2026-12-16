import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const source = fs.readFileSync(
  new URL(
    "../scripts/windows/ONE-CLICK-WINDOWS-SUPERVISOR.ps1",
    import.meta.url,
  ),
  "utf8",
);

test("universal legacy recovery binds exact owner/task without P520 identifiers", () => {
  assert.match(source, /ONE_APPROVED_OWNER_TASK_REQUIRED/);
  assert.match(source, /TASK_NAMESPACE_COLLISION/);
  assert.match(source, /TASK_OWNER_MISMATCH/);
  assert.match(source, /TOKEN_ACL_UNSAFE/);
  assert.match(source, /HasLogon/);
  assert.match(source, /TASK_ROLLBACK/);
  assert.doesNotMatch(source, /DESKTOP-5FVJMET|P520|P720/);
  assert.doesNotMatch(source, /icacls\.exe|git\s+reset|Remove-ScheduledTask/);
});

test(
  "Windows PowerShell 5.1 accepts universal recovery syntax",
  {
    skip: process.platform !== "win32",
  },
  () => {
    const filename = path.resolve(
      "scripts/windows/ONE-CLICK-WINDOWS-SUPERVISOR.ps1",
    );
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$t=$null;$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('" +
          filename.replace(/'/g, "''") +
          "',[ref]$t,[ref]$e);if($e.Count -gt 0){exit 1}",
      ],
      { encoding: "utf8", timeout: 30000, windowsHide: true },
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
  },
);

test("a busy Windows owner task is never stopped by universal recovery", () => {
  assert.match(source, /ACTIVE_SUPERVISOR_REQUIRES_IDLE_HANDOFF/);
  assert.match(source, /\$fresh\.State -eq 'Running'/);
  assert.match(source, /ACTIVE_SUPERVISOR_ROLLBACK_REQUIRES_REVIEW/);
  assert.doesNotMatch(source, /\bStop-ScheduledTask\b/);
  assert.match(source, /TASK_ROLLBACK=RESTORED/);
});

const launcher = fs.readFileSync(
  new URL(
    "../scripts/windows/ONE-CLICK-WINDOWS-SUPERVISOR-LAUNCH.ps1",
    import.meta.url,
  ),
  "utf8",
);
const cmd = fs.readFileSync(
  new URL(
    "../scripts/windows/ONE-CLICK-WINDOWS-SUPERVISOR.cmd",
    import.meta.url,
  ),
  "utf8",
);

test("one-click Windows 10/11 launcher is fleet-wide, never P520 or device-pinned", () => {
  assert.doesNotMatch(
    launcher,
    /DESKTOP-5FVJMET|P520|P720|OWNER_DEVICE_ID|AGENT_CONFIG=/,
  );
  assert.match(launcher, /Windows_NT/);
  assert.match(launcher, /Is64BitOperatingSystem/);
  assert.match(cmd, /ONE-CLICK-WINDOWS-SUPERVISOR-LAUNCH\.ps1/);
  assert.doesNotMatch(cmd, /ONE-CLICK-WINDOWS-SUPERVISOR\.ps1[" ]+-Apply/);
  assert.doesNotMatch(cmd, /ExecutionPolicy Bypass|powershell\.exe -Command/i);
});

test("owner preflight must pass before explicit UAC on the same approved repair", () => {
  assert.match(launcher, /ONE-CLICK-WINDOWS-SUPERVISOR\.ps1/);
  assert.match(launcher, /UNIVERSAL_OWNER_TASK=VERIFIED/);
  assert.match(launcher, /ONE_CLICK_WINDOWS_SUPERVISOR=DRY_RUN/);
  assert.match(launcher, /Read-Host[\s\S]*\[Y\/N\]/);
  assert.match(launcher, /-Verb RunAs -Wait -PassThru/);
  assert.match(launcher, /OWNER_REPAIR_SOURCE_CHANGED/);
  assert.match(launcher, /OrdinaryTree \$repair/);
  assert.match(
    launcher,
    /Get-FileHash -LiteralPath \$repair -Algorithm SHA256/,
  );
  assert.match(launcher, /if \(\$principal\.IsInRole\(/);
  const preflight = launcher.indexOf("$preflight = @(");
  const consent = launcher.indexOf("$answer = Read-Host");
  const elevation = launcher.indexOf("Start-Process -FilePath $powershell");
  assert.ok(preflight >= 0 && consent > preflight && elevation > consent);
  assert.match(launcher, /OWNER_DECLINED_NO_CHANGES/);
  assert.match(launcher, /OWNER_REPAIR_ELEVATED_STEP_FAILED/);
  assert.doesNotMatch(
    launcher,
    /\b(?:Set-ScheduledTask|Start-ScheduledTask|Stop-ScheduledTask|Remove-Item|icacls|Invoke-Expression)\b/,
  );
});

test("launcher never claims authenticated HMAC, signed native install or release", () => {
  assert.match(launcher, /AUTHENTICATED_HMAC_STATUS=VERIFY_INDEPENDENTLY/);
  assert.match(launcher, /SIGNED_NATIVE_V2_UPDATE=NOT_INSTALLED_BY_LAUNCHER/);
  assert.match(launcher, /SUPERVISOR_SIGNED_NATIVE_V2=NOT_ATTESTED/);
  assert.doesNotMatch(
    launcher,
    /SUPERVISOR_HMAC=PASS|SIGNED_NATIVE_V2_UPDATE=LIVE/,
  );
});

test(
  "native Windows PowerShell 5.1 parses the universal UAC launcher without running it",
  { skip: process.platform !== "win32" },
  () => {
    const filename = path.resolve(
      "scripts/windows/ONE-CLICK-WINDOWS-SUPERVISOR-LAUNCH.ps1",
    );
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$t=$null;$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('" +
          filename.replace(/'/g, "''") +
          "',[ref]$t,[ref]$e);if($e.Count -gt 0){exit 1}",
      ],
      { encoding: "utf8", timeout: 30000, windowsHide: true },
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
  },
);

// Refuse a modified sibling before any read-only execution or UAC prompt.
// The reviewed source is pinned independent of the local copy's own SHA.
test("universal Windows recovery pins reviewed source SHA before UAC", () => {
  const reviewedSha = createHash("sha256")
    .update(source.replace(/\r\n/g, "\n"))
    .digest("hex");
  assert.equal(
    reviewedSha,
    "584b075cdfb305dd86416d7dad0cf4d23a45e40cfee83ff1c2cb5ae0c55d0d5d",
  );
  assert.match(launcher, new RegExp(reviewedSha, "i"));
  assert.match(launcher, /ReviewedRepairHash \$originalBytes/);
  assert.match(launcher, /OWNER_REPAIR_SOURCE_UNREVIEWED/);
  assert.match(launcher, /\$content\.Replace\("`r`n", "`n"\)/);
  assert.match(launcher, /\[IO.FileShare\]::Read/);
  assert.match(launcher, /\$held\.Dispose\(\)/);
  const lock = launcher.indexOf("$held = [IO.File]::Open(");
  const original = launcher.indexOf(
    "$originalBytes = [IO.File]::ReadAllBytes(",
  );
  const preflight = launcher.indexOf("$preflight = @(");
  const prompt = launcher.indexOf("$answer = Read-Host");
  assert.ok(lock >= 0 && original > lock && preflight > original);
  assert.ok(prompt > preflight);
});

test(
  "Windows 10/11 rejects modified legacy recovery before running the sibling",
  { skip: process.platform !== "win32" },
  () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-repair-pin-"));
    const tempLauncher = path.join(
      dir,
      "ONE-CLICK-WINDOWS-SUPERVISOR-LAUNCH.ps1",
    );
    const tempRepair = path.join(dir, "ONE-CLICK-WINDOWS-SUPERVISOR.ps1");
    const executedMarker = path.join(dir, "unapproved-execution.marker");
    try {
      fs.copyFileSync(
        path.resolve("scripts/windows/ONE-CLICK-WINDOWS-SUPERVISOR-LAUNCH.ps1"),
        tempLauncher,
      );
      fs.writeFileSync(
        tempRepair,
        "Write-Output 'UNIVERSAL_OWNER_TASK=VERIFIED'\n" +
          "Write-Output 'ONE_CLICK_WINDOWS_SUPERVISOR=DRY_RUN'\n" +
          "[IO.File]::WriteAllText('" +
          executedMarker.replace(/'/g, "''") +
          "','ran')\n",
      );
      const result = spawnSync(
        "powershell.exe",
        [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "RemoteSigned",
          "-File",
          tempLauncher,
        ],
        { encoding: "utf8", timeout: 30000, windowsHide: true },
      );
      assert.equal(result.status, 2, result.stdout + result.stderr);
      assert.match(
        result.stdout,
        /UNIVERSAL_WINDOWS_SUPERVISOR=BLOCKED_OWNER_REPAIR_SOURCE_UNREVIEWED/,
      );
      assert.equal(fs.existsSync(executedMarker), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);
