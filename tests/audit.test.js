import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { AuditLedger } from "../src/audit.js";

function ledgerFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-audit-"));
  let sequence = 0;
  const ledger = new AuditLedger(dir, {
    now: () => "2026-10-05T12:30:00.000Z",
    id: () => `event-${String(++sequence).padStart(4, "0")}`,
  });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, ledger };
}

test("audit ledger appends a verifiable SHA-256 chain", (t) => {
  const { ledger } = ledgerFixture(t);
  const attempt = ledger.append("p1", {
    device: "d1",
    tool: "write_file",
    access: "write",
    risk: "EDIT",
    phase: "attempt",
    outcome: "pending",
  });
  const result = ledger.append("p1", {
    device: "d1",
    tool: "write_file",
    access: "write",
    risk: "EDIT",
    phase: "result",
    outcome: "succeeded",
    correlationId: attempt.id,
  });

  assert.equal(attempt.sequence, 1);
  assert.equal(attempt.previousHash, "0".repeat(64));
  assert.match(attempt.hash, /^[a-f0-9]{64}$/);
  assert.equal(result.sequence, 2);
  assert.equal(result.previousHash, attempt.hash);
  assert.equal(result.correlationId, attempt.id);

  assert.deepEqual(ledger.status("p1"), {
    project: "p1",
    valid: true,
    events: 2,
    headHash: result.hash,
    lastSequence: 2,
  });
  const tail = ledger.tail("p1", 2);
  assert.equal(tail.valid, true);
  assert.equal(tail.entries.length, 2);
  assert.equal(tail.entries[1].hash, result.hash);
});

test("audit ledger rejects tampering and truncation", (t) => {
  const { dir, ledger } = ledgerFixture(t);
  ledger.append("p1", {
    device: "d1",
    tool: "write_file",
    access: "write",
    risk: "EDIT",
    phase: "attempt",
    outcome: "pending",
  });

  const file = path.join(dir, "p1.jsonl");
  const original = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, original.replace('"pending"', '"failed"'));
  assert.throws(() => ledger.status("p1"), /AUDIT_LEDGER_INVALID/);

  fs.writeFileSync(file, original.trimEnd());
  assert.throws(() => ledger.status("p1"), /AUDIT_LEDGER_INVALID/);
});

test("audit ledger rejects symlink, hardlink and insecure-permission replacement", (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX audit filesystem hardening contract");
    return;
  }
  const { dir, ledger } = ledgerFixture(t);
  const event = {
    device: "d1",
    tool: "write_file",
    access: "write",
    risk: "EDIT",
    phase: "attempt",
    outcome: "pending",
  };
  ledger.append("p1", event);
  const file = path.join(dir, "p1.jsonl");

  fs.chmodSync(file, 0o644);
  assert.throws(() => ledger.status("p1"), /AUDIT_LEDGER_INVALID/);
  fs.chmodSync(file, 0o600);

  const hardlink = path.join(dir, "hardlink.jsonl");
  fs.linkSync(file, hardlink);
  assert.throws(() => ledger.status("p1"), /AUDIT_LEDGER_INVALID/);
  fs.unlinkSync(hardlink);

  const target = path.join(dir, "target.jsonl");
  fs.renameSync(file, target);
  fs.symlinkSync(target, file);
  assert.throws(() => ledger.status("p1"), /AUDIT_LEDGER_INVALID/);
});

test("audit ledger rejects an insecure state directory", (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX audit directory-permission contract");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-audit-insecure-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.chmodSync(dir, 0o755);
  assert.throws(() => new AuditLedger(dir), /AUDIT_DIR_INSECURE/);
});

test("audit ledger stores only bounded event metadata supplied by the dispatcher", (t) => {
  const { ledger } = ledgerFixture(t);
  const entry = ledger.append("p1", {
    device: "d1",
    tool: "run_quality_gate",
    access: "execute",
    risk: "TEST",
    phase: "result",
    outcome: "failed",
    correlationId: "attempt-0001",
    error: "GATE_FAILED",
    ignoredSecret: "supersecret",
  });

  assert.equal(entry.error, "GATE_FAILED");
  assert.equal(JSON.stringify(entry).includes("supersecret"), false);
  assert.deepEqual(Object.keys(entry), [
    "schema",
    "sequence",
    "id",
    "timestamp",
    "device",
    "project",
    "tool",
    "access",
    "risk",
    "phase",
    "outcome",
    "correlationId",
    "error",
    "previousHash",
    "hash",
  ]);
});

test("audit ledger maintains exact chain across many sequential appends and detects external truncation", (t) => {
  const { dir, ledger } = ledgerFixture(t);
  let last = null;
  for (let i = 0; i < 25; i++) {
    const entry = ledger.append("p1", {
      device: "d1",
      tool: "write_file",
      access: "write",
      risk: "EDIT",
      phase: i % 2 === 0 ? "attempt" : "result",
      outcome: i % 2 === 0 ? "pending" : "succeeded",
      correlationId: last && i % 2 === 1 ? last.id : null,
    });
    assert.equal(entry.sequence, i + 1);
    if (last) assert.equal(entry.previousHash, last.hash);
    last = entry;
  }
  const status = ledger.status("p1");
  assert.equal(status.events, 25);
  assert.equal(status.headHash, last.hash);

  const file = path.join(dir, "p1.jsonl");
  const original = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, original.slice(0, -10));
  assert.throws(
    () =>
      ledger.append("p1", {
        device: "d1",
        tool: "write_file",
        access: "write",
        risk: "EDIT",
        phase: "attempt",
        outcome: "pending",
      }),
    /AUDIT_LEDGER_INVALID/,
  );
});

const writeAttempt = {
  device: "d1",
  tool: "write_file",
  access: "write",
  risk: "EDIT",
  phase: "attempt",
  outcome: "pending",
};

test("audit append revalidates after an independent writer and rejects same-size tampering", (t) => {
  const { dir, ledger } = ledgerFixture(t);
  const other = new AuditLedger(dir);
  const first = ledger.append("p1", writeAttempt);
  const second = other.append("p1", writeAttempt);
  const third = ledger.append("p1", writeAttempt);
  assert.equal(second.previousHash, first.hash);
  assert.equal(third.previousHash, second.hash);

  const file = path.join(dir, "p1.jsonl");
  const raw = fs.readFileSync(file, "utf8");
  const changed = raw.replace('"device":"d1"', '"device":"d2"');
  assert.equal(Buffer.byteLength(changed), Buffer.byteLength(raw));
  fs.writeFileSync(file, changed);
  assert.throws(
    () => ledger.append("p1", writeAttempt),
    /AUDIT_LEDGER_INVALID/,
  );
  assert.throws(() => other.append("p1", writeAttempt), /AUDIT_LEDGER_INVALID/);
});

test("audit append rejects replacement of a previously verified ledger", (t) => {
  const { dir, ledger } = ledgerFixture(t);
  ledger.append("p1", writeAttempt);
  const file = path.join(dir, "p1.jsonl");
  const raw = fs.readFileSync(file, "utf8");
  fs.renameSync(file, path.join(dir, "retained.jsonl"));
  fs.writeFileSync(file, raw.replace('"device":"d1"', '"device":"d2"'), {
    mode: 0o600,
  });
  assert.throws(
    () => ledger.append("p1", writeAttempt),
    /AUDIT_LEDGER_INVALID/,
  );
});

test("audit append never blesses an interleaved invalid postimage", (t) => {
  const { dir, ledger } = ledgerFixture(t);
  ledger.append("p1", writeAttempt);
  const other = new AuditLedger(dir);
  const original = fs.writeFileSync;
  let injected = false;
  t.mock.method(fs, "writeFileSync", (fd, data, ...rest) => {
    if (typeof fd === "number" && !injected) {
      injected = true;
      // Another ledger writes a valid next entry after the first writer
      // chose its sequence. The first writer must reject the resulting
      // ambiguous chain and must not cache its own stale sequence.
      other.append("p1", writeAttempt);
    }
    return original(fd, data, ...rest);
  });
  assert.throws(
    () => ledger.append("p1", writeAttempt),
    /AUDIT_LEDGER_INVALID/,
  );
  assert.equal(injected, true);
  const damaged = fs.readFileSync(path.join(dir, "p1.jsonl"));
  assert.throws(
    () => ledger.append("p1", writeAttempt),
    /AUDIT_LEDGER_INVALID/,
  );
  assert.throws(() => ledger.status("p1"), /AUDIT_LEDGER_INVALID/);
  assert.deepEqual(fs.readFileSync(path.join(dir, "p1.jsonl")), damaged);
});

test("large audit postimage is verified in bounded chunks without weakening integrity", (t) => {
  const { dir, ledger } = ledgerFixture(t);
  const first = ledger.append("p1", writeAttempt);
  const { hash: firstHash, ...template } = first;
  let previousHash = firstHash;
  const lines = [JSON.stringify(first)];
  for (let i = 2; i <= 200; i++) {
    const payload = {
      ...template,
      sequence: i,
      id: "seed-" + String(i).padStart(5, "0"),
      previousHash,
    };
    previousHash = createHash("sha256")
      .update(JSON.stringify(payload))
      .digest("hex");
    lines.push(JSON.stringify({ ...payload, hash: previousHash }));
  }
  const file = path.join(dir, "p1.jsonl");
  fs.writeFileSync(file, lines.join("\n") + "\n");
  assert.ok(fs.statSync(file).size > 64 * 1024);
  const originalWrite = fs.writeFileSync;
  const originalRead = fs.readSync;
  let written = false;
  const chunks = [];
  const write = t.mock.method(fs, "writeFileSync", (fd, data, ...rest) => {
    const result = originalWrite(fd, data, ...rest);
    if (typeof fd === "number") written = true;
    return result;
  });
  const read = t.mock.method(
    fs,
    "readSync",
    (fd, buffer, offset, length, position) => {
      const n = originalRead(fd, buffer, offset, length, position);
      if (written) chunks.push({ allocation: buffer.length, bytes: n });
      return n;
    },
  );
  const last = ledger.append("p1", writeAttempt);
  write.mock.restore();
  read.mock.restore();
  assert.equal(last.sequence, 201);
  assert.equal(last.previousHash, previousHash);
  assert.ok(chunks.length >= 2);
  assert.ok(chunks.every((chunk) => chunk.allocation <= 64 * 1024));
  assert.equal(
    chunks.reduce((sum, chunk) => sum + chunk.bytes, 0),
    fs.statSync(file).size,
  );
  assert.equal(ledger.status("p1").headHash, last.hash);
});
