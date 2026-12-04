import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import githubAnnotationsReporter from "../scripts/github-annotations-reporter.mjs";

async function collect(events) {
  async function* source() {
    for (const event of events) yield event;
  }
  const output = [];
  for await (const line of githubAnnotationsReporter(source()))
    output.push(line);
  return output;
}

test("failing tests become bounded GitHub error annotations", async () => {
  const lines = await collect([
    {
      type: "test:fail",
      data: {
        name: "deliberate failure",
        file: "C:\\repo\\tests\\example.test.js",
        line: 12,
        details: {
          error: Object.assign(
            new Error("Expected values to be strictly equal"),
            {
              code: "ERR_ASSERTION",
              expected: 2,
              actual: 1,
            },
          ),
        },
      },
    },
    { type: "test:pass", data: { name: "fine" } },
  ]);
  assert.equal(lines.length, 1);
  assert.match(
    lines[0],
    /^::error file=tests\/example\.test\.js,line=12,title=Test failed::deliberate failure/,
  );
  assert.match(lines[0], /expected=2/);
  assert.match(lines[0], /actual=1/);
  assert.equal(lines[0].split("\n").length, 2);
  assert.ok(lines[0].length < 700);
});

test("annotation reporter bounds failures, escapes control characters, and refuses suite failures", async () => {
  const failures = Array.from({ length: 12 }, (_, i) => ({
    type: "test:fail",
    data: {
      name: i === 0 ? "danger%\r\n::warning::" : `failure-${i}`,
      details: { error: new Error("failure") },
    },
  }));
  const output = await collect([
    { type: "test:fail", data: { details: { type: "suite" } } },
    ...failures,
  ]);
  assert.equal(output.length, 11);
  assert.ok(output[0].includes("%25%0D%0A"));
  assert.ok(output[0].startsWith("::error "));
  assert.match(output[10], /2 further failing tests/);
});

test("CI reports normal output and annotations from one failing test execution", () => {
  const workflow = fs.readFileSync(
    new URL("../.github/workflows/ci.yml", import.meta.url),
    "utf8",
  );
  const step = workflow.match(
    /^      - id: node_tests\r?\n        run: >-\r?\n((?:          [^\r\n]+\r?\n)+)/m,
  );
  assert.ok(step, "the required test step must use one Node invocation");
  const [command, ...args] = step[1].trim().split(/\s+/);
  assert.equal(command, "node");
  assert.ok(args.includes("--test"));
  assert.ok(args.includes("--test-concurrency=2"));
  assert.equal(args.at(-1), "tests/*.test.js");
  assert.doesNotMatch(workflow, /name: Annotate failing tests/);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-ci-reporters-"));
  try {
    fs.mkdirSync(path.join(root, "scripts"));
    fs.mkdirSync(path.join(root, "tests"));
    fs.copyFileSync(
      new URL("../scripts/github-annotations-reporter.mjs", import.meta.url),
      path.join(root, "scripts", "github-annotations-reporter.mjs"),
    );
    fs.writeFileSync(
      path.join(root, "tests", "fixture.test.js"),
      `const { appendFileSync } = require("node:fs");
const assert = require("node:assert/strict");
const test = require("node:test");
appendFileSync("executions.txt", "module\\n");
console.log("fixture normal output");
test("passing fixture", () => {
  appendFileSync("executions.txt", "pass\\n");
  assert.equal(1, 1);
});
test("failing fixture", () => {
  appendFileSync("executions.txt", "fail\\n");
  assert.equal("actual", "expected");
});
`,
    );
    const env = { ...process.env, FORCE_COLOR: "0" };
    // Start a real independent test runner, not another child of this runner.
    delete env.NODE_TEST_CONTEXT;
    delete env.NO_COLOR;
    const result = spawnSync(process.execPath, args, {
      cwd: root,
      env,
      encoding: "utf8",
      timeout: 15000,
      maxBuffer: 1024 * 1024,
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(
      fs.readFileSync(path.join(root, "executions.txt"), "utf8"),
      "module\npass\nfail\n",
      "both reporters must observe the same execution",
    );
    assert.match(result.stdout, /fixture normal output/);
    assert.match(result.stdout, /passing fixture/);
    assert.match(result.stdout, /failing fixture/);
    assert.match(result.stdout, /\bpass 1\b/);
    assert.match(result.stdout, /\bfail 1\b/);
    const annotations = result.stdout
      .split(/\r?\n/)
      .filter((line) => line.startsWith("::error "));
    assert.equal(annotations.length, 1, result.stdout);
    assert.match(
      annotations[0],
      /^::error file=tests\/fixture\.test\.js,line=\d+,title=Test failed::failing fixture/,
    );
    assert.match(annotations[0], /ERR_ASSERTION/);
    assert.match(annotations[0], /expected=expected/);
    assert.match(annotations[0], /actual=actual/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
