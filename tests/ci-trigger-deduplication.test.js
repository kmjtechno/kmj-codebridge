import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

// GitHub currently emits both branch push and pull_request for the same
// source SHA, then cancels one in the branch-scoped concurrency group.
// Preserve full required verification of every PR (including DRAFT PRs),
// and full post-merge main push verification, without paying twice or
// mistaking an intentionally cancelled duplicate as an executed test failure.
const ci = fs.readFileSync(
  new URL("../.github/workflows/ci.yml", import.meta.url),
  "utf8",
);

test("full CI is triggered by every pull request and by main pushes only", () => {
  assert.match(
    ci,
    /^on:\n(?:  #[^\n]*\n)*  push:\n    branches: \[main\]\n  pull_request:\s*(?:\n|$)/m,
  );
  assert.doesNotMatch(ci, /^\s*paths-ignore:/m);
  assert.match(ci, /^\s*concurrency:\s*$/m);
  assert.match(ci, /^\s*cancel-in-progress: true\s*$/m);
  assert.match(ci, /github\.head_ref \|\| github\.ref_name/);
});
test("one PR workflow still runs all required security and packaging gates", () => {
  assert.match(ci, /^  windows_native:\n    runs-on: windows-latest$/m);
  assert.match(ci, /^  windows_node_qa:\n    runs-on: windows-latest$/m);
  assert.match(ci, /name: verify \(ubuntu-24\.04\)/);
  assert.match(ci, /name: verify \(windows-latest\)/);
  assert.match(ci, /^  windows_node_qa_2:\n    runs-on: windows-latest$/m);
  assert.equal(ci.split("tests/*.test.js").length - 1, 5);
  for (const shard of [1, 2, 3, 4]) {
    assert.equal(ci.split("--test-shard=" + shard + "/4").length - 1, 1);
  }
  assert.match(ci, /^  windows_node_qa_3:\n    runs-on: windows-latest$/m);
  assert.match(ci, /^  windows_node_qa_4:\n    runs-on: windows-latest$/m);
  assert.doesNotMatch(ci, /continue-on-error:\s*true/);
  assert.match(ci, /Compile and CTest native Windows Supervisor V2/);
  assert.match(ci, /^\s*run: >-\s*\n\s*node --test --test-concurrency=2/m);
  assert.match(ci, /npm run package:runtime/);
  assert.match(ci, /^\s*registry_manifest:\s*$/m);
  assert.match(ci, /^\s*distribution:\s*$/m);
  assert.match(ci, /^\s*clients:\s*$/m);
  assert.match(ci, /^\s*contents: read\s*$/m);
  // A green PR is not a signed MSI or P520 physical recovery authorization.
});
