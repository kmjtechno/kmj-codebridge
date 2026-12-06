import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const native = path.resolve(here, "../scripts/windows/native-supervisor-v2");
const cmake = fs.readFileSync(path.join(native, "CMakeLists.txt"), "utf8");
// Recursive lexical source defense-in-depth plus a separate required linked
// PE import CI check. Both remain insufficient to attest runtime identity or
// dynamically resolved indirect Windows APIs without qualified Win32 review.
const forbiddenLaunch =
  /\b(?:CreateProcess(?:AsUser[AW]?|WithToken[AW]?|WithLogon[AW]?|[AW])?|WTSQueryUserToken|ShellExecute(?:Ex)?[AW]?|WinExec|NtCreateUserProcess|ZwCreateUserProcess|RtlCreateUserProcess|CreateRemoteThread(?:Ex)?|NtCreateThreadEx)\b/;

function nativeProductionSources() {
  // A new nested native target or vendored C/C++ source must not escape this
  // guard because it was placed outside the original shallow directory scan.
  const sources = [];
  const visit = (relative) => {
    for (const entry of fs.readdirSync(path.join(native, relative), {
      withFileTypes: true,
    })) {
      const child = path.join(relative, entry.name);
      assert.equal(
        entry.isSymbolicLink(),
        false,
        "native source alias blocked",
      );
      if (entry.isDirectory()) {
        visit(child);
      } else if (
        entry.isFile() &&
        /\.(?:c|cpp|h|hpp)$/.test(entry.name) &&
        !/_test\.(?:c|cpp|h|hpp)$/.test(entry.name)
      ) {
        sources.push(child);
      }
    }
  };
  visit("");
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
  assert.ok(
    nativeProductionSources().includes(path.join("third_party", "tweetnacl.c")),
    "nested native dependency must not escape the no-launch scan",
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
    "RtlCreateUserProcess(params)",
    "CreateRemoteThread(proc, attr)",
    "CreateRemoteThreadEx(proc, attr)",
    "NtCreateThreadEx(proc, params)",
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

test("Windows CI checks compiled native PE imports with live negative controls", () => {
  const ci = fs.readFileSync(
    path.resolve(here, "../.github/workflows/ci.yml"),
    "utf8",
  );
  const script = fs.readFileSync(
    path.resolve(
      here,
      "../scripts/windows/VERIFY-NATIVE-NO-OWNER-LAUNCH-IMPORTS.ps1",
    ),
    "utf8",
  );
  assert.match(
    ci,
    /Reject privileged owner launch imports in built native binaries/,
  );
  assert.match(ci, /VERIFY-NATIVE-NO-OWNER-LAUNCH-IMPORTS\.ps1 -SelfTest/);
  assert.match(ci, /VERIFY-NATIVE-NO-OWNER-LAUNCH-IMPORTS\.ps1\s*\n/);
  assert.match(script, /kmj-supervisor-v2\.exe/);
  assert.match(script, /kmj-supervisorctl\.exe/);
  assert.match(script, /NATIVE_PRIVILEGED_OWNER_LAUNCH_IMPORT_FORBIDDEN/);
  assert.match(script, /NATIVE_PE_IMPORT_EVIDENCE_MISSING/);
  assert.match(script, /NATIVE_IMPORT_GATE_NEGATIVE_CONTROL_BYPASSED/);
  assert.match(
    script,
    /Microsoft\.VisualStudio\.Component\.VC\.Tools\.x86\.x64/,
  );
  assert.doesNotMatch(script, /\b(?:Start|Stop|New|Remove)-Service\b/i);
});
