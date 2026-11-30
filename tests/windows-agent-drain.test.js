import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WindowsAgentDrainGuard } from "../src/windows-agent-drain.js";

const token = "a".repeat(8) + "-aaaa-aaaa-aaaa-" + "a".repeat(12);

function fixture(t) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-win-drain-"));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const request = path.join(stateDir, "windows-update-drain.json");
  const ack = path.join(stateDir, "windows-update-drained.json");
  let idle = true;
  const create = (agentOwner = "agent-one") =>
    new WindowsAgentDrainGuard({
      stateDir,
      agentOwner,
      isIdle: () => idle,
    });
  return {
    create,
    request,
    ack,
    setIdle: (value) => {
      idle = value;
    },
    drain: () =>
      fs.writeFileSync(
        request,
        JSON.stringify({ schema: 1, phase: "drain", token }),
      ),
  };
}

test("Windows agent drain blocks new jobs and waits for result delivery", async (t) => {
  const f = fixture(t);
  const guard = f.create();
  assert.equal(guard.canStart(), true);
  let finish;
  const delivery = guard.track(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  f.drain();
  assert.equal(guard.canStart(), false);
  await assert.rejects(
    guard.run(async () => assert.fail("ran")),
    /UPDATE_MAINTENANCE/,
  );
  guard.refresh();
  assert.equal(fs.existsSync(f.ack), false);
  finish();
  await delivery;
  f.setIdle(false);
  guard.refresh();
  assert.equal(fs.existsSync(f.ack), false);
  f.setIdle(true);
  guard.refresh();
  const receipt = JSON.parse(fs.readFileSync(f.ack, "utf8"));
  assert.equal(receipt.token, token);
  assert.equal(receipt.agentOwner, "agent-one");
  assert.equal(receipt.pid, process.pid);
  assert.equal(receipt.cooperativeIdle, true);
  assert.equal(receipt.nativeActivationVerified, false);
  const replacement = f.create("agent-two");
  assert.equal(replacement.canStart(), false);
  replacement.refresh();
  assert.equal(
    JSON.parse(fs.readFileSync(f.ack, "utf8")).agentOwner,
    "agent-two",
  );
  fs.unlinkSync(f.request);
  assert.equal(replacement.canStart(), true);
});

test("invalid Windows drain markers deny admission without acknowledging idle", (t) => {
  const f = fixture(t);
  const guard = f.create();
  for (const contents of [
    "{",
    "x".repeat(4097),
    JSON.stringify({ schema: 1, phase: "resume", token }),
  ]) {
    fs.writeFileSync(f.request, contents);
    assert.equal(guard.canStart(), false);
    guard.refresh();
    assert.equal(fs.existsSync(f.ack), false);
  }
  fs.unlinkSync(f.request);
  fs.mkdirSync(f.request);
  assert.equal(guard.canStart(), false);
  guard.refresh();
  assert.equal(fs.existsSync(f.ack), false);
});

test("missing or stale cooperative receipt is reconciled only while idle", (t) => {
  const f = fixture(t);
  const guard = f.create();
  f.drain();
  guard.refresh();
  const expected = fs.readFileSync(f.ack, "utf8");
  fs.unlinkSync(f.ack);
  f.setIdle(false);
  guard.refresh();
  assert.equal(fs.existsSync(f.ack), false);
  assert.equal(guard.canStart(), false);
  f.setIdle(true);
  guard.refresh();
  assert.equal(fs.readFileSync(f.ack, "utf8"), expected);
  fs.writeFileSync(f.ack, "{}");
  guard.refresh();
  assert.equal(fs.readFileSync(f.ack, "utf8"), expected);
  const prior = fs.statSync(f.ack, { bigint: true });
  guard.refresh();
  const after = fs.statSync(f.ack, { bigint: true });
  assert.equal(after.mtimeNs, prior.mtimeNs);
  assert.equal(after.ino, prior.ino);
});

test("unsafe receipt path is never overwritten by drain reconciliation", (t) => {
  const f = fixture(t);
  const guard = f.create();
  f.drain();
  fs.mkdirSync(f.ack);
  guard.refresh();
  assert.equal(fs.statSync(f.ack).isDirectory(), true);
  assert.equal(guard.canStart(), false);
  fs.rmdirSync(f.ack);
  guard.refresh();
  assert.equal(
    JSON.parse(fs.readFileSync(f.ack, "utf8")).nativeActivationVerified,
    false,
  );
});
