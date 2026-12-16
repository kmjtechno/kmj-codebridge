import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const sourcePath = path.resolve(
  "scripts/windows/P520-STUDIO-SUPERVISOR-STARTUP-READBACK.ps1",
);
const source = fs.readFileSync(sourcePath, "utf8");

test("P520 startup witness is fixed-scope and cannot mutate a launcher or process", () => {
  for (const expected of [
    "DESKTOP-5FVJMET",
    "kmj-kmj-calibration-studio-desktop-5fvjmet",
    "kmj-codebridge-supervisor-p520-studio",
    "KMJ CodeBridge Studio Supervisor.lnk",
    "STARTUP_SUPERVISOR_SCOPE_MISMATCH",
    "STARTUP_AGENT_ROOT_NOT_APPROVED",
    "STARTUP_SHORTCUT_SCOPE_MISMATCH",
    "STARTUP_PROCESS_OWNER_MISMATCH",
    "STARTUP_PROCESS_REPLACED",
    "STARTUP_EVIDENCE_CHANGED",
    "P520_SUPERVISOR_STARTUP_SHORTCUT=VERIFIED_READ_ONLY",
    "P520_REBOOT_PERSISTENCE=NOT_TESTED",
    "P520_RESTART_AUTHORIZATION=NOT_GRANTED",
    "P520_ACTIVATION=NOT_ATTEMPTED",
  ])
    assert.ok(source.includes(expected), expected);
  assert.ok(
    source.includes(
      String.raw`$studioRoots = @('D:\KMJ Calibration Studio', 'F:\KMJ Calibration Studio')`,
    ),
  );
  assert.ok(source.includes("$studioRoot -cin $studioRoots"));
  assert.ok(
    source.includes(
      "[string]$sup.readOnlyProjects[0].repoRoot -ieq $studioRoot",
    ),
  );
  assert.ok(
    !source.includes(
      String.raw`[string]$sup.readOnlyProjects[0].repoRoot -ieq 'D:\KMJ Calibration Studio'`,
    ),
  );
  assert.doesNotMatch(
    source,
    /\b(?:Start|Stop)-Process\b|\b(?:Start|Stop|Set|Register|Enable|Disable)-ScheduledTask\b|\b(?:Remove|Copy|Move|New|Set)-Item\b|\.Save\(|Invoke-Expression|Invoke-WebRequest|Invoke-RestMethod/i,
  );
});

test(
  "native Windows parser and exact supervisor argv matcher reject decoys",
  { skip: process.platform !== "win32" },
  () => {
    const quoted = sourcePath.replaceAll("'", "''");
    const code = [
      "$ErrorActionPreference='Stop'; $tokens=$null; $errors=$null",
      "$ast=[System.Management.Automation.Language.Parser]::ParseFile('" +
        quoted +
        "',[ref]$tokens,[ref]$errors)",
      "if ($errors.Count -ne 0) { exit 2 }",
      "$fn=$ast.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Test-ExactSupervisorCommand'},$true)",
      "if ($null -eq $fn) { exit 3 }",
      ". ([scriptblock]::Create($fn.Extent.Text))",
      "$node='C:\\Program Files\\nodejs\\node.exe'",
      "$entry='C:\\Runtime\\src\\cli.js'",
      "$config='C:\\Private Agent\\studio-supervisor.json'",
      "$q=[string][char]34",
      "$good=$q+$node+$q+' '+$q+$entry+$q+' windows-supervisor '+$q+$config+$q",
      "if (-not (Test-ExactSupervisorCommand $good $node $entry $config)) { exit 4 }",
      "foreach($bad in @($good+' extra', $good.Replace(' windows-supervisor ',' agent '), $good.Replace($entry,$entry+'.old'), $good.Replace($config,$config+'.copy'), $good.Replace($node,$node+'.copy'))) { if(Test-ExactSupervisorCommand $bad $node $entry $config) {exit 5} }",
    ].join("; ");
    const result = spawnSync(
      "powershell.exe",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", code],
      { encoding: "utf8", timeout: 20000, windowsHide: true },
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
  },
);

test("startup witness revalidates all file inputs before final process observation", () => {
  for (const [file, digest] of [
    ["config", "configHash"],
    ["agent", "agentHash"],
    ["token", "tokenHash"],
    ["entry", "entryHash"],
    ["node", "nodeHash"],
    ["linkPath", "linkHash"],
  ]) {
    const hash = `(Get-FileHash -LiteralPath $${file} -Algorithm SHA256).Hash`;
    assert.ok(source.includes(`$${digest} = ${hash}`));
    assert.ok(source.includes(`${hash} -ceq $${digest}`));
  }
  const changed = source.indexOf("'STARTUP_EVIDENCE_CHANGED'");
  const final = source.indexOf("$final = @(Get-CimInstance", changed);
  const pass = source.indexOf("P520_SUPERVISOR_PROCESS=CORRELATED_READ_ONLY");
  assert.ok(changed > 0 && final > changed && pass > final);
  assert.ok(source.includes("[string]$final[0].CreationDate"));
  assert.ok(source.includes("[string]$final[0].CommandLine"));
  assert.ok(source.includes("[string]$final[0].ExecutablePath"));
  assert.doesNotMatch(source, /Write-Output[^\n]*\$(?:tokenHash|agentHash)/i);
});
