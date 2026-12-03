import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readOfflineFirstInstallBundle } from "../scripts/windows/provision-native-first-install.mjs";

test("missing or invalid owner bundle is not admitted", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-native-bundle-"));
  try {
    assert.throws(() => readOfflineFirstInstallBundle(root));
    fs.writeFileSync(path.join(root, "owner-enrollment.json"), "{}");
    assert.throws(
      () => readOfflineFirstInstallBundle(root),
      /WINDOWS_NATIVE_OWNER_GRANT_UNVERIFIED/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
