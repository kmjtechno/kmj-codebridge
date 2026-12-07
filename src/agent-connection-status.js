import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const ALLOWED = new Set([
  "CONNECTED",
  "GATEWAY_UNAUTHORIZED",
  "GATEWAY_FORBIDDEN",
  "GATEWAY_POLL_CONFLICT",
  "GATEWAY_RATE_LIMITED",
  "GATEWAY_UNAVAILABLE",
  "GATEWAY_REQUEST_REJECTED",
  "NETWORK_ERROR",
]);

export function gatewayFailureCode(status) {
  if (status === 401) return "GATEWAY_UNAUTHORIZED";
  if (status === 403) return "GATEWAY_FORBIDDEN";
  if (status === 409) return "GATEWAY_POLL_CONFLICT";
  if (status === 429) return "GATEWAY_RATE_LIMITED";
  if (Number.isInteger(status) && status >= 500 && status <= 599)
    return "GATEWAY_UNAVAILABLE";
  return "GATEWAY_REQUEST_REJECTED";
}

export class AgentConnectionRecorder {
  constructor(stateDir, { now = () => Date.now() } = {}) {
    this.file = path.join(stateDir, "connection-status.json");
    this.now = now;
    this.lastCode = null;
    this.lastWritten = 0;
  }

  record(code) {
    const safeCode = ALLOWED.has(code) ? code : "NETWORK_ERROR";
    const now = this.now();
    if (
      safeCode === this.lastCode &&
      (safeCode === "CONNECTED" || now - this.lastWritten < 30000)
    )
      return;

    const value = {
      schema: 1,
      status: safeCode === "CONNECTED" ? "connected" : "error",
      errorCode: safeCode === "CONNECTED" ? null : safeCode,
      observedAt: new Date(now).toISOString(),
    };
    const tmp = this.file + ".tmp-" + process.pid;
    try {
      fs.writeFileSync(tmp, JSON.stringify(value) + "\n", {
        mode: 0o600,
        flag: "wx",
      });
      fs.renameSync(tmp, this.file);
      this.lastCode = safeCode;
      this.lastWritten = now;
    } catch {
      // Connection diagnostics must never interrupt the agent data plane.
      try {
        fs.unlinkSync(tmp);
      } catch {}
    }
  }
}

/**
 * Local activation evidence is separate from a successful gateway response.
 * An unavailable marker cannot attest readiness, but must not discard that
 * response or trigger a retry of an already accepted request.
 */
export class AgentConnectionMarker {
  constructor(stateDir, { now = () => Date.now() } = {}) {
    this.file = path.join(stateDir, "connection.json");
    this.now = now;
    this.connected = false;
    this.retryAt = 0;
  }

  disconnected() {
    this.connected = false;
    this.retryAt = 0;
  }

  record(identity) {
    if (this.connected) return true;
    const now = this.now();
    if (now < this.retryAt) return false;
    this.retryAt = now + 5000;
    const tmp = this.file + ".tmp-" + process.pid + "-" + randomUUID();
    let fd;
    let owned = false;
    try {
      fd = fs.openSync(tmp, "wx", 0o600);
      owned = true;
      fs.writeFileSync(
        fd,
        JSON.stringify({
          connectedAt: new Date(now).toISOString(),
          ...identity,
        }),
      );
      fs.closeSync(fd);
      fd = undefined;
      fs.renameSync(tmp, this.file);
      owned = false;
      this.connected = true;
      return true;
    } catch {
      return false;
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {}
      }
      if (owned) {
        try {
          fs.unlinkSync(tmp);
        } catch {}
      }
    }
  }
}
