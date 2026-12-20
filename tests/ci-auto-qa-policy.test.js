import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const ci = readFileSync(
  new URL("../.github/workflows/ci.yml", import.meta.url),
  "utf8",
);

test("automatic CodeBridge CI runs on push and pull request", () => {
  assert.match(
    ci,
    /^on:\n(?:  #[^\n]*\n)*  push:\n    branches: \[main\]\n  pull_request:\n/m,
  );
  assert.match(ci, /^  verify:\n/m);
  assert.match(ci, /name: verify \(ubuntu-24\.04\)/);
  assert.match(ci, /name: verify \(windows-latest\)/);
  assert.match(
    ci,
    /needs:\n      - windows_native\n      - windows_node_qa\n      - windows_node_qa_2\n      - windows_node_qa_3\n      - windows_node_qa_4/,
  );
});

test("only superseded SHA runs for the same source branch cancel", () => {
  assert.match(ci, /^concurrency:\n/m);
  assert.match(
    ci,
    /^  group: \$\{\{ github\.workflow \}\}-\$\{\{ github\.event\.pull_request\.head\.repo\.full_name \|\| github\.repository \}\}-\$\{\{ github\.head_ref \|\| github\.ref_name \}\}$/m,
  );
  assert.match(ci, /^  cancel-in-progress: true$/m);
  assert.match(ci, /^permissions:\n  contents: read$/m);
});
