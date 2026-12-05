import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const native = path.resolve(here, "../scripts/windows/native-supervisor-v2");
const cmake = fs.readFileSync(path.join(native, "CMakeLists.txt"), "utf8");
// Only a static direct-call guard: independent Win32 review must still
// inspect dynamically loaded APIs, exported wrappers and actual runtime.
const forbiddenLaunch =
  /\b(?:CreateProcess(?:AsUser[AW]?|WithToken[AW]?|WithLogon[AW]?|[AW])?|WTSQueryUserToken|ShellExecute(?:Ex)?[AW]?|WinExec|NtCreateUserProcess|ZwCreateUserProcess)\s*\(/;

function nativeProductionSources() {
  return fs
    .readdirSync(native)
    .filter(
      (name) =>
        /\.(?:c|cpp|h|hpp)$/.test(name) &&
        !/_test\.(?:c|cpp|h|hpp)$/.test(name),
    )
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
  for (const entrypoint of [
    "WTSQueryUserToken(session, token)",
    "CreateProcessW(image, command, args)",
    "CreateProcess(image, command, args)",
    "CreateProcessWithLogonW(user, domain, password)",
    "CreateProcessWithTokenW(token, flags, image)",
    "ShellExecuteExW(details)",
    "ShellExecuteW(window, verb, image)",
    "WinExec(command, flags)",
    "NtCreateUserProcess(process, thread)",
    "ZwCreateUserProcess(process, thread)",
  ]) {
    assert.match(entrypoint, forbiddenLaunch);
  }
});
