import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Keep the same discovery and hard deadline. A stalled CI runner must still
// fail, but distinguish interpreter startup from a test/import/filesystem hang.
// The watchdog prints only Python stack coordinates; it never continues a
// failed assertion, changes recovery gates or dumps local variable contents.
const PYTHON_RUNNER = String.raw`
import faulthandler
import sys

print("LEGACY_RECOVERY_PYTHON_READY version=" + ".".join(map(str, sys.version_info[:3]))
      + " platform=" + sys.platform, file=sys.stderr, flush=True)
faulthandler.dump_traceback_later(45, repeat=False, exit=False)
try:
    import unittest
    program = unittest.main(module=None, argv=[
        "unittest", "discover", "-s", "tests", "-p",
        "test_owner_recover_legacy_signed17.py", "-v",
    ], exit=False)
finally:
    faulthandler.cancel_dump_traceback_later()
sys.exit(0 if program.result.testsRun > 0 and program.result.wasSuccessful() else 1)
`;

function boundedOutput(value) {
  const text = value ?? "";
  return text.length <= 16_384
    ? text
    : text.slice(0, 1024) + "\n[output truncated]\n" + text.slice(-15_360);
}

test("legacy signed14/17 recovery preserves the running release and effective environment", () => {
  const started = performance.now();
  const result = spawnSync("python3", ["-I", "-B", "-u", "-c", PYTHON_RUNNER], {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const diagnostics = [
    `LEGACY_RECOVERY_PROCESS elapsedMs=${Math.round(performance.now() - started)} error=${result.error?.code ?? "none"} status=${result.status} signal=${result.signal}`,
    "stdout:",
    boundedOutput(result.stdout),
    "stderr:",
    boundedOutput(result.stderr),
  ].join("\n");
  assert.ok(!result.error, diagnostics);
  assert.equal(result.signal, null, diagnostics);
  assert.equal(result.status, 0, diagnostics);
  assert.match(output, /LEGACY_RECOVERY_PYTHON_READY version=/, diagnostics);
  assert.match(output, /Ran [1-9][0-9]* tests? in /, diagnostics);
  assert.match(output, /\bOK\b/, diagnostics);
});
