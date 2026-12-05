import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";

const ZERO_HASH = "0".repeat(64);
const PROJECT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const TOOL_ID = /^[A-Za-z0-9_:-]{1,128}$/;
const ACCESS = new Set(["read", "write", "execute"]);
const RISK = new Set([
  "READ",
  "TEST",
  "EDIT",
  "GIT_WRITE",
  "SERVICE",
  "DEPLOY",
  "PRIVILEGED",
  "DESTRUCTIVE",
]);
const PHASE = new Set(["attempt", "result"]);
const OUTCOME = new Set(["pending", "succeeded", "failed"]);
const MAX_LEDGER_BYTES = 64 * 1024 * 1024;
const MAX_TAIL = 100;

function digest(payload) {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function secureDirectory(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stats = fs.lstatSync(dir);
  if (
    !stats.isDirectory() ||
    stats.isSymbolicLink() ||
    (process.platform !== "win32" && (stats.mode & 0o077) !== 0)
  )
    fail("AUDIT_DIR_INSECURE");
}

function secureLedgerStats(stats) {
  if (
    !stats.isFile() ||
    stats.isSymbolicLink() ||
    stats.nlink !== 1n ||
    stats.size > BigInt(MAX_LEDGER_BYTES) ||
    (process.platform !== "win32" && (stats.mode & 0o077n) !== 0n)
  )
    fail("AUDIT_LEDGER_INVALID");
  return stats;
}

function secureLedgerFile(file) {
  return secureLedgerStats(fs.lstatSync(file, { bigint: true }));
}

function sameLedgerState(a, b) {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mode === b.mode &&
    a.nlink === b.nlink &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

function verifyLedgerState(file, fd, expected) {
  if (
    !sameLedgerState(
      expected,
      secureLedgerStats(fs.fstatSync(fd, { bigint: true })),
    ) ||
    !sameLedgerState(expected, secureLedgerFile(file))
  )
    fail("AUDIT_LEDGER_INVALID");
}

function readLedgerSnapshot(file, fd) {
  const observed = secureLedgerStats(fs.fstatSync(fd, { bigint: true }));
  verifyLedgerState(file, fd, observed);
  const size = Number(observed.size);
  const buffer = Buffer.alloc(size + 1);
  let read = 0;
  while (read < buffer.length) {
    const n = fs.readSync(fd, buffer, read, buffer.length - read, read);
    if (n === 0) break;
    read += n;
  }
  verifyLedgerState(file, fd, observed);
  if (read !== size) fail("AUDIT_LEDGER_INVALID");
  return { raw: buffer.subarray(0, read).toString("utf8"), observed };
}

function validEntry(entry, project, expectedSequence, previousHash) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
  const { hash, ...payload } = entry;
  return (
    payload.schema === 1 &&
    payload.sequence === expectedSequence &&
    typeof payload.id === "string" &&
    payload.id.length >= 8 &&
    payload.id.length <= 128 &&
    typeof payload.timestamp === "string" &&
    payload.timestamp.length >= 20 &&
    payload.timestamp.length <= 40 &&
    typeof payload.device === "string" &&
    payload.device.length >= 1 &&
    payload.device.length <= 64 &&
    payload.project === project &&
    typeof payload.tool === "string" &&
    TOOL_ID.test(payload.tool) &&
    ACCESS.has(payload.access) &&
    RISK.has(payload.risk) &&
    PHASE.has(payload.phase) &&
    OUTCOME.has(payload.outcome) &&
    (payload.correlationId === null ||
      (typeof payload.correlationId === "string" &&
        payload.correlationId.length >= 8 &&
        payload.correlationId.length <= 128)) &&
    (payload.error === null ||
      (typeof payload.error === "string" &&
        /^[A-Z0-9_]{1,64}$/.test(payload.error))) &&
    payload.previousHash === previousHash &&
    typeof hash === "string" &&
    /^[a-f0-9]{64}$/.test(hash) &&
    digest(payload) === hash
  );
}

export class AuditLedger {
  constructor(
    dir,
    { now = () => new Date().toISOString(), id = () => randomUUID() } = {},
  ) {
    this.dir = dir;
    this.now = now;
    this.id = id;
    secureDirectory(dir);
  }

  file(project) {
    if (typeof project !== "string" || !PROJECT_ID.test(project))
      fail("INVALID_AUDIT_PROJECT");
    return path.join(this.dir, `${project}.jsonl`);
  }

  load(project) {
    const file = this.file(project);
    try {
      secureLedgerFile(file);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      return { file, count: 0, headHash: ZERO_HASH, tail: [] };
    }

    const noFollow =
      process.platform === "win32" ? 0 : (fs.constants.O_NOFOLLOW ?? 0);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | noFollow);
    try {
      const { observed, ...state } = this.#loadOpened(project, file, fd);
      return state;
    } finally {
      fs.closeSync(fd);
    }
  }

  #loadOpened(project, file, fd) {
    const { raw, observed } = readLedgerSnapshot(file, fd);
    if (raw !== "" && !raw.endsWith("\n")) fail("AUDIT_LEDGER_INVALID");
    const lines = raw === "" ? [] : raw.split("\n").filter(Boolean);
    let previousHash = ZERO_HASH;
    let sequence = 0;
    const tail = [];

    for (const line of lines) {
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        fail("AUDIT_LEDGER_INVALID");
      }
      sequence += 1;
      if (!validEntry(entry, project, sequence, previousHash))
        fail("AUDIT_LEDGER_INVALID");
      previousHash = entry.hash;
      tail.push(entry);
      if (tail.length > MAX_TAIL) tail.shift();
    }

    return {
      file,
      count: sequence,
      headHash: previousHash,
      tail,
      observed,
    };
  }

  append(project, event) {
    const file = this.file(project);
    // Resolve supplied callbacks and event metadata before opening the ledger.
    // No metadata-only cache can establish the integrity of an audit chain.
    const error =
      event.error === null || event.error === undefined
        ? null
        : typeof event.error === "string" &&
            /^[A-Z0-9_]{1,64}$/.test(event.error)
          ? event.error
          : "INTERNAL_ERROR";
    const payload = {
      schema: 1,
      sequence: 1,
      id: this.id(),
      timestamp: this.now(),
      device: event.device,
      project,
      tool: event.tool,
      access: event.access,
      risk: event.risk,
      phase: event.phase,
      outcome: event.outcome,
      correlationId: event.correlationId ?? null,
      error,
      previousHash: ZERO_HASH,
    };
    if (
      !validEntry({ ...payload, hash: digest(payload) }, project, 1, ZERO_HASH)
    )
      fail("INVALID_AUDIT_EVENT");

    let fd;
    try {
      const noFollow =
        process.platform === "win32" ? 0 : (fs.constants.O_NOFOLLOW ?? 0);
      const flags = fs.constants.O_RDWR | fs.constants.O_APPEND | noFollow;
      let exists = true;
      try {
        secureLedgerFile(file);
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
        exists = false;
      }
      fd = fs.openSync(
        file,
        exists ? flags : flags | fs.constants.O_CREAT | fs.constants.O_EXCL,
        0o600,
      );

      // Verify the entire chain on the actual open descriptor. The agent
      // normally owns the single writer lock; this check also catches a
      // changed preimage without reusing a previous append's metadata.
      const state = this.#loadOpened(project, file, fd);
      payload.sequence = state.count + 1;
      payload.previousHash = state.headHash;
      const entry = { ...payload, hash: digest(payload) };
      const line = JSON.stringify(entry) + "\n";
      if (
        state.observed.size + BigInt(Buffer.byteLength(line)) >
        BigInt(MAX_LEDGER_BYTES)
      )
        fail("AUDIT_LEDGER_INVALID");
      verifyLedgerState(file, fd, state.observed);
      fs.writeFileSync(fd, line);
      fs.fsyncSync(fd);

      // Never cache an unverified postimage. If an external writer raced
      // the append, reject an ambiguous result; do not truncate or repair
      // somebody else's bytes. This is not an interprocess locking scheme.
      const after = this.#loadOpened(project, file, fd);
      if (after.count !== entry.sequence || after.headHash !== entry.hash)
        fail("AUDIT_LEDGER_INVALID");
      return entry;
    } catch (error) {
      if (error?.code === "AUDIT_LEDGER_INVALID") throw error;
      fail("AUDIT_WRITE_FAILED");
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  status(project) {
    const state = this.load(project);
    return {
      project,
      valid: true,
      events: state.count,
      headHash: state.headHash,
      lastSequence: state.count,
    };
  }

  tail(project, limit = 20) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      fail("INVALID_AUDIT_LIMIT");
    const state = this.load(project);
    return {
      project,
      valid: true,
      events: state.count,
      headHash: state.headHash,
      entries: state.tail.slice(-limit),
    };
  }
}
