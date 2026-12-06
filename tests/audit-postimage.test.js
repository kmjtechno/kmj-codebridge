import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AuditLedger } from "../src/audit.js";

const attempt = {
  device: "d1",
  tool: "write_file",
  access: "write",
  risk: "EDIT",
  phase: "attempt",
  outcome: "pending",
};

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-audit-postimage-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { ledger: new AuditLedger(dir), file: path.join(dir, "p1.jsonl") };
}

test("audit append rejects an exact-size postimage rewrite with a valid chain", (t) => {
  const { ledger, file } = fixture(t);
  const first = ledger.append("p1", attempt);
  // Legacy JSON whitespace is valid and must survive an ordinary append.
  const prefix = fs
    .readFileSync(file, "utf8")
    .replace('"schema":1,', '"schema":1, ');
  fs.writeFileSync(file, prefix);
  assert.equal(ledger.status("p1").headHash, first.hash);
  const original = fs.writeFileSync;
  let rewritten = false;
  t.mock.method(fs, "writeFileSync", (fd, data, ...rest) => {
    const result = original(fd, data, ...rest);
    if (typeof fd === "number" && !rewritten) {
      const postimage = fs.readFileSync(file, "utf8");
      const replacement = postimage.replace('"schema":1, ', '"schema": 1,');
      assert.notEqual(replacement, postimage);
      assert.equal(
        Buffer.byteLength(replacement),
        Buffer.byteLength(postimage),
      );
      original(file, replacement);
      rewritten = true;
    }
    return result;
  });
  assert.throws(() => ledger.append("p1", attempt), /AUDIT_LEDGER_INVALID/);
  assert.equal(rewritten, true);
  // Do not attempt to undo a potentially committed append.
  assert.equal(ledger.status("p1").events, 2);
});

test("audit append preserves existing raw whitespace and verifies Unicode results", (t) => {
  const { ledger, file } = fixture(t);
  const first = ledger.append("p1", attempt);
  const prefix = Buffer.concat([fs.readFileSync(file), Buffer.from("\n")]);
  fs.writeFileSync(file, prefix);
  const other = new AuditLedger(path.dirname(file), {
    id: () => "event-\u00e9-\ud83d\ude80-\u0000",
  });
  const result = other.append("p1", {
    ...attempt,
    phase: "result",
    outcome: "succeeded",
    correlationId: first.id,
  });
  const expected = Buffer.concat([
    prefix,
    Buffer.from(JSON.stringify(result) + "\n"),
  ]);
  assert.deepEqual(fs.readFileSync(file), expected);
  assert.equal(other.status("p1").headHash, result.hash);
  assert.equal(other.status("p1").events, 2);
});

test("audit append rejects a corrupted new record after fsync without repairing it", (t) => {
  const { ledger, file } = fixture(t);
  ledger.append("p1", attempt);
  const original = fs.fsyncSync;
  let changed;
  t.mock.method(fs, "fsyncSync", (fd) => {
    original(fd);
    const postimage = fs.readFileSync(file, "utf8");
    const last = postimage.lastIndexOf('"device":"d1"');
    changed =
      postimage.slice(0, last) +
      postimage.slice(last).replace('"device":"d1"', '"device":"d2"');
    assert.equal(Buffer.byteLength(changed), Buffer.byteLength(postimage));
    fs.writeFileSync(file, changed);
  });
  assert.throws(() => ledger.append("p1", attempt), /AUDIT_LEDGER_INVALID/);
  assert.equal(fs.readFileSync(file, "utf8"), changed);
  assert.throws(() => ledger.status("p1"), /AUDIT_LEDGER_INVALID/);
});
