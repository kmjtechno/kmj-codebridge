import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

const base = "scripts/production/";
const runnerPath = base + "elite_main_platform_fenced_staging_runner.sh";
const unitPath = base + "elite_main_platform_fenced_staging.service";
const helperPath = base + "elite_main_platform_prepare_fence.py";
const runner = readFileSync(runnerPath, "utf8");
const unit = readFileSync(unitPath, "utf8");

test("fenced runner is a fixed, independently pinned staging-only candidate", () => {
  const digest = createHash("sha256")
    .update(readFileSync(helperPath))
    .digest("hex");
  assert.ok(runner.includes("FENCE_SHA256=" + digest + "\n"));
  assert.match(runner, /\[\[ "\$#" -eq 0 \]\] \|\| block ARGUMENTS/);
  assert.ok(runner.includes("for path in (prod, stage):"));
  assert.ok(runner.includes('ns["consume_root"](record)'));
  assert.ok(
    runner.indexOf('ns["consume_root"](record)') <
      runner.indexOf('mv -T -- "$tmp" "$SITE" || {'),
  );
  assert.ok(runner.includes("rollback_or_block DUAL_LOCK_CHANGED"));
  assert.ok(runner.includes("rollback_or_block APPROVAL_CHANGED"));
  assert.ok(runner.includes("ROLLBACK_POINTER_UNEXPECTED"));
  assert.ok(runner.includes("KMJ_STAGE_ROLLBACK=VERIFIED"));
  assert.ok(runner.includes('tmp="$SITE.new.$$"'));
  assert.match(unit, /ProtectSystem=strict/);
  assert.match(unit, /NoNewPrivileges=yes/);
  assert.match(unit, /RuntimeDirectoryPreserve=yes/);
  assert.doesNotMatch(unit, /\[Install\]|ReadWritePaths=[^\n]*\/home\/kmjprod/);
  assert.equal(unit.match(/^ExecStart=/gm)?.length, 1);
  assert.ok(
    unit.includes(
      "ExecStart=/usr/bin/bash /usr/local/libexec/kmj-codebridge/kmj-main-platform-staging-deploy.sh",
    ),
  );
});

test("Linux fenced staging runner parses and POSIX reservation tests pass", (t) => {
  if (process.platform !== "linux") {
    t.skip("Linux-only systemd and POSIX filesystem contract");
    return;
  }
  const syntax = spawnSync("bash", ["-n", runnerPath], {
    encoding: "utf8",
    timeout: 30000,
  });
  assert.ifError(syntax.error);
  assert.equal(syntax.status, 0, syntax.stderr);
  const fixture = spawnSync(
    "python3",
    ["-I", "-B", "tests/test_elite_main_platform_prepare_fence.py"],
    { encoding: "utf8", timeout: 60000 },
  );
  assert.ifError(fixture.error);
  assert.equal(fixture.status, 0, fixture.stdout + fixture.stderr);
  assert.match(fixture.stderr, /Ran 17 tests/);
  assert.match(fixture.stderr, /\bOK\b/);
  const integration = spawnSync(
    "python3",
    ["-I", "-B", "tests/test_elite_fenced_staging_runner.py"],
    { encoding: "utf8", timeout: 120000 },
  );
  assert.ifError(integration.error);
  assert.equal(integration.status, 0, integration.stdout + integration.stderr);
  assert.match(integration.stderr, /Ran 7 tests/);
  assert.match(integration.stderr, /\bOK\b/);
});

test("Linux signed enrollment bundle tests pass", (t) => {
  if (process.platform !== "linux") {
    t.skip("Linux-only protected enrollment filesystem contract");
    return;
  }
  const result = spawnSync(
    "python3",
    ["-I", "-B", "tests/test_owner_prepare_fenced_staging_enrollment.py"],
    { encoding: "utf8", timeout: 60000 },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /Ran 10 tests/);
  assert.match(result.stderr, /\bOK\b/);
});
