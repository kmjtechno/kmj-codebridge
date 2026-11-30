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
function requestAt(stateDir) {
  const file = path.join(stateDir, REQUEST);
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
    for (let offset = 0; offset < bytes.length; ) {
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
  } finally {
    fs.closeSync(fd);
  }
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
    this.lastToken = null;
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
      if (!request) {
        this.lastToken = null;
        return;
      }
      if (this.active !== 0 || this.isIdle() !== true) return;
      if (this.lastToken === request.token) return;
      writeAck(this.stateDir, {
        schema: 1,
        token: request.token,
        pid: process.pid,
        agentOwner: this.agentOwner,
        cooperativeIdle: true,
        nativeActivationVerified: false,
      });
      this.lastToken = request.token;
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
