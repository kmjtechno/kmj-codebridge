import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { planUniversalCi } from "../src/universal-release-ci-plan.js";
import { UNIVERSAL_RELEASE_PROJECTS } from "../src/universal-release-plan.js";

function request() {
  return {
    projectId: "mail-engine",
    repository: "kmjtechno/kmj-mail-engine",
    branch: "main",
    event: "pull_request",
    base: "a".repeat(40),
    head: "b".repeat(40),
    complete: true,
    files: [
      {
        path: "kmj/owner-private-milter-release-handoff.py",
        status: "M",
        oldMode: "100644",
        newMode: "100644",
      },
    ],
  };
}

test("mail pilot recommends faster PR build without any gate reduction", () => {
  const plan = planUniversalCi(request());
  assert.equal(plan.profile, "fast-pr");
  assert.equal(plan.requiredChecks, "UNCHANGED");
  assert.equal(plan.securityChecks, "UNCHANGED");
  assert.equal(plan.releaseBuild, "FULL_REQUIRED");
  assert.equal(plan.authorization, "NONE");
  assert.equal(plan.execution, "NOT_PERFORMED");
});

test("unknown or high-risk changes retain the full build", () => {
  for (const change of [
    { event: "push" },
    { event: "workflow_dispatch" },
    { event: "merge_group" },
    { complete: false },
    { base: null },
    { base: "b".repeat(40) },
    { files: [] },
  ])
    assert.equal(planUniversalCi({ ...request(), ...change }).profile, "full");
  for (const change of [
    { path: "Cargo.lock" },
    { path: "crates/main/src/main.rs" },
    { path: ".github/workflows/ci.yml" },
    { path: "kmj/build-community.sh" },
    { status: "A" },
    { newMode: "120000" },
  ]) {
    const value = request();
    Object.assign(value.files[0], change);
    assert.equal(planUniversalCi(value).profile, "full");
  }
});

test("all other inventory projects retain full until reviewed enrollment", () => {
  for (const spec of UNIVERSAL_RELEASE_PROJECTS) {
    if (spec.id === "mail-engine") continue;
    const value = {
      ...request(),
      projectId: spec.id,
      repository: spec.repository,
      branch: spec.branch,
    };
    assert.equal(planUniversalCi(value).profile, "full");
  }
});

test("malformed, foreign and duplicate comparisons fail closed", () => {
  for (const change of [
    { projectId: "unknown" },
    { repository: "foreign/repo" },
    { branch: "other" },
    { head: "main" },
    { complete: "true" },
    { command: "deploy" },
  ])
    assert.throws(() => planUniversalCi({ ...request(), ...change }));
  for (const path of ["../a.py", "/kmj/a.py", "kmj/a.py\n", "kmj\\a.py"]) {
    const value = request();
    value.files[0].path = path;
    assert.throws(() => planUniversalCi(value));
  }
  const value = request();
  value.files.push(value.files[0]);
  assert.throws(() => planUniversalCi(value));
});

test("existing Release OS CLI exposes an advisory CI plan", () => {
  const result = spawnSync(
    process.execPath,
    ["scripts/universal-release-plan.mjs", "--ci-plan"],
    { input: JSON.stringify(request()), encoding: "utf8", timeout: 10_000 },
  );
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).profile, "fast-pr");
  assert.equal(JSON.parse(result.stdout).authorization, "NONE");
});
