import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  planStudioQa,
  classifyStudioTestInventory,
  requireStudioFullReleaseInventory,
  validateStudioLane,
} from "../scripts/studio-exact-head-qa.mjs";

test("exact Studio Qt plan is bounded and never targets the shared root", () => {
  const stages = planStudioQa({
    cmake: "cmake",
    ctest: "ctest",
    qt: "Qt",
    build: "lane-build",
  });
  assert.deepEqual(
    stages.map((stage) => stage.name),
    ["configure", "build", "ctest"],
  );
  assert.deepEqual(stages[0].args.slice(0, 4), ["-S", ".", "-B", "lane-build"]);
  assert.ok(stages[2].args.includes("--no-tests=error"));
  assert.ok(
    stages[2].args.includes(
      "^(desktop-smoke|independent-engine|media-control|measured-fisheye|measured-surface|camera-login-store|measured-surface-replay|recovery-storage|shared-surface-solver|shipping-camera-vault)$",
    ),
  );
});

test("full Studio QA cannot claim PASS for 3/10 or 5/10 registered suites", () => {
  const core = ["desktop-smoke", "independent-engine", "media-control"];
  const measured = ["measured-fisheye", "measured-surface"];
  const release = [
    "camera-login-store",
    "measured-surface-replay",
    "recovery-storage",
    "shared-surface-solver",
    "shipping-camera-vault",
  ];
  const inventory = (names) => ({ tests: names.map((name) => ({ name })) });
  for (const names of [core, [...core, ...measured]]) {
    const coverage = classifyStudioTestInventory(inventory(names));
    assert.throws(
      () => requireStudioFullReleaseInventory(coverage),
      /STUDIO_QA_FULL_RELEASE_INVENTORY_REQUIRED/,
    );
  }
  assert.equal(
    requireStudioFullReleaseInventory(
      classifyStudioTestInventory(
        inventory([...core, ...measured, ...release]),
      ),
    ),
    10,
  );
  const source = fs.readFileSync("scripts/studio-exact-head-qa.mjs", "utf8");
  assert.match(source, /requireStudioFullReleaseInventory\(coverage\);/);
  assert.match(source, /STUDIO_EXACT_QA_REQUIRED_TESTS=10/);
});

test("exact Studio QA refuses shared checkouts and preexisting build output", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "studio-exact-qa-"));
  try {
    const state = path.join(temp, "state");
    const lane = path.join(
      state,
      "isolated-worktrees",
      "kmj-calibration-studio",
      "exact-fixture",
    );
    fs.mkdirSync(lane, { recursive: true });
    fs.writeFileSync(path.join(lane, ".git"), "gitdir: fixture");
    fs.writeFileSync(path.join(lane, "CMakeLists.txt"), "fixture");
    const result = validateStudioLane({ cwd: lane, state });
    assert.equal(result.cwd, fs.realpathSync(lane));
    assert.throws(
      () => validateStudioLane({ cwd: temp, state }),
      /STUDIO_QA_EXACT_LANE_REQUIRED/,
    );
    fs.mkdirSync(result.build);
    assert.throws(
      () => validateStudioLane({ cwd: lane, state }),
      /STUDIO_QA_BUILD_EXISTS/,
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("Studio exact QA distinguishes legacy and measured offline coverage", () => {
  const core = ["desktop-smoke", "independent-engine", "media-control"];
  const inventory = (names) => ({ tests: names.map((name) => ({ name })) });
  assert.equal(classifyStudioTestInventory(inventory(core)), "NOT_REGISTERED");
  assert.equal(
    classifyStudioTestInventory(
      inventory([...core, "measured-fisheye", "measured-surface"]),
    ),
    "REGISTERED",
  );
  for (const names of [
    [...core, "measured-fisheye"],
    [...core, "measured-surface"],
    [...core, "hardware-scan"],
    [...core, "desktop-smoke"],
    core.slice(1),
  ]) {
    assert.throws(
      () => classifyStudioTestInventory(inventory(names)),
      /STUDIO_QA_TEST_INVENTORY_REJECTED/,
    );
  }
  assert.throws(
    () => classifyStudioTestInventory({ tests: [{ name: null }] }),
    /STUDIO_QA_TEST_INVENTORY_REJECTED/,
  );
});

test("required Studio tests cannot be disabled, skipped or mask failures", () => {
  const core = ["desktop-smoke", "independent-engine", "media-control"];
  const inventory = (property) => ({
    tests: core.map((name) => ({
      name,
      properties: name === "media-control" ? [property] : [],
    })),
  });
  for (const property of [
    { name: "DISABLED", value: true },
    { name: "SKIP_RETURN_CODE", value: 1 },
    { name: "SKIP_REGULAR_EXPRESSION", value: ["SKIP"] },
    { name: "DISABLED", value: "false" },
    { name: "WILL_FAIL", value: true },
    { name: "WILL_FAIL", value: "false" },
    { name: "PASS_REGULAR_EXPRESSION", value: ["PASS"] },
    null,
  ]) {
    assert.throws(
      () => classifyStudioTestInventory(inventory(property)),
      /STUDIO_QA_TEST_INVENTORY_REJECTED/,
    );
  }
  for (const name of ["DISABLED", "WILL_FAIL"]) {
    assert.equal(
      classifyStudioTestInventory(inventory({ name, value: false })),
      "NOT_REGISTERED",
    );
  }
});

test("current release suite is all-or-nothing; legacy QA is not release coverage", () => {
  const core = ["desktop-smoke", "independent-engine", "media-control"];
  const measured = ["measured-fisheye", "measured-surface"];
  const release = [
    "camera-login-store",
    "measured-surface-replay",
    "recovery-storage",
    "shared-surface-solver",
    "shipping-camera-vault",
  ];
  const inventory = (names) => ({ tests: names.map((name) => ({ name })) });
  const full = [...core, ...measured, ...release];
  assert.equal(
    classifyStudioTestInventory(inventory(full)),
    "FULL_RELEASE_INVENTORY",
  );
  for (const name of release) {
    assert.throws(
      () =>
        classifyStudioTestInventory(inventory(full.filter((n) => n !== name))),
      /STUDIO_QA_TEST_INVENTORY_REJECTED/,
    );
  }
  for (const names of [
    [...core, ...release],
    [...full, "hardware-scan"],
  ]) {
    assert.throws(
      () => classifyStudioTestInventory(inventory(names)),
      /STUDIO_QA_TEST_INVENTORY_REJECTED/,
    );
  }
});
