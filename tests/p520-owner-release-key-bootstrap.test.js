import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { stageOwnerReleasePublicKey } from "../src/owner-release-trust-bootstrap.js";
import { stageToExistingPrivateFile } from "../scripts/windows/stage-p520-owner-release-public-key.mjs";

const ROOT_PIN =
  "2c49c1cea01c662416fd6b6bb4f1eb1d666165c5fcb58bebc436c7e6416c51f8";
const PEM_SHA =
  "e2cc3af00ed64206f1e86c7f26a15805491b3fd2ec5948b4897e883719be8c0c";

test("owner-root fingerprint and historical public-only PEM both match", () => {
  const proof = stageOwnerReleasePublicKey(ROOT_PIN);
  assert.equal(proof.spkiSha256, ROOT_PIN);
  assert.equal(proof.pemSha256, PEM_SHA);
  assert.equal(createHash("sha256").update(proof.pem).digest("hex"), PEM_SHA);
  assert.match(proof.pem, /^-----BEGIN PUBLIC KEY-----\n/);
  assert.doesNotMatch(proof.pem, /PRIVATE KEY/);
});

test("wrong or missing root proof and altered public PEM fail closed", () => {
  for (const value of [
    "0".repeat(64),
    ROOT_PIN.toUpperCase(),
    "",
    undefined,
    ROOT_PIN.slice(1),
  ]) {
    assert.throws(
      () => stageOwnerReleasePublicKey(value),
      /OWNER_RELEASE_PUBLIC_TRUST_DENIED/,
    );
  }
  assert.throws(
    () => stageOwnerReleasePublicKey(ROOT_PIN, "-----BEGIN PRIVATE KEY-----"),
    /OWNER_RELEASE_PUBLIC_TRUST_DENIED/,
  );
  const genuine = stageOwnerReleasePublicKey(ROOT_PIN).pem;
  assert.throws(
    () => stageOwnerReleasePublicKey(ROOT_PIN, genuine.replace("MCow", "NCow")),
    /OWNER_RELEASE_PUBLIC_TRUST_DENIED/,
  );
});

test("helper stages only to a precreated empty regular file; no clobber", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "owner-release-key-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const good = path.join(root, "empty.tmp");
  fs.writeFileSync(good, "");
  assert.equal(stageToExistingPrivateFile(good, ROOT_PIN), PEM_SHA);
  assert.equal(
    fs.readFileSync(good, "utf8"),
    stageOwnerReleasePublicKey(ROOT_PIN).pem,
  );
  assert.throws(() => stageToExistingPrivateFile(good, ROOT_PIN));
  const bad = path.join(root, "unverified.tmp");
  fs.writeFileSync(bad, "");
  assert.throws(() => stageToExistingPrivateFile(bad, "0".repeat(64)));
  assert.equal(fs.statSync(bad).size, 0);
});

test("Windows native wrapper retains owner-only ACL and no-service mutation", () => {
  const file = path.join(
    import.meta.dirname,
    "..",
    "scripts",
    "windows",
    "IMPORT-P520-TRUSTED-STABLE-RELEASE-KEY.ps1",
  );
  const code = fs.readFileSync(file, "utf8");
  assert.match(code, /OWNER_APPROVES_ROOT_ATTESTED_PUBLIC_RELEASE_KEY/);
  assert.match(code, /PrivateAcl \$target/);
  assert.match(code, /FileMode\]::CreateNew/);
  assert.match(
    code,
    /OWNER_RELEASE_PUBLIC_TRUST=ROOT_ATTESTED_FINGERPRINT_MATCH/,
  );
  assert.match(code, /SIGNED_RELEASE_VERIFIED=NOT_BY_THIS_TOOL/);
  assert.match(code, /AGENT_RESTARTED=NO/);
  assert.doesNotMatch(
    code,
    /Stop-Process|Restart-Service|Set-Content|git\s+reset/i,
  );

  if (process.platform === "win32") {
    const p = file.replaceAll("'", "''");
    const script =
      "$tokens=$null;$errors=$null;" +
      "[void][System.Management.Automation.Language.Parser]::ParseFile(" +
      "'" +
      p +
      "',[ref]$tokens,[ref]$errors);" +
      "if(@($errors).Count -ne 0){throw 'P520_RELEASE_KEY_PARSER_FAILED'}";
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
      { timeout: 15000, stdio: "pipe" },
    );
  }
});
