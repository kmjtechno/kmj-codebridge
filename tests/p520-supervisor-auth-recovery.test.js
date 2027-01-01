import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  windowsPipeRequestMac,
  windowsPipeResponseMac,
} from "../src/windows-pipe-auth.js";
import { challengeResponseRequest } from "../src/supervisor-client.js";

// This is the process-startup/fixture deadline, not the production pipe or
// HMAC deadline. Slow shared Windows runners can take longer to launch
// PowerShell; the real protocol timeouts and rejection assertions stay intact.
const FIXTURE_PROCESS_TIMEOUT_MS = 60_000;

const doctor = path.resolve(
  "scripts/windows/P520-SUPERVISOR-ONECLICK-DOCTOR.ps1",
);
const token = "disposable-fixture-token-never-an-enrollment-secret";

test(
  "PowerShell response MAC encoding matches Node for controls and UTF-16 edge cases",
  { skip: process.platform !== "win32" },
  (t) => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), "kmj-mac-vectors-"),
    );
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const vectors = [
      "",
      'Owner\'s <KMJ> & \\"path\\"',
      "हिन्दी",
      String.fromCodePoint(0x1f680),
      String.fromCharCode(...Array.from({ length: 32 }, (_, index) => index)),
      String.fromCharCode(0xd800),
      String.fromCharCode(0xdc00),
      "\\ud800",
    ];
    const data = path.join(directory, "vectors.json");
    fs.writeFileSync(data, JSON.stringify(vectors));
    const harness = path.join(directory, "vectors.ps1");
    fs.writeFileSync(
      harness,
      [
        "$ErrorActionPreference='Stop'",
        "$tokens=$null; $errors=$null",
        "$ast=[System.Management.Automation.Language.Parser]::ParseFile('" +
          doctor.replaceAll("'", "''") +
          "',[ref]$tokens,[ref]$errors)",
        "if ($errors.Count) { throw 'FIXTURE_PARSE_FAILED' }",
        "foreach ($function in $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $false)) { Invoke-Expression $function.Extent.Text }",
        "$hmac=[Security.Cryptography.HMACSHA256]::new()",
        "$hmac.Key=[Text.Encoding]::UTF8.GetBytes('" + token + "')",
        "$values=ConvertFrom-Json -InputObject ([IO.File]::ReadAllText('" +
          data.replaceAll("'", "''") +
          "'))",
        // PowerShell's JSON reader normalizes lone surrogates; construct the
        // exact UTF-16 code units to exercise the actual canonical encoder.
        "$values[5]=[string][char]0xd800; $values[6]=[string][char]0xdc00",
        "try { foreach ($value in $values) { Get-PipeMac $hmac @('kmj-pipe-response-v2', ('a'*32), ('b'*32), ('c'*64), [string]$value) } } finally { $hmac.Dispose() }",
      ].join("\n"),
    );
    const result = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-File", harness],
      {
        windowsHide: true,
        encoding: "utf8",
        timeout: FIXTURE_PROCESS_TIMEOUT_MS,
      },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(
      result.stdout.trim().split(/\r?\n/),
      vectors.map((value) =>
        windowsPipeResponseMac(
          token,
          "a".repeat(32),
          "b".repeat(32),
          "c".repeat(64),
          value,
        ),
      ),
    );
  },
);
async function probe(t, mode) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-doctor-auth-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const name = "kmj-doctor-test-" + randomBytes(8).toString("hex");
  const nonce = "a".repeat(32);
  const sockets = new Set();
  let requestVerified = false;
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.write(JSON.stringify({ nonce }) + "\n");
    let input = "";
    socket.on("data", (chunk) => {
      input += chunk;
      if (!input.endsWith("\n")) return;
      const request = JSON.parse(input);
      requestVerified =
        /^[a-f0-9]{32}$/.test(request.clientNonce ?? "") &&
        request.mac ===
          windowsPipeRequestMac(
            token,
            nonce,
            request.clientNonce,
            request.request,
          );
      if (mode === "unsigned") {
        socket.end(
          JSON.stringify({ ok: true, result: { fixtureVerified: true } }) +
            "\n",
        );
        return;
      }
      const payload = JSON.stringify({
        ok: true,
        result: {
          fixtureVerified: true,
          text: 'C:\\Owner\'s <KMJ> & \\"हिन्दी\\"\n\t',
        },
      });
      const mac = windowsPipeResponseMac(
        mode === "wrong-key" ? token + "-wrong" : token,
        nonce,
        mode === "replay" ? "b".repeat(32) : request.clientNonce,
        request.mac,
        payload,
      );
      socket.end(
        JSON.stringify({
          payload:
            mode === "tampered" ? payload.replace("true", "false") : payload,
          mac,
        }) + "\n",
      );
    });
  });
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen("\\\\.\\pipe\\" + name, resolve);
  });
  // Extract only real function definitions; never run the live doctor entrypoint.
  // Stub endpoint identity only inside this disposable protocol fixture.
  const harness = path.join(directory, "probe.ps1");
  fs.writeFileSync(
    harness,
    [
      "Set-StrictMode -Version Latest",
      "$ErrorActionPreference = 'Stop'",
      "$tokens=$null; $errors=$null",
      "$ast=[System.Management.Automation.Language.Parser]::ParseFile('" +
        doctor.replaceAll("'", "''") +
        "',[ref]$tokens,[ref]$errors)",
      "if ($errors.Count) { throw 'FIXTURE_PARSE_FAILED' }",
      "foreach ($function in $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $false)) { Invoke-Expression $function.Extent.Text }",
      "function Get-ExpectedPipeServer { return 'FIXTURE_IDENTITY' }",
      "$pipeName='" + name + "'",
      "try {",
      "$reply=Invoke-Probe '" +
        token +
        "' $true '{\"op\":\"status\",\"service\":\"agent\"}' 'fixture' '' 'fixture'",
      "if ($reply.response.ok -ne $true -or $reply.response.result.fixtureVerified -ne $true) { throw 'FIXTURE_REPLY_INVALID' }",
      "Write-Output 'FIXTURE_AUTHENTICATED_REPLY=PASS'",
      "} catch {",
      "$code=[string]$_.Exception.Message",
      "if ($code -cnotmatch '^[A-Z_]{3,90}$') { $code='FIXTURE_UNEXPECTED_FAILURE' }",
      "Write-Output ('FIXTURE_REJECTED=' + $code)",
      "exit 2",
      "}",
    ].join("\n"),
  );
  const result = await new Promise((resolve, reject) => {
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-File", harness],
      { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, FIXTURE_PROCESS_TIMEOUT_MS);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    // close waits for stdout/stderr to drain, including on fixture shutdown.
    child.once("close", (status) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error("FIXTURE_TIMEOUT"));
      } else {
        resolve({ status, output });
      }
    });
  });
  return { ...result, requestVerified };
}

test(
  "P520 doctor authenticates a real v2 reply using the production MAC contract",
  { skip: process.platform !== "win32" },
  async (t) => {
    const result = await probe(t, "valid");
    assert.equal(result.status, 0, result.output);
    assert.equal(result.requestVerified, true);
    assert.match(result.output, /FIXTURE_AUTHENTICATED_REPLY=PASS/);
  },
);

for (const mode of ["unsigned", "wrong-key", "replay", "tampered"]) {
  test(
    "P520 doctor refuses " + mode + " Supervisor success responses",
    { skip: process.platform !== "win32" },
    async (t) => {
      const result = await probe(t, mode);
      assert.equal(result.status, 2, result.output);
      assert.match(
        result.output,
        /FIXTURE_REJECTED=PIPE_RESPONSE_UNAUTHENTICATED/,
      );
      assert.doesNotMatch(result.output, /FIXTURE_AUTHENTICATED_REPLY=PASS/);
    },
  );
}

for (const phase of ["challenge", "response"]) {
  for (const partial of [false, true]) {
    test(
      "Supervisor EOF " +
        (partial ? "during" : "before") +
        " " +
        phase +
        " fails as an invalid response",
      async (t) => {
        const sockets = new Set();
        const server = net.createServer((socket) => {
          sockets.add(socket);
          socket.once("close", () => sockets.delete(socket));
          if (phase === "challenge") socket.end(partial ? '{"nonce":' : "");
          else {
            socket.write(JSON.stringify({ nonce: "a".repeat(32) }) + "\n");
            socket.once("data", () => socket.end(partial ? '{"payload":' : ""));
          }
        });
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-eof-"));
        const endpoint =
          process.platform === "win32"
            ? "\\\\.\\pipe\\kmj-eof-" + randomBytes(8).toString("hex")
            : path.join(directory, "rpc.sock");
        await new Promise((resolve, reject) => {
          server.once("error", reject);
          server.listen(endpoint, resolve);
        });
        t.after(() => {
          for (const socket of sockets) socket.destroy();
          server.close(() =>
            fs.rmSync(directory, { recursive: true, force: true }),
          );
        });
        await assert.rejects(
          challengeResponseRequest({
            socketPath: endpoint,
            token,
            request: { op: "status", service: "agent" },
            timeoutMs: 200,
          }),
          { code: "SUPERVISOR_INVALID_RESPONSE" },
        );
      },
    );
  }
}
