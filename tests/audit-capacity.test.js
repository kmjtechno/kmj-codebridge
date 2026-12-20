import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { AuditLedger } from "../src/audit.js";

const LIMIT = 64 * 1024 * 1024;
const attempt = {
  device: "d1",
  tool: "write_file",
  access: "write",
  risk: "EDIT",
  phase: "attempt",
  outcome: "pending",
};

function fixture(t, id) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-audit-capacity-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, ledger: new AuditLedger(dir, id ? { id } : {}) };
}

// Generate a valid full-sized synthetic chain in bounded chunks. No live
// ledger, privileged files, network calls, or real operations are involved.
function seedLedger(dir, headroom) {
  const file = path.join(dir, "p1.jsonl");
  const fd = fs.openSync(file, "wx", 0o600);
  let bytes = 0;
  let sequence = 0;
  let previousHash = "0".repeat(64);
  let chunk = [];
  try {
    while (true) {
      const payload = {
        schema: 1,
        sequence: sequence + 1,
        id: `seed-${String(sequence + 1).padStart(8, "0")}`,
        timestamp: "2026-12-05T12:00:00.000Z",
        device: "d1",
        project: "p1",
        tool: "license_state",
        access: "read",
        risk: "READ",
        phase: "result",
        outcome: "succeeded",
        correlationId: null,
        error: null,
        previousHash,
      };
      const hash = createHash("sha256")
        .update(JSON.stringify(payload))
        .digest("hex");
      const line = JSON.stringify({ ...payload, hash }) + "\n";
      const length = Buffer.byteLength(line);
      if (bytes + length > LIMIT - headroom) break;
      chunk.push(line);
      bytes += length;
      sequence += 1;
      previousHash = hash;
      if (chunk.length === 512) {
        fs.writeFileSync(fd, chunk.join(""));
        chunk = [];
      }
    }
    fs.writeFileSync(fd, chunk.join(""));
  } finally {
    fs.closeSync(fd);
  }
  assert.equal(fs.statSync(file).size, bytes);
  return file;
}

function resultFor(entry, overrides = {}) {
  return {
    ...attempt,
    phase: "result",
    outcome: "succeeded",
    correlationId: entry.id,
    ...overrides,
  };
}

test("audit capacity reserves pending results across ledger instances", (t) => {
  const { dir, ledger } = fixture(t);
  const file = seedLedger(dir, 9400);
  const first = ledger.append("p1", attempt);
  const second = ledger.append("p1", attempt);
  const before = fs.statSync(file).size;
  assert.throws(() => ledger.append("p1", attempt), /AUDIT_LEDGER_INVALID/);

  // A new ledger instance must reconstruct the reservations from the chain.
  const restarted = new AuditLedger(dir, { id: () => "\u0000".repeat(128) });
  const unrelated = resultFor(first, { device: "\u0000".repeat(64) });
  assert.throws(
    () => restarted.append("p1", unrelated),
    /AUDIT_LEDGER_INVALID/,
  );
  assert.equal(fs.statSync(file).size, before);

  const resumed = new AuditLedger(dir);
  assert.equal(
    resumed.append("p1", resultFor(second)).correlationId,
    second.id,
  );
  const failed = resumed.append(
    "p1",
    resultFor(first, { outcome: "failed", error: "CONTENT_CONFLICT" }),
  );
  assert.equal(failed.correlationId, first.id);
  assert.equal(resumed.status("p1").headHash, failed.hash);
  assert.equal(resumed.append("p1", attempt).phase, "attempt");
});

test("audit capacity never admits a duplicate attempt identity", (t) => {
  const { ledger } = fixture(t, () => "attempt-duplicate");
  const first = ledger.append("p1", attempt);
  assert.throws(() => ledger.append("p1", attempt), /AUDIT_LEDGER_INVALID/);
  ledger.append("p1", resultFor(first));
  assert.throws(() => ledger.append("p1", attempt), /AUDIT_LEDGER_INVALID/);
  assert.equal(ledger.status("p1").events, 2);
});
