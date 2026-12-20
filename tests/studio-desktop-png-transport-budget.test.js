import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const helper = path.join(
  import.meta.dirname,
  "..",
  "scripts",
  "windows",
  "PROJECT-DESKTOP-UI.ps1",
);
const source = fs.readFileSync(helper, "utf8");

test("Studio capture has a transport-sized private PNG envelope", () => {
  assert.match(source, /function EncodeBoundedStudioPng\(/);
  assert.match(source, /\$step -le 7/);
  assert.match(source, /\$png\.Length -le 1200000/);
  assert.match(source, /\$memory=EncodeBoundedStudioPng \$bitmap/);
  assert.match(source, /DESKTOP_CAPTURE_TRANSPORT_BUDGET/);
  assert.match(
    source,
    /\$again=VerifyApprovedHandle \$Target.Handle \$Path \(AssertInteractive\)/,
  );
  assert.match(source, /\$again.Handle -eq \$Target.Handle/);
  assert.match(source, /\$again.Pid -eq \$Target.Pid/);
  assert.match(source, /\$again.Started -eq \$Target.Started/);
  assert.match(source, /DESKTOP_CAPTURE=LOCAL_PNG_ONLY/);
  assert.match(source, /DESKTOP_SCREENSHOT_TRANSFER=NOT_ATTEMPTED/);
  assert.doesNotMatch(source, /SendInput|mouse_event|keybd_event/);
  const readerPath = path.join(
    import.meta.dirname,
    "..",
    "src",
    "studio-desktop-evidence.js",
  );
  if (fs.existsSync(readerPath)) {
    assert.match(
      fs.readFileSync(readerPath, "utf8"),
      /STUDIO_IMAGE_MAX_BYTES = 1200000/,
    );
  }
});

test(
  "Windows converts an oversized app bitmap into an actual bounded PNG",
  { skip: process.platform !== "win32" },
  () => {
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-File",
        "tests/fixtures/studio-desktop-png-preview.ps1",
      ],
      {
        timeout: 30000,
        cwd: process.cwd(),
        encoding: "utf8",
        windowsHide: true,
      },
    );
    assert.equal(
      result.status,
      0,
      "Native PNG preview must be bounded without arbitrary desktop capture",
    );
  },
);
