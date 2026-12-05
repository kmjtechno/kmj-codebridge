import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";

export const GATEWAY_RELEASE_REQUEST =
  "/run/kmj-codebridge-release/gateway-maintenance/request.json";
export const GATEWAY_RELEASE_ACK =
  "/var/lib/kmj-codebridge-release/gateway/gateway-drained.json";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const IDENTITY =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[1-9][0-9]*$/;
const REVISION = /^[0-9a-f]{40}$/;

// A PID can be reused, including while a previous root release left an intent.
// The boot ID and kernel start tick bind the receipt to one live process.
function processInfo(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return null;
  try {
    const boot = fs
      .readFileSync("/proc/sys/kernel/random/boot_id", "utf8")
      .trim();
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    if (Number(stat.slice(0, stat.indexOf(" "))) !== pid)
      fail("GATEWAY_RELEASE_DRAIN_UNAVAILABLE");
    const fields = stat
      .slice(stat.lastIndexOf(")") + 2)
      .trim()
      .split(/\s+/);
    if (["Z", "X"].includes(fields[0])) return null;
    const id = `${boot}:${fields[19]}`;
    if (!IDENTITY.test(id)) fail("GATEWAY_RELEASE_DRAIN_UNAVAILABLE");
    return { id, uid: fs.statSync(`/proc/${pid}`).uid };
  } catch (error) {
    if (["ENOENT", "ESRCH"].includes(error.code)) return null;
    throw error;
  }
}

function checkDirectory(directory, uid, mode) {
  const stat = fs.lstatSync(directory);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    stat.uid !== uid ||
    stat.mode & 0o022 ||
    (mode !== undefined && (stat.mode & 0o7777) !== mode)
  )
    fail("GATEWAY_RELEASE_DRAIN_INVALID");
}

function checkRootChain(directory, uid, boundary) {
  const relative = path.relative(boundary, directory);
  if (relative.startsWith("..") || path.isAbsolute(relative))
    fail("GATEWAY_RELEASE_DRAIN_INVALID");
  checkDirectory(boundary, uid);
  let current = boundary;
  for (const part of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    checkDirectory(current, uid);
  }
}

function readRecord(file, uid, mode) {
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
  );
  try {
    const before = fs.fstatSync(fd);
    if (
      !before.isFile() ||
      before.nlink !== 1 ||
      before.uid !== uid ||
      (before.mode & 0o7777) !== mode ||
      before.size > 4096
    )
      fail("GATEWAY_RELEASE_DRAIN_INVALID");
    const buffer = Buffer.alloc(4097);
    const length = fs.readSync(fd, buffer, 0, buffer.length, 0);
    const after = fs.fstatSync(fd);
    const current = fs.lstatSync(file);
    if (
      length !== before.size ||
      length > 4096 ||
      after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs ||
      after.ctimeMs !== before.ctimeMs ||
      current.dev !== before.dev ||
      current.ino !== before.ino
    )
      fail("GATEWAY_RELEASE_DRAIN_INVALID");
    return JSON.parse(buffer.toString("utf8", 0, length));
  } finally {
    fs.closeSync(fd);
  }
}

function sameRequest(a, b) {
  return (
    a?.token === b?.token &&
    a?.pid === b?.pid &&
    a?.identity === b?.identity &&
    a?.phase === b?.phase
  );
}

function replaceRecord(file, value) {
  const temporary = `${file}.tmp-${randomUUID()}`;
  let fd;
  try {
    fd = fs.openSync(temporary, "wx", 0o600);
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, JSON.stringify(value) + "\n");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temporary, file);
    const directory = fs.openSync(
      path.dirname(file),
      fs.constants.O_RDONLY | fs.constants.O_DIRECTORY,
    );
    try {
      fs.fsyncSync(directory);
    } finally {
      fs.closeSync(directory);
    }
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try {
      fs.unlinkSync(temporary);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}

// Constructor injection is for local tests. The gateway factory below never
// takes paths, process identities or ownership from gateway/MCP configuration.
export class GatewayReleaseDrain {
  constructor({
    revision,
    pendingRequests,
    requestPath = GATEWAY_RELEASE_REQUEST,
    ackPath = GATEWAY_RELEASE_ACK,
    trustedUid = 0,
    gatewayUid = process.geteuid?.(),
    identify = processInfo,
    rootBoundary = path.parse(GATEWAY_RELEASE_REQUEST).root,
  }) {
    this.revision = revision;
    this.pendingRequests = pendingRequests;
    this.requestPath = requestPath;
    this.ackPath = ackPath;
    this.trustedUid = trustedUid;
    this.gatewayUid = gatewayUid;
    this.identify = identify;
    this.rootBoundary = rootBoundary;
    this.active = 0;
    this.closed = false;
    this.timer = null;
  }

  checkLayout() {
    checkRootChain(
      path.dirname(path.dirname(this.requestPath)),
      this.trustedUid,
      this.rootBoundary,
    );
    checkRootChain(
      path.dirname(path.dirname(this.ackPath)),
      this.trustedUid,
      this.rootBoundary,
    );
    checkDirectory(path.dirname(this.ackPath), this.gatewayUid, 0o700);
  }

  get available() {
    if (
      process.platform !== "linux" ||
      this.closed ||
      !REVISION.test(this.revision ?? "")
    )
      return false;
    try {
      this.checkLayout();
      const self = this.identify(process.pid);
      return self?.uid === this.gatewayUid && IDENTITY.test(self?.id ?? "");
    } catch {
      return false;
    }
  }

  readRequest() {
    try {
      // An unenrolled gateway has no release intent. Its host need not have
      // the Elite root layout; custody is required for any present intent.
      fs.lstatSync(this.requestPath);
      const parent = path.dirname(this.requestPath);
      checkRootChain(parent, this.trustedUid, this.rootBoundary);
      checkDirectory(parent, this.trustedUid, 0o755);
      const request = readRecord(this.requestPath, this.trustedUid, 0o644);
      if (
        request?.schema !== 1 ||
        Object.keys(request).sort().join(",") !==
          "identity,phase,pid,schema,token" ||
        request.phase !== "drain" ||
        !UUID.test(request.token ?? "") ||
        !IDENTITY.test(request.identity ?? "") ||
        !Number.isSafeInteger(request.pid) ||
        request.pid < 1
      )
        fail("GATEWAY_RELEASE_DRAIN_INVALID");
      const owner = this.identify(request.pid);
      // A proven dead/reused owner cannot drain a live gateway. Keep its file
      // for root reconciliation; the gateway never removes root-owned intent.
      if (!owner || owner.id !== request.identity) return null;
      if (owner.uid !== this.trustedUid) fail("GATEWAY_RELEASE_DRAIN_INVALID");
      return request;
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }

  begin() {
    if (this.closed) fail("GATEWAY_RELEASE_DRAIN");
    if (process.platform === "linux") {
      try {
        if (this.readRequest()) fail("GATEWAY_RELEASE_DRAIN");
      } catch {
        // Invalid intent cannot authorize a receipt or admit fresh tool work.
        fail("GATEWAY_RELEASE_DRAIN");
      }
    }
    this.active++;
    let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      this.active--;
      this.refresh();
    };
  }

  refresh() {
    try {
      if (this.closed || this.active !== 0 || this.pendingRequests() !== 0)
        return false;
      const request = this.readRequest();
      if (!request || !this.available) return false;
      const self = this.identify(process.pid);
      if (self?.uid !== this.gatewayUid || !IDENTITY.test(self?.id ?? ""))
        return false;
      const receipt = {
        schema: 1,
        token: request.token,
        pid: process.pid,
        identity: self.id,
        revision: this.revision,
        activeRequests: 0,
        pendingRequests: 0,
      };
      if (!sameRequest(request, this.readRequest())) return false;
      try {
        const current = readRecord(this.ackPath, this.gatewayUid, 0o600);
        if (JSON.stringify(current) === JSON.stringify(receipt)) return true;
      } catch (error) {
        if (error.code !== "ENOENT") return false;
      }
      replaceRecord(this.ackPath, receipt);
      return true;
    } catch {
      // Root must see a fresh, valid receipt. Failed custody/I/O never counts.
      return false;
    }
  }

  start() {
    if (process.platform !== "linux" || this.closed || this.timer) return;
    this.refresh();
    this.timer = setInterval(() => this.refresh(), 250);
    this.timer.unref();
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.timer = null;
  }
}

export function createGatewayReleaseDrain({ revision, pendingRequests }) {
  return new GatewayReleaseDrain({ revision, pendingRequests });
}
