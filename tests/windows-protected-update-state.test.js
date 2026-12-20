import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
  new URL(
    "../scripts/windows/INSTALL-SIGNED-UPDATE-STATE.ps1",
    import.meta.url,
  ),
);
const windowsOnly = { skip: process.platform !== "win32" };

function run(args) {
  const root = process.env.SystemRoot ?? "C:\\Windows";
  return spawnSync(
    root + "\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    ["-NoProfile", "-NonInteractive", "-File", script, ...args],
    { encoding: "utf8", timeout: 30000, windowsHide: true },
  );
}

test("Windows ACL admits admin and SYSTEM", windowsOnly, () => {
  const result = run(["-CheckAclContract"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /WINDOWS_UPDATE_STATE_ACL_CONTRACT=PASS/);
  assert.doesNotMatch(result.stdout, /CREATED_PROTECTED/);
});

test("Windows setup requires owner approval", windowsOnly, () => {
  const result = run(["-Apply"]);
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /WINDOWS_UPDATE_STATE_OWNER_CONFIRMATION_REQUIRED/,
  );
  assert.doesNotMatch(result.stdout, /CREATED_PROTECTED/);
});

test("Windows stage inspection refuses arbitrary paths", windowsOnly, () => {
  const result = run(["-InspectCandidate", "..\\other"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /WINDOWS_UPDATE_STAGE_NAME_UNTRUSTED/);
  assert.doesNotMatch(result.stdout, /PASS_READ_ONLY/);
});

test(
  "Windows stage inspection cannot be combined with setup",
  windowsOnly,
  () => {
    const result = run([
      "-InspectCandidate",
      "candidate-" + "a".repeat(40) + "-Ab12Cd",
      "-Apply",
      "-Confirm",
      "OWNER_APPROVES_PROTECTED_UPDATE_STATE",
    ]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /WINDOWS_UPDATE_STATE_MODE_CONFLICT/);
    assert.doesNotMatch(result.stdout, /CREATED_PROTECTED|PASS_READ_ONLY/);
  },
);

test(
  "Windows journal inspection cannot be combined with setup",
  windowsOnly,
  () => {
    const result = run(["-InspectJournal", "-Apply"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /WINDOWS_UPDATE_STATE_MODE_CONFLICT/);
    assert.doesNotMatch(result.stdout, /CREATED_PROTECTED|PASS_READ_ONLY/);
  },
);

test(
  "Windows journal inspection cannot be combined with stage inspection",
  windowsOnly,
  () => {
    const result = run([
      "-InspectJournal",
      "-InspectCandidate",
      "candidate-" + "a".repeat(40) + "-Ab12Cd",
    ]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /WINDOWS_UPDATE_STATE_MODE_CONFLICT/);
    assert.doesNotMatch(result.stdout, /PASS_READ_ONLY/);
  },
);

test("workspace provisions fixed protected offline npm cache root", () => {
  const source = readFileSync(script, "utf8");
  assert.ok(
    source.includes(
      "foreach ($childName in @('downloads', 'stages', 'npm-cache'))",
    ),
  );
  assert.ok(
    source.includes("[IO.Directory]::CreateDirectory($child, $childAcl)"),
  );
  assert.ok(source.includes("WINDOWS_UPDATE_NPM_CACHE_CONTENT=NOT_ATTESTED"));
});

test(
  "Windows workspace creation still requires owner confirmation",
  windowsOnly,
  () => {
    const result = run(["-PrepareWorkspace", "-Apply"]);
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /WINDOWS_UPDATE_STATE_OWNER_CONFIRMATION_REQUIRED/,
    );
    assert.doesNotMatch(result.stdout, /CREATED_PROTECTED/);
  },
);

test("Windows journal digest must be lowercase SHA256", windowsOnly, () => {
  for (const value of ["bad", "A".repeat(64), "a".repeat(63)]) {
    const result = run(["-InspectJournal", "-ExpectedJournalSha256", value]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /WINDOWS_UPDATE_JOURNAL_EXPECTED_SHA_INVALID/);
    assert.doesNotMatch(result.stdout, /PASS_READ_ONLY/);
  }
});

test("Windows journal digest requires inspection mode", windowsOnly, () => {
  const result = run(["-ExpectedJournalSha256", "a".repeat(64)]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /WINDOWS_UPDATE_JOURNAL_EXPECTED_SHA_INVALID/);
  assert.doesNotMatch(result.stdout, /PASS_READ_ONLY/);
});

test("native journal hash does not attest durability", () => {
  const source = readFileSync(script, "utf8");
  assert.ok(source.includes("$access = [IO.FileAccess]::Read"));
  assert.ok(source.includes("$share = [IO.FileShare]::Read"));
  assert.ok(source.includes("WINDOWS_UPDATE_JOURNAL_SNAPSHOT_MISMATCH"));
  assert.ok(source.includes("WINDOWS_UPDATE_JOURNAL_DURABILITY=NOT_ATTESTED"));
});

test(
  "native journal flush requires explicit scoped approval",
  windowsOnly,
  () => {
    const result = run(["-InspectJournal", "-FlushJournal"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /WINDOWS_UPDATE_JOURNAL_FLUSH_SCOPE_REQUIRED/);
    assert.doesNotMatch(result.stdout, /NATIVE_FLUSH=PASS/);
  },
);

test("native journal flush requires inspection mode", windowsOnly, () => {
  const result = run([
    "-FlushJournal",
    "-ExpectedJournalSha256",
    "a".repeat(64),
    "-Confirm",
    "OWNER_APPROVES_PROTECTED_JOURNAL_FLUSH",
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /WINDOWS_UPDATE_JOURNAL_FLUSH_SCOPE_REQUIRED/);
});

test("native flush preserves protected lock and rehashes bytes", () => {
  const source = readFileSync(script, "utf8");
  assert.ok(source.includes("'update-transaction.lock'"));
  assert.ok(source.includes("$share = [IO.FileShare]::None"));
  assert.ok(source.includes("$stream.Flush($true)"));
  assert.ok(source.includes("WINDOWS_UPDATE_JOURNAL_FLUSH_READBACK_MISMATCH"));
  assert.ok(source.includes("WINDOWS_UPDATE_JOURNAL_DURABILITY=NOT_ATTESTED"));
});

test("Core PowerShell cannot enter the protected creation path", () => {
  const source = readFileSync(script, "utf8");
  const gate = source.indexOf(
    "WINDOWS_UPDATE_SETUP_REQUIRES_WINDOWS_POWERSHELL_51",
  );
  assert.ok(gate > 0);
  assert.ok(gate < source.indexOf("[IO.Directory]::CreateDirectory("));
  assert.ok(source.includes("$PSVersionTable.PSEdition -ne 'Desktop'"));
});
