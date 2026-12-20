import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { fixedDormantFinalizeWorkspace } from "../scripts/windows/finalize-native-dormant-runtime.mjs";

const script = fileURLToPath(
  new URL(
    "../scripts/windows/finalize-native-dormant-runtime.mjs",
    import.meta.url,
  ),
);

test("owner finalizer derives a fixed protected machine directory", () => {
  assert.equal(
    fixedDormantFinalizeWorkspace("C:\\Program Files"),
    "C:\\Program Files\\KMJ-CodeBridge-SignedUpdate",
  );
  for (const candidate of [
    "",
    ".",
    "..",
    "C:\\",
    "C:\\Other",
    "C:\\Program Files\\..",
    "\\\\server\\share\\Program Files",
    "C:Program Files",
  ]) {
    assert.throws(
      () => fixedDormantFinalizeWorkspace(candidate),
      /WINDOWS_DORMANT_FINALIZE_ENTRYPOINT_UNVERIFIED/,
    );
  }
});

test("owner finalizer requires a Windows x64 Node 24 owner-local invocation", (t) => {
  if (process.platform === "win32")
    return t.skip(
      "Windows testing requires independent local owner enrollment",
    );
  const result = spawnSync(
    process.execPath,
    [script, "--owner-approves-retained-runtime-finalization"],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(result.status, 2);
  assert.equal(
    result.stdout.trim(),
    "WINDOWS_DORMANT_RUNTIME_FINALIZATION=BLOCKED",
  );
});
