// Closed wire-format primitives for the native owner-session channel. These
// functions do not open a pipe, launch/stop a process, authenticate a peer, or
// attest gateway health. Production must separately hold native process/pipe
// custody and verify the one-time gateway ticket through its own HTTPS request.
export const WINDOWS_NATIVE_SESSION_PROTOCOL = "KMJ_NATIVE_OWNER_SESSION_V2";
export const WINDOWS_NATIVE_SESSION_FRAME_MAX = 4096;
export const WINDOWS_NATIVE_SESSION_REQUEST_LIMIT = 1024;

const UINT32_MAX = 0xffffffff;
const SCOPE = /^[A-Za-z0-9_-]{1,64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SHA40 = /^[a-f0-9]{40}$/;
const SHA64 = /^[a-f0-9]{64}$/;
const OPERATIONS = new Set([
  "observe",
  "close_admission",
  "reopen_admission",
  "stop_committed_predecessor",
]);
const FAILURE_CODES = new Set([
  "AGENT_NOT_READY",
  "BINDING_MISMATCH",
  "GATEWAY_UNAVAILABLE",
  "GATEWAY_SCOPE_UNVERIFIED",
  "DRAIN_UNVERIFIED",
  "REOPEN_UNVERIFIED",
  "STOP_UNVERIFIED",
  "SESSION_CLOSING",
]);
const COMMON = Object.freeze([
  "schema",
  "protocol",
  "kind",
  "operation",
  "transactionId",
  "launchId",
  "nonce",
  "requestId",
  "tenant",
  "device",
  "project",
  "projectSetSha256",
  "sequence",
  "revision",
  "releaseManifestSha256",
  "nativePairManifestSha256",
  "journalSha256",
]);
const SESSION_BINDING = Object.freeze([
  "transactionId",
  "launchId",
  "nonce",
  "tenant",
  "device",
  "project",
  "projectSetSha256",
  "sequence",
  "revision",
  "releaseManifestSha256",
  "nativePairManifestSha256",
]);
const OBSERVATION = Object.freeze([
  "gatewayChallenge",
  "state",
  "agentPid",
  "admission",
  "activeRequests",
  "pendingResponses",
  "activeJobs",
  "queuedJobs",
  "workersIdle",
  "gatewayTicket",
]);

function reject(code = "WINDOWS_NATIVE_SESSION_MESSAGE_INVALID") {
  throw new Error(code);
}
function exact(value, fields) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((field) => Object.hasOwn(value, field))
  );
}
function integer(value, minimum, maximum) {
  return (
    Number.isSafeInteger(value) &&
    !Object.is(value, -0) &&
    value >= minimum &&
    value <= maximum
  );
}
function matches(pattern, value) {
  return typeof value === "string" && pattern.exec(value)?.[0] === value;
}
function validSessionBinding(value) {
  return (
    matches(UUID, value.transactionId) &&
    matches(UUID, value.launchId) &&
    matches(SHA64, value.nonce) &&
    matches(SCOPE, value.tenant) &&
    matches(SCOPE, value.device) &&
    matches(SCOPE, value.project) &&
    matches(SHA64, value.projectSetSha256) &&
    integer(value.sequence, 1, Number.MAX_SAFE_INTEGER) &&
    matches(SHA40, value.revision) &&
    matches(SHA64, value.releaseManifestSha256) &&
    matches(SHA64, value.nativePairManifestSha256)
  );
}
function isReportedIdle(value) {
  return (
    value.activeRequests === 0 &&
    value.pendingResponses === 0 &&
    value.activeJobs === 0 &&
    value.queuedJobs === 0 &&
    value.workersIdle === true
  );
}

function canonicalMessage(value) {
  if (
    value === null ||
    typeof value !== "object" ||
    value.schema !== 2 ||
    value.protocol !== WINDOWS_NATIVE_SESSION_PROTOCOL ||
    !OPERATIONS.has(value.operation) ||
    !validSessionBinding(value) ||
    !integer(value.requestId, 1, Number.MAX_SAFE_INTEGER) ||
    !matches(SHA64, value.journalSha256)
  )
    reject();
  const stopping = value.operation === "stop_committed_predecessor";
  let fields;
  if (value.kind === "request") {
    fields = stopping ? COMMON : [...COMMON, "gatewayChallenge"];
    if (!stopping && !matches(SHA64, value.gatewayChallenge)) reject();
  } else if (value.kind === "observation") {
    fields = [...COMMON, ...OBSERVATION];
    if (
      stopping ||
      !matches(SHA64, value.gatewayChallenge) ||
      !matches(SHA64, value.gatewayTicket) ||
      !integer(value.agentPid, 1, UINT32_MAX) ||
      !["open", "closed"].includes(value.admission) ||
      !["activeRequests", "pendingResponses", "activeJobs", "queuedJobs"].every(
        (name) => integer(value[name], 0, UINT32_MAX),
      ) ||
      typeof value.workersIdle !== "boolean"
    )
      reject();
    const idle = isReportedIdle(value);
    const stateMatches =
      (value.operation === "observe" && value.state === "OBSERVED") ||
      (value.operation === "reopen_admission" &&
        value.state === "RESUMED" &&
        value.admission === "open") ||
      (value.operation === "close_admission" &&
        ((value.state === "DRAINED" && value.admission === "closed" && idle) ||
          (value.state === "DRAINING" &&
            value.admission === "closed" &&
            !idle) ||
          (value.state === "BUSY_UNCHANGED" &&
            value.admission === "open" &&
            !idle)));
    if (!stateMatches) reject();
  } else if (value.kind === "ack") {
    fields = [...COMMON, "status"];
    if (!stopping || value.status !== "STOPPING") reject();
  } else if (value.kind === "failure") {
    fields = [...COMMON, "code"];
    if (!FAILURE_CODES.has(value.code)) reject();
  } else reject();
  if (!exact(value, fields)) reject();
  const message = Object.fromEntries(
    fields.map((field) => [field, value[field]]),
  );
  const bytes = Buffer.from(JSON.stringify(message), "utf8");
  if (bytes.length > WINDOWS_NATIVE_SESSION_FRAME_MAX) reject();
  return { message: Object.freeze(message), bytes };
}

// Proposal objects may have any insertion order; raw wire bytes must use this
// exact representation. A canonical message is still an unauthenticated claim.
export function prepareWindowsNativeSessionMessage(value) {
  return canonicalMessage(value).bytes;
}

export function parseWindowsNativeSessionMessage(bytes) {
  if (
    !Buffer.isBuffer(bytes) ||
    bytes.length < 1 ||
    bytes.length > WINDOWS_NATIVE_SESSION_FRAME_MAX
  )
    reject();
  try {
    const canonical = canonicalMessage(JSON.parse(bytes.toString("utf8")));
    // Also rejects invalid UTF8, duplicate keys, escapes, whitespace, alternate
    // number encodings, extra properties and reordered canonical fields.
    if (!bytes.equals(canonical.bytes)) reject();
    return canonical.message;
  } catch {
    reject();
  }
}

export function frameWindowsNativeSessionMessage(value) {
  const bytes = prepareWindowsNativeSessionMessage(value);
  const frame = Buffer.allocUnsafe(4 + bytes.length);
  frame.writeUInt32LE(bytes.length, 0);
  bytes.copy(frame, 4);
  return frame;
}

// Bounded stream decoder. It never buffers an attacker-selected length before
// checking the cap; after any bad/partial frame the connection stays poisoned.
export class WindowsNativeSessionFrameDecoder {
  #header = Buffer.alloc(4);
  #headerUsed = 0;
  #payload = null;
  #payloadUsed = 0;
  #failed = false;
  #ended = false;
  #onMessage;
  constructor(onMessage) {
    if (typeof onMessage !== "function") reject();
    this.#onMessage = onMessage;
  }
  write(chunk) {
    if (this.#failed || this.#ended) reject("WINDOWS_NATIVE_SESSION_CLOSED");
    try {
      if (!Buffer.isBuffer(chunk)) reject();
      let offset = 0;
      while (offset < chunk.length) {
        if (this.#payload === null) {
          const take = Math.min(4 - this.#headerUsed, chunk.length - offset);
          chunk.copy(this.#header, this.#headerUsed, offset, offset + take);
          offset += take;
          this.#headerUsed += take;
          if (this.#headerUsed !== 4) continue;
          const length = this.#header.readUInt32LE(0);
          if (length < 1 || length > WINDOWS_NATIVE_SESSION_FRAME_MAX) reject();
          this.#payload = Buffer.allocUnsafe(length);
          this.#payloadUsed = 0;
        }
        const take = Math.min(
          this.#payload.length - this.#payloadUsed,
          chunk.length - offset,
        );
        chunk.copy(this.#payload, this.#payloadUsed, offset, offset + take);
        offset += take;
        this.#payloadUsed += take;
        if (this.#payloadUsed !== this.#payload.length) continue;
        const message = parseWindowsNativeSessionMessage(this.#payload);
        this.#headerUsed = 0;
        this.#payload = null;
        this.#payloadUsed = 0;
        // No asynchronous operation queue is created by the framing layer.
        // The session state machine must reject overlapping requests itself.
        this.#onMessage(message);
      }
    } catch {
      this.#failed = true;
      this.#payload = null;
      reject("WINDOWS_NATIVE_SESSION_FRAME_INVALID");
    }
  }
  end() {
    if (this.#failed || this.#ended) reject("WINDOWS_NATIVE_SESSION_CLOSED");
    this.#ended = true;
    if (this.#headerUsed !== 0 || this.#payload !== null) {
      this.#failed = true;
      this.#payload = null;
      reject("WINDOWS_NATIVE_SESSION_FRAME_INCOMPLETE");
    }
  }
}

// This is only correlation/replay state. Creating it does not authenticate a
// peer or authorize any lifecycle operation. A reconnect needs a new nonce.
export class WindowsNativeSessionRequestSequence {
  #binding;
  #last = 0;
  #outstanding = null;
  #challenges = new Set();
  #failed = false;
  constructor(binding) {
    if (!exact(binding, SESSION_BINDING) || !validSessionBinding(binding))
      reject();
    this.#binding = Object.freeze({ ...binding });
  }
  admit(value) {
    if (this.#failed) reject("WINDOWS_NATIVE_SESSION_CLOSED");
    try {
      const { message } = canonicalMessage(value);
      if (
        message.kind !== "request" ||
        this.#outstanding !== null ||
        this.#last >= WINDOWS_NATIVE_SESSION_REQUEST_LIMIT ||
        message.requestId !== this.#last + 1 ||
        SESSION_BINDING.some((key) => message[key] !== this.#binding[key]) ||
        (message.gatewayChallenge !== undefined &&
          this.#challenges.has(message.gatewayChallenge))
      )
        reject();
      this.#last = message.requestId;
      this.#outstanding = message;
      if (message.gatewayChallenge !== undefined)
        this.#challenges.add(message.gatewayChallenge);
      return message;
    } catch {
      this.#failed = true;
      reject("WINDOWS_NATIVE_SESSION_REQUEST_UNVERIFIED");
    }
  }
  finish(value) {
    if (this.#failed) reject("WINDOWS_NATIVE_SESSION_CLOSED");
    if (!windowsNativeSessionResponseMatches(this.#outstanding, value)) {
      this.#failed = true;
      reject("WINDOWS_NATIVE_SESSION_RESPONSE_UNVERIFIED");
    }
    this.#outstanding = null;
  }
}

export function windowsNativeSessionResponseMatches(request, response) {
  try {
    const left = canonicalMessage(request).message;
    const right = canonicalMessage(response).message;
    if (
      left.kind !== "request" ||
      right.kind === "request" ||
      COMMON.some((key) => key !== "kind" && left[key] !== right[key])
    )
      return false;
    return (
      right.kind === "failure" ||
      (left.operation === "stop_committed_predecessor"
        ? right.kind === "ack"
        : right.kind === "observation" &&
          right.gatewayChallenge === left.gatewayChallenge)
    );
  } catch {
    return false;
  }
}
