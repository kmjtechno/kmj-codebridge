import test from "node:test";
import assert from "node:assert/strict";
import {
  extractAddedLines,
  formatReviewMarkdown,
  reviewPullRequestDiff,
} from "../scripts/auto-pr-review.js";

test("reviewPullRequestDiff returns PASS for clean tested PR", () => {
  const diffText = [
    "+++ b/src/example.js",
    "+export const answer = 42;",
    "+++ b/tests/example.test.js",
    "+import assert from 'node:assert/strict';",
  ].join("\n");
  const report = reviewPullRequestDiff({
    files: ["src/example.js", "tests/example.test.js"],
    diffText,
    headSha: "1111111111111111111111111111111111111111",
  });
  assert.equal(report.verdict, "PASS");
  assert.deepEqual(report.blockers, []);
  assert.deepEqual(report.warnings, []);
  const md = formatReviewMarkdown(report);
  assert.match(md, /Verdict:\*\* `PASS`/);
});

test("reviewPullRequestDiff blocks leaked token signatures", () => {
  const fakeToken = ["kmj", "mf_", "AbCdEf1234567890"].join("");
  const diffText = ["+++ b/src/leak.js", `+const t = "${fakeToken}";`].join(
    "\n",
  );
  const report = reviewPullRequestDiff({
    files: ["src/leak.js", "tests/leak.test.js"],
    diffText,
    headSha: "2222222222222222222222222222222222222222",
  });
  assert.equal(report.verdict, "BLOCKED");
  assert.ok(
    report.blockers.some((b) => b.startsWith("SECRET_MODELFABRIC_TOKEN:")),
  );
});

test("reviewPullRequestDiff flags shell:true and missing tests", () => {
  const diffText = [
    "+++ b/src/runner.js",
    "+spawn('cmd', [], { shell: true });",
  ].join("\n");
  const report = reviewPullRequestDiff({
    files: ["src/runner.js"],
    diffText,
    headSha: "3333333333333333333333333333333333333333",
  });
  assert.equal(report.verdict, "ATTENTION_REQUIRED");
  assert.ok(report.warnings.some((w) => w.startsWith("GUARDRAIL_SHELL_EXEC:")));
  assert.ok(report.warnings.some((w) => w.startsWith("TEST_COVERAGE_CHECK:")));
});

test("extractAddedLines ignores diff headers and removed lines", () => {
  const lines = extractAddedLines(
    [
      "--- a/src/a.js",
      "+++ b/src/a.js",
      "-const old = 1;",
      "+const x = 2;",
    ].join("\n"),
  );
  assert.deepEqual(lines, [{ file: "src/a.js", text: "const x = 2;" }]);
});
