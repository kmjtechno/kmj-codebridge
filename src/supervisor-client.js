import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import {
  windowsPipeMacMatches,
  windowsPipeRequestMac,
  windowsPipeResponseMac,
} from "./windows-pipe-auth.js";
import { CodeBridgeError, fail } from "./errors.js";

export const SUPERVISOR_SOCKET = "/run/kmj-codebridge/supervisor.sock";
// A separate socket is mandatory on KMJ-elite: the legacy socket belongs to
// the Main Platform principal and must never be chmod/chgrp/ACL-shared.
export const ELITE_CLOUDOS_SUPERVISOR_SOCKET =
  "/run/kmj-codebridge-cloudos/supervisor.sock";
// The separately enrolled kmjdev agent must NOT share the Main Platform or
// CloudOS root socket. Only an operator-installed fixed read-only profile may
// listen on this exact dedicated socket.
export const ELITE_DEV_SUPERVISOR_SOCKET =
  "/run/kmj-codebridge-dev/supervisor.sock";
// The separately enrolled Mail Engine agent must never reuse the Main
// Platform, CloudOS or development root socket. Source allowlisting alone
// never installs or authorizes the separately reviewed root Supervisor.
export const ELITE_MAIL_SUPERVISOR_SOCKET =
  "/run/kmj-codebridge-mail/supervisor.sock";
export const ELITE_KRISTI_SUPERVISOR_SOCKET =
  "/run/kmj-codebridge-kristi/supervisor.sock";
export function isAuthorizedSupervisorSocket(
  socketPath,
  platform = process.platform,
) {
  return (
    platform !== "win32" &&
    (socketPath !== ELITE_MAIL_SUPERVISOR_SOCKET || platform === "linux") &&
    path.posix.isAbsolute(String(socketPath)) &&
    ((socketPath === ELITE_KRISTI_SUPERVISOR_SOCKET && platform === "linux") ||
      socketPath === SUPERVISOR_SOCKET ||
      socketPath === ELITE_CLOUDOS_SUPERVISOR_SOCKET ||
      socketPath === ELITE_DEV_SUPERVISOR_SOCKET ||
      socketPath === ELITE_MAIL_SUPERVISOR_SOCKET)
  );
}
const MAX_RESPONSE_BYTES = 65536;

export async function supervisorRequest(
  socketPath,
  request,
  { timeoutMs = 3000 } = {},
) {
  if (!isAuthorizedSupervisorSocket(socketPath)) fail("SUPERVISOR_UNAVAILABLE");

  return await new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: socketPath });
    let settled = false;
    let received = Buffer.alloc(0);
    const timer = setTimeout(
      () => {
        if (settled) return;
        settled = true;
        socket.destroy();
        reject(new CodeBridgeError("SUPERVISOR_TIMEOUT"));
      },
      Math.max(100, Math.min(timeoutMs, 10000)),
    );

    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      fn(value);
    };

    socket.on("connect", () => {
      socket.write(JSON.stringify(request) + "\n");
    });
    socket.on("data", (chunk) => {
      received = Buffer.concat([received, chunk]);
      if (received.length > MAX_RESPONSE_BYTES) {
        done(reject, new CodeBridgeError("SUPERVISOR_RESPONSE_TOO_LARGE"));
        return;
      }
      const newline = received.indexOf(10);
      if (newline < 0) return;
      try {
        if (newline !== received.length - 1)
          throw new Error("INVALID_SUPERVISOR_FRAME");
        const body = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            received.subarray(0, newline),
          ),
        );
        if (typeof body?.ok !== "boolean")
          throw new Error("INVALID_SUPERVISOR_FRAME");
        if (!body.ok) {
          const code =
            typeof body?.error === "string" &&
            /^SUPERVISOR_[A-Z_]+$/.test(body.error)
              ? body.error
              : "SUPERVISOR_REQUEST_FAILED";
          done(reject, new CodeBridgeError(code));
          return;
        }
        done(resolve, body.result);
      } catch {
        done(reject, new CodeBridgeError("SUPERVISOR_INVALID_RESPONSE"));
      }
    });
    socket.on("error", () => {
      done(reject, new CodeBridgeError("SUPERVISOR_UNAVAILABLE"));
    });
    socket.on("end", () =>
      done(reject, new CodeBridgeError("SUPERVISOR_INVALID_RESPONSE")),
    );
    socket.on("close", () =>
      done(reject, new CodeBridgeError("SUPERVISOR_INVALID_RESPONSE")),
    );
  });
}

const WINDOWS_PIPE =
  /^\\\\\.\\pipe\\kmj-codebridge-supervisor-[a-z0-9-]{1,40}$/;

// Windows transport: named pipe + HMAC challenge-response. The secret is read
// from an operator-owned, ACL-restricted file on every call (never cached in
// config, logs or errors). The Linux socket path above stays win32-refusing.
export async function windowsSupervisorRequest(
  { pipePath, tokenFile },
  request,
  { timeoutMs = 3000, platform = process.platform } = {},
) {
  if (platform !== "win32" || !WINDOWS_PIPE.test(String(pipePath)))
    fail("SUPERVISOR_UNAVAILABLE");
  let token;
  try {
    token = fs.readFileSync(tokenFile, "utf8").trim();
  } catch {
    fail("SUPERVISOR_UNAVAILABLE");
  }
  if (Buffer.byteLength(token) < 32) fail("SUPERVISOR_UNAVAILABLE");
  return await challengeResponseRequest({
    socketPath: pipePath,
    token,
    request,
    timeoutMs,
  });
}

// Shared handshake, exported so the protocol can be tested over a plain socket.
export async function challengeResponseRequest({
  socketPath,
  token,
  request,
  timeoutMs = 3000,
}) {
  return await new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: socketPath });
    let settled = false;
    let received = Buffer.alloc(0);
    let sent = false;
    const clientNonce = randomBytes(16).toString("hex");
    let serverNonce;
    let requestMac;
    const timer = setTimeout(
      () => done(reject, new CodeBridgeError("SUPERVISOR_TIMEOUT")),
      Math.max(100, Math.min(timeoutMs, 10000)),
    );
    function done(fn, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      fn(value);
    }
    socket.on("data", (chunk) => {
      received = Buffer.concat([received, chunk]);
      if (received.length > MAX_RESPONSE_BYTES) {
        done(reject, new CodeBridgeError("SUPERVISOR_RESPONSE_TOO_LARGE"));
        return;
      }
      const newline = received.indexOf(10);
      if (newline < 0) return;
      let body;
      try {
        body = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            received.subarray(0, newline),
          ),
        );
      } catch {
        done(reject, new CodeBridgeError("SUPERVISOR_INVALID_RESPONSE"));
        return;
      }
      if (!sent) {
        if (
          typeof body?.nonce !== "string" ||
          !/^[a-f0-9]{32}$/.test(body.nonce)
        ) {
          done(reject, new CodeBridgeError("SUPERVISOR_INVALID_RESPONSE"));
          return;
        }
        sent = true;
        received = received.subarray(newline + 1);
        serverNonce = body.nonce;
        requestMac = windowsPipeRequestMac(
          token,
          serverNonce,
          clientNonce,
          request,
        );
        // Reject unsolicited data accompanying the challenge. The response
        // must be bound to our fresh random challenge and exact request.
        if (received.length !== 0) {
          done(reject, new CodeBridgeError("SUPERVISOR_INVALID_RESPONSE"));
          return;
        }
        socket.write(
          JSON.stringify({ request, clientNonce, mac: requestMac }) + "\n",
        );
        return;
      }
      if (
        newline !== received.length - 1 ||
        typeof body?.payload !== "string" ||
        !windowsPipeMacMatches(
          windowsPipeResponseMac(
            token,
            serverNonce,
            clientNonce,
            requestMac,
            body.payload,
          ),
          body.mac,
        )
      ) {
        done(reject, new CodeBridgeError("SUPERVISOR_UNAUTHENTICATED"));
        return;
      }
      try {
        body = JSON.parse(body.payload);
        if (typeof body?.ok !== "boolean")
          throw new Error("INVALID_SUPERVISOR_FRAME");
      } catch {
        done(reject, new CodeBridgeError("SUPERVISOR_INVALID_RESPONSE"));
        return;
      }
      if (!body?.ok) {
        const code =
          typeof body?.error === "string" &&
          /^SUPERVISOR_[A-Z_]+$/.test(body.error)
            ? body.error
            : "SUPERVISOR_REQUEST_FAILED";
        done(reject, new CodeBridgeError(code));
        return;
      }
      done(resolve, body.result);
    });
    socket.on("error", () =>
      done(reject, new CodeBridgeError("SUPERVISOR_UNAVAILABLE")),
    );
    // EOF cannot complete a missing/truncated authenticated frame. Settle now
    // rather than misreporting a closed peer as a later timeout. done() keeps
    // successful authenticated replies and earlier failures single-settlement.
    socket.on("end", () =>
      done(reject, new CodeBridgeError("SUPERVISOR_INVALID_RESPONSE")),
    );
    socket.on("close", () =>
      done(reject, new CodeBridgeError("SUPERVISOR_INVALID_RESPONSE")),
    );
  });
}
