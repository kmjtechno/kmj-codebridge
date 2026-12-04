import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";

const REQUEST = "windows-update-drain.json";
const ACK = "windows-update-drained.json";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

// Cooperative agent-side denial only. A user-state marker is NOT a native
// ACL, process, durable journal, or restart attestation. Never use this ACK
// alone to admit an activation. No remote operation creates/removes markers.
function readControlFile(stateDir, name) {
  const file = path.join(stateDir, name);
  let initial;
  try {
    initial = fs.lstatSync(file, { bigint: true });
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  const valid = (stat) =>
    stat.isFile() &&
    !stat.isSymbolicLink() &&
    stat.nlink === 1n &&
    stat.size > 0n &&
    stat.size <= 4096n;
  const same = (left, right) =>
    valid(left) &&
    valid(right) &&
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs;
  if (!valid(initial)) fail("WINDOWS_UPDATE_DRAIN_INVALID");
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
  );
  try {
    if (!same(initial, fs.fstatSync(fd, { bigint: true })))
      fail("WINDOWS_UPDATE_DRAIN_INVALID");
    const bytes = Buffer.alloc(Number(initial.size));
    for (let offset = 0; offset < bytes.length;) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset);
      if (count <= 0) fail("WINDOWS_UPDATE_DRAIN_INVALID");
      offset += count;
    }
    if (
      !same(initial, fs.fstatSync(fd, { bigint: true })) ||
      !same(initial, fs.lstatSync(file, { bigint: true }))
    )
      fail("WINDOWS_UPDATE_DRAIN_INVALID");
    const text = bytes.toString("utf8");
    if (!Buffer.from(text, "utf8").equals(bytes))
      fail("WINDOWS_UPDATE_DRAIN_INVALID");
    return text;
  } finally {
    fs.closeSync(fd);
  }
}

function requestAt(stateDir) {
  const text = readControlFile(stateDir, REQUEST);
  if (text === null) return null;
  const value = JSON.parse(text);
  if (
    value?.schema !== 1 ||
    value.phase !== "drain" ||
    typeof value.token !== "string" ||
    !UUID.test(value.token) ||
    Object.keys(value).sort().join(",") !== "phase,schema,token"
  )
    fail("WINDOWS_UPDATE_DRAIN_INVALID");
  return value;
}

function writeAck(stateDir, value) {
  const temporary = path.join(stateDir, `${ACK}.${randomUUID()}.tmp`);
  try {
    const fd = fs.openSync(temporary, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(value) + "\n");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, path.join(stateDir, ACK));
  } finally {
    try {
      fs.unlinkSync(temporary);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
}

export class WindowsAgentDrainGuard {
  constructor({ stateDir, agentOwner, isIdle }) {
    this.stateDir = stateDir;
    this.agentOwner = agentOwner;
    this.isIdle = isIdle;
    this.active = 0;
    this.timer = null;
  }
  canStart() {
    try {
      return requestAt(this.stateDir) === null;
    } catch {
      return false;
    }
  }
  async run(operation) {
    if (!this.canStart()) fail("UPDATE_MAINTENANCE");
    return this.track(operation);
  }
  async track(operation) {
    this.active++;
    try {
      return await operation();
    } finally {
      this.active--;
    }
  }
  refresh() {
    try {
      const request = requestAt(this.stateDir);
      if (!request || this.active !== 0 || this.isIdle() !== true) return;
      const receipt = {
        schema: 1,
        token: request.token,
        pid: process.pid,
        agentOwner: this.agentOwner,
        cooperativeIdle: true,
        nativeActivationVerified: false,
      };
      // Do not cache receipt existence in memory: the owner may have removed
      // a lost/stale acknowledgement while preserving the same drain request.
      // Re-read bounded ordinary files, and do not overwrite unsafe paths.
      const existing = readControlFile(this.stateDir, ACK);
      if (existing === JSON.stringify(receipt) + "\n") return;
      writeAck(this.stateDir, receipt);
    } catch {
      // Invalid marker or failed acknowledgement never authorizes a restart.
    }
  }
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.refresh(), 250);
    this.timer.unref();
  }
  close() {
    clearInterval(this.timer);
    this.timer = null;
  }
}

// Local admission/counters for the separately launched native owner-session
// agent. These are observations, never Windows custody or gateway authority.
// The native broker must authenticate the held peer and verify its own ticket.
// This guard starts closed and keeps the legacy marker's denial semantics;
// reopening cannot erase or override an owner maintenance marker.
export class WindowsNativeAgentDrainGuard extends WindowsAgentDrainGuard {
  #admissionOpen = false;
  #closed = false;
  #pendingResponses = 0;
  #snapshotWork;
  constructor(options) {
    super(options);
    if (typeof options?.snapshotWork !== "function")
      fail("WINDOWS_NATIVE_ACTIVITY_UNAVAILABLE");
    this.#snapshotWork = options.snapshotWork;
  }
  canStart() {
    return !this.#closed && this.#admissionOpen && super.canStart();
  }
  async track(operation) {
    if (this.#closed) fail("UPDATE_MAINTENANCE");
    return super.track(operation);
  }
  async trackResponse(operation) {
    if (this.#closed || typeof operation !== "function")
      fail("UPDATE_MAINTENANCE");
    this.#pendingResponses++;
    try {
      return await operation();
    } finally {
      this.#pendingResponses--;
    }
  }
  snapshot() {
    if (this.#closed) fail("WINDOWS_NATIVE_ACTIVITY_CLOSED");
    const work = this.#snapshotWork();
    const count = (value) =>
      Number.isInteger(value) &&
      !Object.is(value, -0) &&
      value >= 0 &&
      value <= 0xffffffff;
    if (
      !work ||
      typeof work !== "object" ||
      Array.isArray(work) ||
      Object.keys(work).sort().join(",") !==
        "activeJobs,queuedJobs,workersIdle" ||
      !count(this.active) ||
      !count(this.#pendingResponses) ||
      !count(work.activeJobs) ||
      !count(work.queuedJobs) ||
      typeof work.workersIdle !== "boolean"
    )
      fail("WINDOWS_NATIVE_ACTIVITY_UNVERIFIED");
    return Object.freeze({
      admission: this.canStart() ? "open" : "closed",
      activeRequests: this.active,
      pendingResponses: this.#pendingResponses,
      activeJobs: work.activeJobs,
      queuedJobs: work.queuedJobs,
      workersIdle: work.workersIdle,
    });
  }
  closeAdmission() {
    if (this.#closed) fail("WINDOWS_NATIVE_ACTIVITY_CLOSED");
    this.#admissionOpen = false;
    return this.snapshot();
  }
  reopenAdmission() {
    if (this.#closed) fail("WINDOWS_NATIVE_ACTIVITY_CLOSED");
    // A failed reopen must not retain an earlier open state and resume
    // automatically when the denying marker is later removed.
    this.#admissionOpen = false;
    // Check denial before opening and again in the synchronous snapshot.
    // An invalid or present marker always retains the native closed gate.
    if (!super.canStart()) fail("WINDOWS_NATIVE_REOPEN_UNVERIFIED");
    this.#admissionOpen = true;
    try {
      const current = this.snapshot();
      if (current.admission !== "open")
        fail("WINDOWS_NATIVE_REOPEN_UNVERIFIED");
      return current;
    } catch (error) {
      this.#admissionOpen = false;
      throw error;
    }
  }
  refresh() {
    if (this.#closed) return;
    try {
      // The legacy callback does not know the native response counter. Require
      // the complete, strictly validated native observation before delegating
      // marker custody/readback and the explicitly cooperative-only receipt.
      const current = this.snapshot();
      if (
        current.admission !== "closed" ||
        current.activeRequests !== 0 ||
        current.pendingResponses !== 0 ||
        current.activeJobs !== 0 ||
        current.queuedJobs !== 0 ||
        current.workersIdle !== true
      )
        return;
      super.refresh();
    } catch {
      // An unavailable or incoherent observation cannot acknowledge idle.
    }
  }
  close() {
    this.#admissionOpen = false;
    this.#closed = true;
    super.close();
  }
}
