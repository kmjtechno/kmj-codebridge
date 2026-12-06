import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const native = path.resolve(here, "../scripts/windows/native-supervisor-v2");
const cmake = fs.readFileSync(path.join(native, "CMakeLists.txt"), "utf8");
// Only lexical source defense-in-depth: even address-of function pointers
// and GetProcAddress string names are blocked. Independent Win32 review
// must still inspect generated/linked modules and actual runtime behavior.
const forbiddenLaunch =
  /\b(?:CreateProcess(?:AsUser[AW]?|WithToken[AW]?|WithLogon[AW]?|[AW])?|WTSQueryUserToken|ShellExecute(?:Ex)?[AW]?|WinExec|NtCreateUserProcess|ZwCreateUserProcess)\b/;

function nativeProductionSources() {
  // Scan BOTH compiled native targets, not merely the top-level Supervisor.
  // The separate process-custody library must not become an owner-launch
  // escape hatch. Fixtures are excluded, never production modules.
  const sources = [];
  for (const relative of ["", "process-custody"]) {
    for (const name of fs.readdirSync(path.join(native, relative))) {
      if (
        /\.(?:c|cpp|h|hpp)$/.test(name) &&
        !/_test\.(?:c|cpp|h|hpp)$/.test(name)
      ) {
        sources.push(path.join(relative, name));
      }
    }
  }
  return sources.sort();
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
  assert.ok(
    nativeProductionSources().includes(
      path.join("process-custody", "process_custody.cpp"),
    ),
    "process-custody implementation must be covered by the no-launch scan",
  );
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
  // Review PR #1521's extra omission controls: an address-of reference,
  // a dynamically resolved literal and decltype must be detected too.
  assert.match("auto forbidden = &CreateProcessAsUserW;", forbiddenLaunch);
  assert.match(
    'GetProcAddress(kernel32, "CreateProcessAsUserW")',
    forbiddenLaunch,
  );
  assert.match("decltype(&WTSQueryUserToken)", forbiddenLaunch);
});
