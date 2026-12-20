import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

for (const [pattern, count] of [
  ["test_main_prepare_reconciliation_20261215.py", 8],
  ["test_main_prepare_disposition_auth.py", 24],
]) {
  test(
    `historical prepare Linux fixtures: ${pattern}`,
    { skip: process.platform !== "linux" },
    () => {
      const run = spawnSync(
        "python3",
        [
          "-B",
          "-m",
          "unittest",
          "discover",
          "-s",
          "tests",
          "-p",
          pattern,
          "-v",
        ],
        { encoding: "utf8", timeout: 30000 },
      );
      assert.equal(run.status, 0, String(run.stderr || run.error).slice(-4000));
      assert.match(run.stderr, new RegExp(`Ran ${count} tests`));
    },
  );
}

test("historical controller owner installer pins exact reviewed source bytes", () => {
  const root = new URL("../scripts/production/", import.meta.url);
  const installer = readFileSync(
    new URL("owner_upgrade_historical_disposition_controller.py", root),
    "utf8",
  );
  for (const name of [
    "elite_fast_release_v2.py",
    "main_prepare_disposition_auth.py",
    "main_prepare_reconciliation_controller.py",
  ]) {
    const digest = createHash("sha256")
      .update(readFileSync(new URL(name, root)))
      .digest("hex");
    const key =
      name === "elite_fast_release_v2.py" ? "APP" : JSON.stringify(name);
    assert.ok(installer.includes(`${key}: "${digest}"`), name);
  }
});

test("historical recovery is bound to the reviewed Owner Plan candidate", () => {
  const root = new URL("../scripts/production/", import.meta.url);
  for (const name of [
    "main_prepare_reconciliation_controller.py",
    "plan_main_prepare_reconciliation_20261215.py",
  ]) {
    const source = readFileSync(new URL(name, root), "utf8");
    assert.ok(
      source.includes('NEXT = "4df7a16509d1a5107fb23cd47d95b48a18bfebd1"'),
    );
    assert.ok(
      !source.includes('NEXT = "31ba7a125731ad3f042ba2b6e180b2ff240cbc6c"'),
    );
  }
});
