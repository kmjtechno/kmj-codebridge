import test from "node:test";
import assert from "node:assert/strict";
import { diagnoseReleaseChecks } from "../scripts/production/elite-release-ci-diagnostic.mjs";
import { REQUIRED_RELEASE_CHECKS } from "../scripts/release-ci-gate.mjs";

const revision = "a".repeat(40);
function fixture() {
  const check_runs = REQUIRED_RELEASE_CHECKS.map((name, index) => ({
    id: index + 1,
    name,
    head_sha: revision,
    app: { slug: "github-actions" },
    status: "completed",
    conclusion: "success",
  }));
  return { total_count: check_runs.length, check_runs };
}

test("strict CI diagnosis passes only the existing release gate", () => {
  const result = diagnoseReleaseChecks(fixture(), revision);
  assert.equal(result.ready, true);
  assert.deepEqual(result.blockers, []);
  assert.deepEqual(result.missing, []);
});

test("success with in-progress status remains blocked", () => {
  const response = fixture();
  response.check_runs[0].status = "in_progress";
  const result = diagnoseReleaseChecks(response, revision);
  assert.equal(result.ready, false);
  assert.equal(result.reason, "CI_INCOMPLETE_OR_RED");
  assert.deepEqual(result.blockers, [
    {
      id: 1,
      name: "registry_manifest",
      trusted: true,
      status: "in_progress",
      conclusion: "success",
    },
  ]);
});

test("untrusted app and duplicate red run cannot be ignored", () => {
  const response = fixture();
  response.check_runs.push({
    ...response.check_runs[0],
    id: 10,
    app: { slug: "external-app" },
    conclusion: "failure",
  });
  response.total_count++;
  const result = diagnoseReleaseChecks(response, revision);
  assert.equal(result.ready, false);
  assert.equal(result.reason, "CI_SOURCE_OR_APP_UNTRUSTED");
  assert.equal(result.blockers[0].trusted, false);
});

test("incomplete evidence cannot pass or disclose raw check metadata", () => {
  const response = fixture();
  response.total_count++;
  assert.equal(diagnoseReleaseChecks(response, revision).ready, false);
  response.total_count--;
  response.check_runs[0].name = "arbitrary private metadata";
  response.check_runs[0].status = "unknown private metadata";
  const result = diagnoseReleaseChecks(response, revision);
  assert.equal(result.ready, false);
  assert.deepEqual(result.missing, ["registry_manifest"]);
  assert.equal(result.blockers[0].name, "other");
  assert.equal(result.blockers[0].status, "unknown");
});
