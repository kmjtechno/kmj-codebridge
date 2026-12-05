import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

test(
  "Windows owner token and later default threads resist same-owner mutation",
  { skip: process.platform !== "win32" },
  (t) => {
    const build = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-owner-security-"));
    t.after(() => fs.rmSync(build, { recursive: true, force: true }));
    function run(exe, args) {
      const result = spawnSync(exe, args, {
        encoding: "utf8",
        shell: false,
        timeout: 120000,
        maxBuffer: 1024 * 1024,
      });
      assert.equal(
        result.status,
        0,
        String(result.stdout) + String(result.stderr),
      );
    }
    run("cmake", [
      "-S",
      "scripts/windows/native-supervisor-v2/owner-launch-custody",
      "-B",
      build,
      "-DCMAKE_BUILD_TYPE=Release",
    ]);
    run("cmake", ["--build", build, "--config", "Release", "--parallel", "2"]);
    run("ctest", ["--test-dir", build, "-C", "Release", "--output-on-failure"]);
  },
);
