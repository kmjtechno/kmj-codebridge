import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { performance } from "node:perf_hooks";
import { CodeBridgeError, fail } from "./errors.js";

export const WINDOWS_NATIVE_HEALTH_PROTOCOL = "KMJ_NATIVE_GATEWAY_HEALTH_V1";
export const WINDOWS_NATIVE_HEALTH_ISSUE = "/agent/native-health/issue";
export const WINDOWS_NATIVE_HEALTH_VERIFY = "/agent/native-health/verify";
export const WINDOWS_NATIVE_HEALTH_TTL_MS = 30000;
export const WINDOWS_NATIVE_HEALTH_BINDING_FIELDS = Object.freeze([
  "transactionId",
  "launchId",
  "nonce",
  "operation",
  "requestId",
  "tenant",
  "device",
  "project",
  "projectSetSha256",
  "sequence",
  "revision",
  "nativePairManifestSha256",
  "releaseManifestSha256",
  "journalSha256",
  "gatewayChallenge",
]);
const BASE_FIELDS = [
  "schema",
  "protocol",
  ...WINDOWS_NATIVE_HEALTH_BINDING_FIELDS,
];
const ISSUE_FIELDS = [...BASE_FIELDS, "projects", "launchSecretSha256"];
const VERIFY_FIELDS = [...BASE_FIELDS, "ticket"];
const AUTHORITY_FIELDS = [
  "tenant",
  "device",
  "tokenHash",
  "projects",
  "grantsSha256",
  "authenticatedAt",
];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SCOPE = /^[A-Za-z0-9_-]{1,64}$/;
const SHA40 = /^[0-9a-f]{40}$/;
const SHA64 = /^[0-9a-f]{64}$/;
const OPERATIONS = new Set(["observe", "close_admission", "reopen_admission"]);
const MAX_PENDING = 256;
const MAX_AGENT_PENDING = 4;
const MAX_ISSUES_PER_WINDOW = 30;
const BODY_LIMIT = { issue: 16384, verify: 4096 };
const ERROR_STATUS = Object.freeze({
  NATIVE_HEALTH_REQUEST_INVALID: 400,
  NATIVE_HEALTH_BODY_TOO_LARGE: 413,
  NATIVE_HEALTH_BODY_TIMEOUT: 408,
  NATIVE_HEALTH_UNAUTHORIZED: 401,
  NATIVE_HEALTH_SCOPE_UNVERIFIED: 403,
  NATIVE_HEALTH_CAPACITY: 429,
  NATIVE_HEALTH_UNAVAILABLE: 503,
});

function matches(pattern, value) {
  return typeof value === "string" && pattern.exec(value)?.[0] === value;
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
function positive(value) {
  return Number.isSafeInteger(value) && value > 0;
}
function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}
function projectsValid(projects) {
  return (
    Array.isArray(projects) &&
    projects.length >= 1 &&
    projects.length <= 100 &&
    projects.every(
      (project, index) =>
        matches(SCOPE, project) &&
        (index === 0 || projects[index - 1] < project),
    )
  );
}

// ASCII project IDs are sorted, unique and hashed as their exact JSON array.
export function windowsNativeProjectSetSha256(projects) {
  if (!projectsValid(projects)) fail("NATIVE_HEALTH_REQUEST_INVALID");
  return digest(Buffer.from(JSON.stringify(projects), "utf8"));
}

function canonicalRequest(kind, value) {
  const fields =
    kind === "issue" ? ISSUE_FIELDS : kind === "verify" ? VERIFY_FIELDS : [];
  if (
    fields.length === 0 ||
    !exact(value, fields) ||
    value.schema !== 1 ||
    value.protocol !== WINDOWS_NATIVE_HEALTH_PROTOCOL ||
    !matches(UUID, value.transactionId) ||
    !matches(UUID, value.launchId) ||
    !OPERATIONS.has(value.operation) ||
    !positive(value.requestId) ||
    !positive(value.sequence) ||
    !["tenant", "device", "project"].every((key) =>
      matches(SCOPE, value[key]),
    ) ||
    !matches(SHA40, value.revision) ||
    ![
      "nonce",
      "projectSetSha256",
      "nativePairManifestSha256",
      "releaseManifestSha256",
      "journalSha256",
      "gatewayChallenge",
    ].every((key) => matches(SHA64, value[key])) ||
    (kind === "issue" &&
      (!projectsValid(value.projects) ||
        !value.projects.includes(value.project) ||
        windowsNativeProjectSetSha256(value.projects) !==
          value.projectSetSha256 ||
        !matches(SHA64, value.launchSecretSha256))) ||
    (kind === "verify" && !matches(SHA64, value.ticket))
  )
    fail("NATIVE_HEALTH_REQUEST_INVALID");
  const message = Object.fromEntries(
    fields.map((field) => [
      field,
      field === "projects" ? [...value[field]] : value[field],
    ]),
  );
  const bytes = Buffer.from(JSON.stringify(message), "utf8");
  if (bytes.length > BODY_LIMIT[kind]) fail("NATIVE_HEALTH_BODY_TOO_LARGE");
  if (message.projects) Object.freeze(message.projects);
  return { message: Object.freeze(message), bytes };
}

export function prepareWindowsNativeHealthRequest(kind, value) {
  return canonicalRequest(kind, value).bytes;
}

// Exact canonical bytes reject duplicate keys, invalid UTF8, alternate numbers,
// escapes, whitespace and reordered fields, not just the parsed object's shape.
export function parseWindowsNativeHealthRequest(kind, bytes) {
  if (!Buffer.isBuffer(bytes) || !BODY_LIMIT[kind] || bytes.length < 1)
    fail("NATIVE_HEALTH_REQUEST_INVALID");
  if (bytes.length > BODY_LIMIT[kind]) fail("NATIVE_HEALTH_BODY_TOO_LARGE");
  let value;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    fail("NATIVE_HEALTH_REQUEST_INVALID");
  }
  const canonical = canonicalRequest(kind, value);
  if (!bytes.equals(canonical.bytes)) fail("NATIVE_HEALTH_REQUEST_INVALID");
  return canonical.message;
}

export function readWindowsNativeHealthRequest(stream, kind) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stream.off("data", onData);
      stream.off("end", onEnd);
      stream.off("error", onError);
      stream.off("aborted", onError);
      if (error) reject(error);
      else {
        try {
          resolve(
            parseWindowsNativeHealthRequest(kind, Buffer.concat(chunks, size)),
          );
        } catch (failure) {
          reject(failure);
        }
      }
    };
    const onData = (raw) => {
      const chunk = Buffer.from(raw);
      size += chunk.length;
      if (!BODY_LIMIT[kind] || size > BODY_LIMIT[kind]) {
        finish(new CodeBridgeError("NATIVE_HEALTH_BODY_TOO_LARGE"));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => finish();
    const onError = () =>
      finish(new CodeBridgeError("NATIVE_HEALTH_REQUEST_INVALID"));
    const timer = setTimeout(
      () => finish(new CodeBridgeError("NATIVE_HEALTH_BODY_TIMEOUT")),
      5000,
    );
    timer.unref?.();
    stream.on("data", onData);
    stream.once("end", onEnd);
    stream.once("error", onError);
    stream.once("aborted", onError);
  });
}

// Object keys sort recursively; array order is preserved. The gateway hashes
// the same public tools/list objects it actually serves, not a caller receipt.
export function windowsNativeCatalogSha256(tools) {
  const canonical = (value) => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value !== null && typeof value === "object")
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, canonical(value[key])]),
      );
    return value;
  };
  if (!Array.isArray(tools) || tools.length === 0)
    fail("NATIVE_HEALTH_UNAVAILABLE");
  return digest(Buffer.from(JSON.stringify(canonical(tools)), "utf8"));
}

function authorityValid(authority, now) {
  return (
    exact(authority, AUTHORITY_FIELDS) &&
    matches(SCOPE, authority.tenant) &&
    matches(SCOPE, authority.device) &&
    matches(SHA64, authority.tokenHash) &&
    matches(SHA64, authority.grantsSha256) &&
    projectsValid(authority.projects) &&
    Number.isFinite(authority.authenticatedAt) &&
    authority.authenticatedAt <= now &&
    now - authority.authenticatedAt < WINDOWS_NATIVE_HEALTH_TTL_MS
  );
}
function sameAuthority(left, right) {
  return (
    ["tenant", "device", "tokenHash", "grantsSha256"].every(
      (key) => left[key] === right[key],
    ) && JSON.stringify(left.projects) === JSON.stringify(right.projects)
  );
}

// This service proves only a fresh, authenticated issuance and exact client
// claims. It never attests the Node runtime, Windows process, idle state or
// activation. currentAuthority is a synchronous, gateway-owned lookup, never
// request data. The broker must verify directly over its fixed trusted TLS path
// and independently compare the transcript with held native process objects.
export class WindowsNativeHealthTickets {
  #tickets = new Map();
  #rate = new Map();
  #currentAuthority;
  #now;
  #lastNow = -Infinity;
  #closed = false;
  #metadata;
  constructor({
    currentAuthority,
    catalogSha256,
    gatewayRevision = null,
    now = () => performance.now(),
  }) {
    if (
      typeof currentAuthority !== "function" ||
      typeof now !== "function" ||
      !matches(SHA64, catalogSha256) ||
      (gatewayRevision !== null && !matches(SHA40, gatewayRevision))
    )
      fail("NATIVE_HEALTH_UNAVAILABLE");
    this.#currentAuthority = currentAuthority;
    this.#now = now;
    this.#metadata = Object.freeze({ gatewayRevision, catalogSha256 });
  }
  #clock() {
    const now = this.#now();
    if (this.#closed || !Number.isFinite(now) || now < this.#lastNow)
      fail("NATIVE_HEALTH_UNAVAILABLE");
    this.#lastNow = now;
    for (const [key, value] of this.#tickets)
      if (now >= value.deadline) this.#tickets.delete(key);
    for (const [key, entries] of this.#rate) {
      const current = entries.filter(
        (entry) => now - entry.at < WINDOWS_NATIVE_HEALTH_TTL_MS,
      );
      if (current.length === 0) this.#rate.delete(key);
      else this.#rate.set(key, current);
    }
    return now;
  }
  #authority(record, now) {
    try {
      const current = this.#currentAuthority({
        tenant: record.tenant,
        device: record.device,
        tokenHash: record.tokenHash,
      });
      return authorityValid(current, now) && sameAuthority(record, current);
    } catch {
      return false;
    }
  }
  issue(value, authenticatedAuthority) {
    const request = canonicalRequest("issue", value).message;
    const now = this.#clock();
    if (
      !authorityValid(authenticatedAuthority, now) ||
      !this.#authority(authenticatedAuthority, now) ||
      request.tenant !== authenticatedAuthority.tenant ||
      request.device !== authenticatedAuthority.device ||
      JSON.stringify(request.projects) !==
        JSON.stringify(authenticatedAuthority.projects)
    )
      fail("NATIVE_HEALTH_SCOPE_UNVERIFIED");
    const issuer =
      authenticatedAuthority.tenant + "/" + authenticatedAuthority.device;
    let pending = 0;
    for (const record of this.#tickets.values()) {
      if (record.issuer !== issuer) continue;
      pending += 1;
      if (record.binding.launchId === request.launchId)
        fail("NATIVE_HEALTH_CAPACITY");
    }
    const rate = this.#rate.get(issuer) ?? [];
    const requestKey = digest(
      Buffer.from(
        JSON.stringify([request.launchId, request.nonce, request.requestId]),
        "utf8",
      ),
    );
    const challengeKey = digest(Buffer.from(request.gatewayChallenge, "hex"));
    if (
      pending >= MAX_AGENT_PENDING ||
      this.#tickets.size >= MAX_PENDING ||
      rate.length >= MAX_ISSUES_PER_WINDOW ||
      rate.some(
        (entry) =>
          entry.requestKey === requestKey ||
          entry.challengeKey === challengeKey,
      ) ||
      (!this.#rate.has(issuer) && this.#rate.size >= MAX_PENDING)
    )
      fail("NATIVE_HEALTH_CAPACITY");
    const ticketBytes = randomBytes(32);
    const ticketHash = digest(ticketBytes);
    if (this.#tickets.has(ticketHash)) fail("NATIVE_HEALTH_UNAVAILABLE");
    const binding = Object.freeze(
      Object.fromEntries(
        WINDOWS_NATIVE_HEALTH_BINDING_FIELDS.map((field) => [
          field,
          request[field],
        ]),
      ),
    );
    this.#tickets.set(ticketHash, {
      issuer,
      binding,
      launchSecretSha256: request.launchSecretSha256,
      authority: Object.freeze({
        ...authenticatedAuthority,
        projects: Object.freeze([...authenticatedAuthority.projects]),
      }),
      issuedAt: now,
      deadline: now + WINDOWS_NATIVE_HEALTH_TTL_MS,
    });
    // Only bounded claim hashes survive consumption until the same deadline;
    // this is not a ticket/secret-bearing idempotency response cache. Reissuing
    // a consumed request or challenge cannot turn it into reusable evidence.
    this.#rate.set(issuer, [...rate, { at: now, requestKey, challengeKey }]);
    return Object.freeze({
      schema: 1,
      protocol: WINDOWS_NATIVE_HEALTH_PROTOCOL,
      ticket: ticketBytes.toString("hex"),
      expiresInMs: WINDOWS_NATIVE_HEALTH_TTL_MS,
    });
  }
  verify(value, authorization) {
    const request = canonicalRequest("verify", value).message;
    const now = this.#clock();
    const match =
      typeof authorization === "string"
        ? /^NativeLaunch ([0-9a-f]{64})$/.exec(authorization)
        : null;
    if (!match || match[0] !== authorization)
      fail("NATIVE_HEALTH_UNAUTHORIZED");
    const key = digest(Buffer.from(request.ticket, "hex"));
    const record = this.#tickets.get(key);
    if (
      !record ||
      !timingSafeEqual(
        createHash("sha256").update(Buffer.from(match[1], "hex")).digest(),
        Buffer.from(record.launchSecretSha256, "hex"),
      ) ||
      WINDOWS_NATIVE_HEALTH_BINDING_FIELDS.some(
        (field) => request[field] !== record.binding[field],
      ) ||
      !this.#authority(record.authority, now)
    )
      fail("NATIVE_HEALTH_UNAUTHORIZED");
    // No await or external mutation between lookup, validation and consume.
    // Failed guesses never consume someone else's valid ticket. A lost success
    // response requires a new request/challenge, not replay of this ticket.
    this.#tickets.delete(key);
    return Object.freeze({
      schema: 1,
      protocol: WINDOWS_NATIVE_HEALTH_PROTOCOL,
      state: "VERIFIED_ISSUANCE",
      ...record.binding,
      ...this.#metadata,
      scopeAuthenticatedAtIssue: true,
      runtimeCustodyVerified: false,
    });
  }
  invalidateAuthority(tokenHash) {
    if (!matches(SHA64, tokenHash)) fail("NATIVE_HEALTH_UNAVAILABLE");
    for (const [key, record] of this.#tickets)
      if (record.authority.tokenHash === tokenHash) this.#tickets.delete(key);
  }
  close() {
    this.#closed = true;
    this.#tickets.clear();
    this.#rate.clear();
  }
}

export function windowsNativeHealthError(error) {
  const code =
    error instanceof CodeBridgeError && Object.hasOwn(ERROR_STATUS, error.code)
      ? error.code
      : "NATIVE_HEALTH_UNAVAILABLE";
  return { status: ERROR_STATUS[code], body: { error: code } };
}
