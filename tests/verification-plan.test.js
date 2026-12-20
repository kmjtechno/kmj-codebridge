import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createDispatcher, selectVerificationPlan } from "../src/tools.js";
import { preCodingDiagnostics } from "../src/pre-coding-diagnostics.js";
import { ProjectFiles } from "../src/policy.js";

test("smart verification selects targeted gates for source changes", () => {
  const plan = selectVerificationPlan({
    changedPaths: ["src/app.ts", "tests/app.test.ts"],
    gates: ["build", "e2e", "lint", "unit", "typecheck"],
    environment: { stacks: ["node"], frameworks: ["react"] },
  });

  assert.equal(plan.mode, "targeted");
  assert.deepEqual(plan.recommendedGates, ["lint", "typecheck", "unit", "e2e"]);
  assert.deepEqual(plan.fullGates, [
    "build",
    "e2e",
    "lint",
    "typecheck",
    "unit",
  ]);
  assert.equal(plan.requireFullBeforeRelease, true);
  assert.deepEqual(plan.reasonCodes, ["SOURCE_CHANGE", "TEST_CHANGE"]);
  assert.deepEqual(plan.stacks, ["node"]);
  assert.deepEqual(plan.frameworks, ["react"]);
});

test("smart verification escalates config, CI and unknown scope to all gates", () => {
  const gates = ["build", "lint", "unit"];
  const config = selectVerificationPlan({
    changedPaths: ["package-lock.json"],
    gates,
  });
  assert.equal(config.mode, "full");
  assert.deepEqual(config.recommendedGates, gates);
  assert.deepEqual(config.reasonCodes, ["CONFIG_OR_DEPENDENCY_CHANGE"]);

  const ci = selectVerificationPlan({
    changedPaths: [".github/workflows/ci.yml"],
    gates,
  });
  assert.equal(ci.mode, "full");
  assert.deepEqual(ci.recommendedGates, gates);
  assert.deepEqual(ci.reasonCodes, ["CI_CHANGE"]);

  const unknown = selectVerificationPlan({
    changedPaths: [],
    gates,
    gitAvailable: false,
  });
  assert.equal(unknown.mode, "full");
  assert.deepEqual(unknown.recommendedGates, gates);
  assert.deepEqual(unknown.reasonCodes, ["CHANGE_SCOPE_UNKNOWN"]);
});

test("smart verification reports no configured gates without inventing commands", () => {
  const plan = selectVerificationPlan({
    changedPaths: ["src/app.js"],
    gates: [],
  });
  assert.equal(plan.mode, "unavailable");
  assert.deepEqual(plan.recommendedGates, []);
  assert.deepEqual(plan.fullGates, []);
  assert.deepEqual(plan.reasonCodes, ["NO_CONFIGURED_GATES"]);
});

test("verification plan reads bounded Git change classes without exposing paths", async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cb-verification-plan-"));
  const root = path.join(base, "project");
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(
    path.join(root, "src", "app.js"),
    "export const value = 1;\n",
  );
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ dependencies: { react: "19.0.0" } }),
  );
  execFileSync("git", ["init"], { cwd: root, stdio: "pipe" });
  execFileSync("git", ["add", "."], { cwd: root, stdio: "pipe" });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "baseline",
    ],
    { cwd: root, stdio: "pipe" },
  );
  fs.writeFileSync(
    path.join(root, "src", "app.js"),
    "export const value = 2;\n",
  );

  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  const runner = { maxConcurrent: 1 };
  const dispatch = createDispatcher(
    {
      id: "d1",
      stateDir: path.join(base, "state"),
      projects: [
        {
          id: "p1",
          root,
          writable: true,
          gates: {
            build: { command: "unused", args: [], timeoutMs: 1000 },
            lint: { command: "unused", args: [], timeoutMs: 1000 },
            unit: { command: "unused", args: [], timeoutMs: 1000 },
          },
          commands: {},
        },
      ],
    },
    runner,
    () => ({
      features: ["read", "write", "execute"],
      limits: { concurrent_jobs: 2 },
    }),
  );

  const result = await dispatch(
    "verification_plan",
    { device: "d1", project: "p1" },
    ["read"],
  );

  assert.equal(result.gitAvailable, true);
  assert.equal(result.changesTruncated, false);
  assert.equal(result.mode, "targeted");
  assert.equal(result.changeCount, 1);
  assert.deepEqual(result.changeClasses, {
    source: 1,
    tests: 0,
    docs: 0,
    config: 0,
    ci: 0,
    assets: 0,
    other: 0,
  });
  assert.deepEqual(result.recommendedGates, ["lint", "unit"]);
  assert.deepEqual(result.fullGates, ["build", "lint", "unit"]);
  assert.equal(result.requireFullBeforeRelease, true);
  assert.deepEqual(result.stacks, ["node"]);
  assert.deepEqual(result.frameworks, ["react"]);
  assert.equal(JSON.stringify(result).includes("src/app.js"), false);
});

test("polyglot executable changes receive early configured source checks", () => {
  const plan = selectVerificationPlan({
    changedPaths: [
      "src/agent.mjs",
      "src/worker.cjs",
      "src/model.mts",
      "src/types.cts",
      "native/reader.cxx",
      "native/reader.hxx",
      "python/stubs.pyi",
      "docs/examples/executable.js",
    ],
    gates: ["build", "lint", "unit", "security_scan"],
  });
  assert.equal(plan.mode, "targeted");
  assert.equal(plan.changeClasses.source, 8);
  assert.deepEqual(plan.recommendedGates, ["lint", "security_scan", "unit"]);
  assert.equal(plan.requireFullBeforeRelease, true);
});

test("polyglot build, CI and operational changes retain full verification", () => {
  const gates = ["build", "lint", "security_scan", "unit"];
  for (const changedPath of [
    "uv.lock",
    "poetry.lock",
    "native/CMakeLists.txt",
    "native/CMakePresets.json",
    "native/build.cmake",
    "packages/client/vite.config.mjs",
    "tsconfig.build.json",
    "requirements-dev.txt",
    ".gitlab-ci.yml",
    "scripts/release.mjs",
    "docs/build-metadata.json",
  ]) {
    const result = selectVerificationPlan({
      changedPaths: [changedPath],
      gates,
    });
    assert.equal(result.mode, "full", changedPath);
    assert.deepEqual(result.recommendedGates, gates, changedPath);
  }
});

test("pre-coding diagnostics return bounded findings, never raw source", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-preflight-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "package.json"), '{"private":');
  fs.writeFileSync(
    path.join(root, "app.js"),
    ["normal", "<<<<<<< private-branch-name", "=======", ">>>>>>> other"].join(
      "\n",
    ),
  );
  fs.writeFileSync(path.join(root, ".env"), "PRIVATE_FIXTURE");
  const result = preCodingDiagnostics(new ProjectFiles(root), [
    "package.json",
    "app.js",
    ".env",
    "../outside",
  ]);
  assert.equal(result.checked, 2);
  assert.equal(result.issueCount, 3);
  assert.equal(result.incomplete, true);
  assert.equal(result.nextAction, "REVIEW_FINDINGS");
  assert.deepEqual(result.observations[0].issues, [
    { code: "STRICT_MANIFEST_JSON_INVALID" },
  ]);
  assert.deepEqual(result.observations[1].issues, [
    { code: "POSSIBLE_MERGE_MARKER", line: 2 },
    { code: "POSSIBLE_MERGE_MARKER", line: 4 },
  ]);
  assert.match(result.observations[1].sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(result.observations[2], {
    index: 2,
    status: "NOT_INSPECTED",
  });
  assert.equal(result.releaseAuthorized, false);
  assert.equal(result.syntaxVerified, false);
  assert.equal(result.testsExecuted, false);
  const raw = JSON.stringify(result);
  for (const forbidden of ["PRIVATE_FIXTURE", "private-branch-name", ".env"])
    assert.ok(!raw.includes(forbidden));
  assert.throws(
    () => preCodingDiagnostics(new ProjectFiles(root), Array(9).fill("app.js")),
    /INVALID_PRECODING_PATHS/,
  );
});
