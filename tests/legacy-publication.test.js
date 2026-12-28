import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

test("historical stable publishers cannot trigger alongside the generic publisher", () => {
  const workflows = readdirSync(".github/workflows");
  assert.deepEqual(
    workflows.filter((name) => /^publish-signed-stable\d+\.ya?ml$/i.test(name)),
    [],
  );
  const generic = readFileSync(
    ".github/workflows/publish-signed-stable.yml",
    "utf8",
  );
  assert.match(generic, /verify-stable-release\.mjs/);
  assert.match(generic, /--archive-out/);
  const archive = "tests/fixtures/legacy-publication";
  const sequences = [15, ...Array.from({ length: 13 }, (_, i) => i + 19)];
  assert.deepEqual(
    readdirSync(archive).sort(),
    sequences.map((n) => "publish-signed-stable" + n + ".yml.txt"),
  );
  for (const file of readdirSync(archive))
    assert.match(readFileSync(archive + "/" + file, "utf8"), /contents: write/);
});
