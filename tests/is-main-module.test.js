import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { isMainModule } from "../src/is-main-module.js";

test("entrypoint identity rejects imports with a query/fragment and unreadable or different files", (t) => {
  const alias = aliasFixture(t);
  const entry = path.join(alias, "scripts/verify-stable-release.mjs");
  const moduleUrl = pathToFileURL(fs.realpathSync(entry)).href;
  assert.equal(isMainModule(moduleUrl, entry), true);
  assert.equal(isMainModule(moduleUrl + "?imported", entry), false);
  assert.equal(isMainModule(moduleUrl + "#imported", entry), false);
  assert.equal(
    isMainModule(moduleUrl, path.join(alias, "scripts/release-ci-gate.mjs")),
    false,
  );
  assert.equal(isMainModule(moduleUrl, path.join(alias, "missing.mjs")), false);
  assert.equal(isMainModule(moduleUrl, ""), false);
  assert.equal(isMainModule("https://invalid.example/entry.mjs", entry), false);
});

const cases = [
  [
    "scripts/windows/P520-EXACT-AGENT-BINDING-PREFLIGHT-20261119.mjs",
    ["--invalid"],
    2,
    /P520_AGENT_BINDING_PREFLIGHT=BLOCKED_BINDING_INSPECT_ONLY/,
  ],
  [
    "scripts/windows/P520-PERSISTENT-HMAC-VERIFY-20261119.mjs",
    ["--invalid"],
    2,
    /P520_PERSISTENT_HMAC_STATUS=BLOCKED_UNEXPECTED_ARGUMENTS/,
  ],
  [
    "scripts/windows/P520-POST-HANDOFF-BINDING-VERIFY-20261119.mjs",
    ["--invalid"],
    2,
    /P520_POST_HANDOFF_STATE=BLOCKED_POST_BINDING_READ_ONLY_MODE/,
  ],
  [
    "scripts/verify-stable-release.mjs",
    ["main"],
    2,
    /RELEASE_CHECK=BLOCKED:REVISION_NOT_FULL_SHA/,
  ],
  ["scripts/release-ci-gate.mjs", [], 2, /RELEASE_EXACT_HEAD_CI=BLOCKED:/],
  [
    "scripts/latest-public-signed-release.mjs",
    ["--url", "https://invalid.example"],
    1,
    /LATEST_PUBLIC_SIGNED_RELEASE=FAIL/,
  ],
  [
    "scripts/verify-signed-owner-release.mjs",
    ["main"],
    2,
    /OWNER_RELEASE_ED25519=BLOCKED:/,
  ],
  [
    "scripts/windows/connect-homeoffice-calibration.mjs",
    ["--check-only"],
    2,
    /CALIBRATION_RECONNECT=BLOCKED_/,
  ],
];
function aliasFixture(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-cli-alias-"));
  const alias = path.join(parent, "source alias");
  fs.symlinkSync(
    fs.realpathSync(process.cwd()),
    alias,
    process.platform === "win32" ? "junction" : "dir",
  );
  t.after(() => {
    // Unlink the alias itself, never recursively remove the source target.
    fs.unlinkSync(alias);
    fs.rmdirSync(parent);
  });
  return alias;
}
for (const [file, args, status, marker] of cases) {
  // These standalone signing verifiers are independently hash-pinned. Keep
  // their bytes unchanged and use their canonical path; do not repin them as
  // part of a workstation portability fix.
  const pinned =
    file ===
      "scripts/windows/P520-EXACT-AGENT-BINDING-PREFLIGHT-20261119.mjs" ||
    file === "scripts/windows/P520-PERSISTENT-HMAC-VERIFY-20261119.mjs" ||
    file === "scripts/release-ci-gate.mjs" ||
    file === "scripts/verify-signed-owner-release.mjs";
  test(
    (pinned
      ? "canonical invocation of pinned verifier retains rejection checks: "
      : "direct aliased CLI still executes rejection checks: ") + file,
    (t) => {
      const alias = aliasFixture(t);
      const entry = path.join(alias, file);
      const result = spawnSync(
        process.execPath,
        [pinned ? fs.realpathSync(entry) : entry, ...args],
        {
          cwd: alias,
          env: { ...process.env, COMPUTERNAME: "OTHER-PC" },
          input: "{}",
          encoding: "utf8",
          timeout: 10000,
          windowsHide: true,
        },
      );
      assert.equal(result.status, status, result.stdout + result.stderr);
      assert.match(result.stdout + result.stderr, marker);
    },
  );
  test("import through alias never executes CLI: " + file, (t) => {
    const alias = aliasFixture(t);
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        "await import(" +
          JSON.stringify(pathToFileURL(path.join(alias, file)).href) +
          "); console.log('IMPORT_WITHOUT_CLI=PASS');",
      ],
      {
        cwd: alias,
        env: { ...process.env, COMPUTERNAME: "OTHER-PC" },
        encoding: "utf8",
        timeout: 10000,
        windowsHide: true,
      },
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.stdout.trim(), "IMPORT_WITHOUT_CLI=PASS");
    assert.equal(result.stderr, "");
  });
}

test("aliased credential-scan CLI still rejects a planted private fixture without echoing credentials", (t) => {
  const alias = aliasFixture(t);
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-scan-alias-"));
  const file = path.join(fixture, "gateway.json");
  const fake = "sk-" + "proj-" + "Q".repeat(40);
  fs.writeFileSync(file, JSON.stringify({ synthetic: fake }));
  t.after(() => {
    fs.unlinkSync(file);
    fs.rmdirSync(fixture);
  });
  const result = spawnSync(
    process.execPath,
    [path.join(alias, "scripts/scan-secrets.js"), fixture],
    { cwd: alias, encoding: "utf8", timeout: 15000, windowsHide: true },
  );
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /private configuration file/);
  assert.doesNotMatch(result.stdout + result.stderr, /Q{40}/);
});

test("importing the credential scanner through an alias stays inert", (t) => {
  const alias = aliasFixture(t);
  const script =
    "await import(" +
    JSON.stringify(
      pathToFileURL(path.join(alias, "scripts/scan-secrets.js")).href,
    ) +
    "); console.log('IMPORT_WITHOUT_CLI=PASS');";
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    { cwd: alias, encoding: "utf8", timeout: 10000, windowsHide: true },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stdout.trim(), "IMPORT_WITHOUT_CLI=PASS");
  assert.equal(result.stderr, "");
});
