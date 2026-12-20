import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";

const scripts = [
  "scripts/production/owner-trigger-signed-update-20261103.sh",
  "scripts/production/owner-trigger-signed-update-20261114.sh",
];
const pythonPattern =
  /if ! python3 -I -S - "\$current_exec" <<'PY'\n([\s\S]*?)\nPY\n\s*then/;
const command =
  "/opt/kmj-codebridge-node/bin/node /opt/kmj-codebridge-stable/current/src/cli.js stable-update /etc/kmj-codebridge-update/stable-update.json";
const base = (fields = {}) =>
  [
    "{ path=/opt/kmj-codebridge-node/bin/node",
    "argv[]=" + command,
    "ignore_errors=" + (fields.ignore_errors ?? "no"),
    "start_time=[" + (fields.start_time ?? "n/a") + "]",
    "stop_time=[" + (fields.stop_time ?? "n/a") + "]",
    "pid=" + (fields.pid ?? "0"),
    "code=" + (fields.code ?? "(null)"),
    "status=" + (fields.status ?? "0/0") + " }",
  ].join(" ; ");

function run(program, execStart) {
  return spawnSync("python3", ["-I", "-S", "-", execStart], {
    input: program,
    encoding: "utf8",
    timeout: 6000,
    env: { PATH: "/usr/bin:/bin" },
  });
}

test(
  "both owner triggers attest fixed effective command with variable systemd runtime metadata",
  { skip: process.platform === "win32" },
  () => {
    const programs = scripts.map((path) => {
      const shell = fs.readFileSync(path, "utf8");
      assert.match(shell, /SIGNED_UNIT_EXEC_DRIFT/);
      assert.match(
        shell,
        /DROPIN_SHA256=6d7451c4759b6090f8d016ca8d12a97a7d9212b4f2b4d65be143c3f034204360/,
      );
      assert.ok(!shell.includes("EFFECTIVE_EXEC_SHA256="));
      const match = pythonPattern.exec(shell);
      assert.ok(
        match,
        path + " must contain a bounded non-mutating Python parser",
      );
      const syntax = spawnSync("bash", ["-n", path], { encoding: "utf8" });
      assert.equal(syntax.status, 0, syntax.stderr);
      return match[1];
    });
    assert.equal(
      programs[0],
      programs[1],
      "owner scripts must use identical attestation",
    );

    const safe = [
      base(),
      base({
        start_time: "Thu 2026-12-10 09:02:54 IST",
        stop_time: "Thu 2026-12-10 09:03:02 IST",
        pid: "18255",
        code: "exited",
        status: "0",
      }),
      base({
        start_time: "n/a",
        stop_time: "Thu 2026-12-10 09:03:02 IST",
        pid: "1",
        code: "exited",
        status: "0/0",
      }),
    ];
    for (const value of safe) {
      const result = run(programs[0], value);
      assert.equal(result.status, 0, result.stderr + result.stdout);
      assert.equal(result.stdout, "", "no sensitive command output");
    }

    const unsafe = [
      base({ ignore_errors: "yes" }),
      base().replace("/opt/kmj-codebridge-node/bin/node ;", "/bin/bash ;"),
      base().replace("argv[]=" + command, "argv[]=/usr/bin/bash -c false"),
      base().replace("cli.js stable-update", "cli.js gateway"),
      base().replace(
        "stable-update /etc/kmj-codebridge-update/stable-update.json",
        "stable-update /tmp/attacker.json",
      ),
      base().replace(" ; pid=", " ; extra=evil ; pid="),
      base().replace(
        " ; ignore_errors=",
        " ; flags=privileged ; ignore_errors=",
      ),
      base().replace("code=(null)", "code=unknown"),
      base().replace("status=0/0", "status=not-a-number"),
      base() + " " + base(),
      base() + "\nExecStart=/bin/bash",
      "",
      "ExecStart=" + command,
      "{ path=/opt/kmj-codebridge-node/bin/node ; argv[]=" + command + " }",
      base({ pid: "99999999999999999999" }),
      base({ start_time: "n/a]; ExecStart=/bin/bash ; invalid=[" }),
    ];
    for (const value of unsafe) {
      const result = run(programs[0], value);
      assert.equal(
        result.status,
        2,
        "must fail closed on " + value.slice(0, 72),
      );
      assert.equal(result.stdout, "", "bad commands never printed");
    }
  },
);
