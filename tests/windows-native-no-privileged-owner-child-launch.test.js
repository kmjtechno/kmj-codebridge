import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const native = path.resolve(here, "../scripts/windows/native-supervisor-v2");
const cmake = fs.readFileSync(path.join(native, "CMakeLists.txt"), "utf8");
const forbiddenLaunch =
  /\b(?:CreateProcessAsUser[AW]?|CreateProcessWithTokenW|CreateProcessWithLogonW|WTSQueryUserToken)\s*\(/;

function nativeProductionSources() {
  return fs
    .readdirSync(native)
    .filter((name) => /\.(?:cpp|hpp)$/.test(name) && !/_test\.cpp$/.test(name))
    .sort();
}

test("Native V2 excludes blocked child launch from production", () => {
  assert.match(
    cmake,
    /add_executable\(kmj-supervisor-v2 native_supervisor_entry\.cpp\)/,
  );
  assert.match(
    cmake,
    /target_link_libraries\(kmj-supervisor-v2 PRIVATE kmj_supervisor_core\)/,
  );
  assert.doesNotMatch(
    cmake,
    /owner[-_]launch[-_]custody|owner_launch_security/i,
  );
  assert.ok(nativeProductionSources().length >= 16);
});

test("Native V2 does not call privileged owner-session launch APIs", () => {
  for (const filename of nativeProductionSources()) {
    const source = fs.readFileSync(path.join(native, filename), "utf8");
    assert.doesNotMatch(source, forbiddenLaunch, filename);
  }
  // Negative control makes sure the pattern catches future unsafe calls.
  assert.match("CreateProcessAsUserW(token, image, args)", forbiddenLaunch);
  assert.match("WTSQueryUserToken(session, token)", forbiddenLaunch);
  // Alternate invocation forms must not evade the regression. These are
  // inert source strings, not actual Windows calls or an installed launcher.
  assert.match("auto forbidden = &CreateProcessAsUserW;", forbiddenLaunch);
  assert.match(
    'GetProcAddress(kernel32, "CreateProcessAsUserW")',
    forbiddenLaunch,
  );
  assert.match("decltype(&WTSQueryUserToken)", forbiddenLaunch);
});
