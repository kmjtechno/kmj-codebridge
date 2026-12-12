import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(
  here,
  "..",
  "scripts",
  "operations",
  "dasan-dualwan-bounded.sh",
);
const dispatch = path.join(
  here,
  "..",
  "scripts",
  "operations",
  "dasan-dualwan-dispatch.sh",
);

const shellSupported =
  spawnSync("sh", ["-c", "exit 0"], { encoding: "utf8", timeout: 1000 })
    .status === 0;

test("both scripts parse with POSIX sh", { skip: !shellSupported }, () => {
  for (const p of [script, dispatch]) {
    assert.equal(spawnSync("sh", ["-n", p]).status, 0);
  }
});

test("unknown and missing variants fail before touching any device", { skip: !shellSupported }, () => {
  for (const args of [
    [],
    ["raw-shell"],
    ["speed", "extra"],
    ["inventory", "extra"],
  ]) {
    const res = spawnSync("sh", [script, ...args], {
      encoding: "utf8",
      timeout: 1000,
    });
    assert.equal(res.status, 64);
    assert.match(res.stdout, /DENIED:/);
  }
});

test("forced-command dispatcher refuses arbitrary SSH commands", { skip: !shellSupported }, () => {
  for (const original of [
    "",
    "id",
    "kmj-dualwan speed; id",
    "kmj-dualwan inventory --all",
  ]) {
    const res = spawnSync("sh", [dispatch], {
      env: { ...process.env, SSH_ORIGINAL_COMMAND: original },
      encoding: "utf8",
      timeout: 1000,
    });
    assert.equal(res.status, 126);
    assert.match(res.stdout, /DENIED: COMMAND_NOT_ALLOWED/);
  }
});

test("remote probe hardcodes both WANs, endpoint and finite bounds", () => {
  const code = readFileSync(script, "utf8");
  const dispatcher = readFileSync(dispatch, "utf8");
  assert.match(code, /for dev in phy1-sta0 phy0-sta0/);
  assert.match(code, /bytes=20000000/);
  assert.match(code, /MAX_BODY_BYTES=160000000/);
  assert.match(code, /--max-time 30 --max-filesize 20000000/);
  assert.match(
    code,
    /https:\/\/speed\.cloudflare\.com\/__down\?bytes=20000000/,
  );
  assert.doesNotMatch(
    code,
    /\b(uci set|sysupgrade|modprobe|insmod|nft add|tc qdisc|ip route add)\b/,
  );
  assert.match(dispatcher, /SSH_ORIGINAL_COMMAND/);
  assert.doesNotMatch(dispatcher, /\beval\b/);
});
