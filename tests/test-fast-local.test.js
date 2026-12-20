import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { localTestPlan } from "../scripts/test-fast-local.js";

test("local tests reuse compiled modules but never select fewer tests", () => {
  const root = path.resolve("fixture");
  const plan = localTestPlan({
    root,
    env: {
      NODE_COMPILE_CACHE: "/foreign",
      NODE_COMPILE_CACHE_PORTABLE: "1",
      NODE_COMPILE_CACHE_READONLY: "1",
      EXAMPLE: "kept",
    },
  });
  assert.equal(plan.cached, true);
  assert.equal(
    plan.env.NODE_COMPILE_CACHE,
    path.join(root, "node_modules", ".cache", "kmj-node-compile"),
  );
  assert.equal(plan.env.NODE_COMPILE_CACHE_PORTABLE, undefined);
  assert.equal(plan.env.NODE_COMPILE_CACHE_READONLY, undefined);
  assert.equal(plan.env.EXAMPLE, "kept");
  assert.deepEqual(plan.args, [
    "--test",
    "--test-concurrency=2",
    "tests/*.test.js",
  ]);
});

test("cold, CI, coverage and custom runtime flags disable compile caching", () => {
  for (const key of [
    "CI",
    "GITHUB_ACTIONS",
    "NODE_V8_COVERAGE",
    "NODE_OPTIONS",
    "node_disable_compile_cache",
  ]) {
    const plan = localTestPlan({
      root: process.cwd(),
      env: { [key]: "1", NODE_COMPILE_CACHE: "/foreign" },
    });
    assert.equal(plan.cached, false);
    assert.equal(plan.env.NODE_COMPILE_CACHE, undefined);
    assert.equal(plan.env.NODE_DISABLE_COMPILE_CACHE, "1");
  }
  assert.equal(
    localTestPlan({ root: process.cwd(), env: {}, cold: true }).cached,
    false,
  );
});

test("warm local test runs execute changed code and propagate failures", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-local-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "tests"));
  const script = fileURLToPath(
    new URL("../scripts/test-fast-local.js", import.meta.url),
  );
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      /^(CI|GITHUB_ACTIONS|NODE_V8_COVERAGE|NODE_OPTIONS|NODE_DISABLE_COMPILE_CACHE|NODE_TEST_CONTEXT)$/i.test(
        key,
      )
    )
      delete env[key];
  }
  const file = path.join(root, "tests", "fixture.test.js");
  fs.writeFileSync(
    file,
    'require("node:fs").appendFileSync("receipt.txt", "run\\n");\n',
  );
  const run = () =>
    spawnSync(process.execPath, [script], {
      cwd: root,
      env,
      encoding: "utf8",
      timeout: 20000,
    });
  for (let i = 0; i < 2; i++) {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /COMPILE_CACHE=REQUESTED/);
  }
  assert.equal(
    fs.readFileSync(path.join(root, "receipt.txt"), "utf8"),
    "run\nrun\n",
  );
  fs.appendFileSync(file, 'throw Error("intentional failure");\n');
  assert.equal(run().status, 1);
  assert.equal(
    fs.readFileSync(path.join(root, "receipt.txt"), "utf8"),
    "run\nrun\nrun\n",
  );
});
