import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
  new URL(
    "../scripts/windows/ENABLE-CALIBRATION-STUDIO-DEVELOPMENT.ps1",
    import.meta.url,
  ),
);

test(
  "P520 Studio owner development profiles pass Windows PowerShell 5.1 selftest",
  { skip: process.platform !== "win32" },
  () => {
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-File",
        script,
        "-SelfTest",
        "-SchemaSelfTest",
      ],
      { encoding: "utf8", timeout: 60000, windowsHide: true },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /STUDIO_REVIEWED_ARCHIVE_TREE_SELFTEST=PASS/);
    assert.match(result.stdout, /STUDIO_NODE_TRANSPORT_SELFTEST=PASS/);
    assert.match(result.stdout, /STUDIO_EXACT_PROFILE_SELFTEST=PASS/);
    assert.match(result.stdout, /STUDIO_PACKAGE_PROFILE_SELFTEST=PASS/);
    assert.match(result.stdout, /STUDIO_PWSH7_PROFILE_SELFTEST=PASS/);
    assert.match(result.stdout, /STUDIO_DESKTOP_PROFILE_SELFTEST=PASS/);
    assert.match(result.stdout, /STUDIO_DESKTOP_CAPTURE_PROFILE_SELFTEST=PASS/);
    assert.match(result.stdout, /STUDIO_SUPERVISOR_SCHEMA_SELFTEST=PASS/);
    assert.match(result.stdout, /STUDIO_REAL_SCHEMA_SELFTEST=PASS/);
    assert.match(result.stdout, /STUDIO_DEV_SELFTEST=PASS/);
  },
);

test("owner development enrollment accepts only the two reviewed Studio drive roots", () => {
  const source = readFileSync(script, "utf8");
  assert.ok(
    source.includes(
      String.raw`$root -in @('D:\KMJ Calibration Studio', 'F:\KMJ Calibration Studio')`,
    ),
  );
  assert.ok(source.includes("GitScope $root $studioOrigins"));
});

test("P520 full-development wrapper is current-user scoped and excludes hardware/restart", () => {
  const cmd = readFileSync(
    new URL(
      "../scripts/windows/ONE-CLICK-STUDIO-DEVELOPMENT.cmd",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(cmd, /ENABLE-CALIBRATION-STUDIO-DEVELOPMENT\.ps1/i);
  assert.match(cmd, /-EnableFullDevelopment -Apply/);
  assert.match(cmd, /-ExecutionPolicy RemoteSigned/);
  assert.doesNotMatch(
    cmd,
    /-EnableHardware|schtasks|Restart-Computer|Stop-Process|Start-Process|powershell -Command/i,
  );
});

test(
  "P520 bundled development opt-in selftest checks exact bounded flags",
  { skip: process.platform !== "win32" },
  () => {
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-File",
        script,
        "-SelfTest",
        "-SchemaSelfTest",
        "-EnableFullDevelopment",
      ],
      { encoding: "utf8", timeout: 60000, windowsHide: true },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /STUDIO_FULL_DEVELOPMENT_BUNDLE_SELFTEST=PASS/);
    assert.match(result.stdout, /STUDIO_REAL_SCHEMA_SELFTEST=PASS/);
  },
);
