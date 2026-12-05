// Internal integration for an already initialized, authorized local LSP.
// This is not a server launcher, MCP tool, or grant. The trusted host owns
// process lifecycle, project containment, document versions and source consent.
import {
  acceptLspReadOnlyReply,
  buildLspReadOnlyRequest,
  LspFrameDecoder,
} from "./ide-lsp-readonly.js";
import { sanitizeLspNavigationLocations } from "./ide-lsp-navigation-guard.js";
import { sanitizeLspReadOnlyDisplay } from "./ide-lsp-display-sanitizer.js";

const NAVIGATION_METHODS = new Set([
  "textDocument/definition",
  "textDocument/references",
]);
const DISPLAY_METHODS = new Set([
  "textDocument/hover",
  "textDocument/completion",
  "textDocument/documentSymbol",
  "textDocument/diagnostic",
]);
const NOTIFICATIONS = new Set([
  "textDocument/publishDiagnostics",
  "window/logMessage",
  "window/showMessage",
  "$/progress",
  "telemetry/event",
]);
const MAX_PENDING = 16;

export function createLspNavigationSession({
  write,
  closeTransport,
  authorizeDocument,
  timeoutMs = 5000,
}) {
  if (
    typeof write !== "function" ||
    typeof closeTransport !== "function" ||
    typeof authorizeDocument !== "function" ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 100 ||
    timeoutMs > 30000
  )
    throw Error("LSP_SESSION_INVALID");
  const decoder = new LspFrameDecoder();
  const pending = new Map();
  let closed = false;
  let transportCloseFailed = false;
  let sequence = 0;

  function take(id) {
    const entry = pending.get(id);
    if (!entry) return null;
    pending.delete(id);
    clearTimeout(entry.timer);
    entry.signal?.removeEventListener("abort", entry.onAbort);
    return entry;
  }

  function close() {
    if (closed) return;
    closed = true;
    for (const id of pending.keys()) {
      take(id).reject(Error("LSP_SESSION_CLOSED"));
    }
    // Closing this session does not attest that an external process exited.
    try {
      closeTransport();
    } catch {
      // Keep the session closed even if the trusted host cleanup fails.
      transportCloseFailed = true;
    }
  }

  function scopeFor(key) {
    if (
      typeof key !== "string" ||
      key.length < 1 ||
      key.length > 1024 ||
      key.includes("\0")
    )
      throw Error("LSP_DOCUMENT_DENIED");
    const scope = authorizeDocument(key);
    if (
      !scope ||
      !scope.document ||
      !Array.isArray(scope.allowedDocumentUris) ||
      !scope.allowedDocumentUris.includes(scope.document.uri)
    )
      throw Error("LSP_DOCUMENT_DENIED");
    // Validate the host's entire allowlist before sending any request.
    sanitizeLspNavigationLocations({
      method: "textDocument/definition",
      result: [],
      allowedDocumentUris: scope.allowedDocumentUris,
    });
    return scope;
  }

  function request({ method, documentKey, position, signal } = {}) {
    if (closed) return Promise.reject(Error("LSP_SESSION_CLOSED"));
    if (signal !== undefined && !(signal instanceof AbortSignal))
      return Promise.reject(Error("LSP_CANCEL_SIGNAL_INVALID"));
    if (signal?.aborted)
      return Promise.reject(Error("LSP_REQUEST_CANCELLED"));
    if (!NAVIGATION_METHODS.has(method) && !DISPLAY_METHODS.has(method))
      return Promise.reject(Error("LSP_SESSION_METHOD_DENIED"));
    if (pending.size >= MAX_PENDING)
      return Promise.reject(Error("LSP_PENDING_LIMIT"));
    if (sequence >= Number.MAX_SAFE_INTEGER)
      return Promise.reject(Error("LSP_SEQUENCE_EXHAUSTED"));
    const id = ++sequence;
    let encoded;
    try {
      const scope = scopeFor(documentKey);
      encoded = buildLspReadOnlyRequest({
        id,
        method,
        document: scope.document,
        position,
      });
    } catch {
      return Promise.reject(Error("LSP_REQUEST_DENIED"));
    }
    if (closed) return Promise.reject(Error("LSP_SESSION_CLOSED"));
    if (signal?.aborted)
      return Promise.reject(Error("LSP_REQUEST_CANCELLED"));
    return new Promise((resolve, reject) => {
      // A cancelled in-flight request can still have a late server reply.
      // Close this dedicated session rather than accept ambiguous replies or
      // replay work. Only the trusted host may open a replacement session.
      const onAbort = () => {
        if (!take(id)) return;
        reject(Error("LSP_REQUEST_CANCELLED"));
        close();
      };
      const timer = setTimeout(() => {
        if (!take(id)) return;
        reject(Error("LSP_REQUEST_TIMEOUT"));
        close();
      }, timeoutMs);
      pending.set(id, {
        resolve,
        reject,
        timer,
        method,
        documentKey,
        ticket: encoded.ticket,
        signal,
        onAbort,
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) {
        onAbort();
        return;
      }
      try {
        write(encoded.frame);
      } catch {
        close();
      }
    });
  }

  function receive(chunk) {
    if (closed) return;
    try {
      for (const message of decoder.push(chunk)) {
        if (closed) return;
        if (Object.hasOwn(message, "method")) {
          // Never execute reverse requests or retain raw diagnostic data.
          if (
            Object.hasOwn(message, "id") ||
            !NOTIFICATIONS.has(message.method)
          )
            throw Error("LSP_SERVER_REQUEST_DENIED");
          continue;
        }
        const entry = pending.get(message.id);
        if (!entry) throw Error("LSP_RESPONSE_UNCORRELATED");
        if (Object.hasOwn(message, "error")) {
          if (Object.hasOwn(message, "result"))
            throw Error("LSP_RESPONSE_UNVERIFIED");
          take(message.id).reject(Error("LSP_SERVER_ERROR"));
          continue;
        }
        // Recheck both document version and every target URI after the reply.
        // No previously authorized scope is cached across this boundary.
        const scope = scopeFor(entry.documentKey);
        const raw = acceptLspReadOnlyReply(
          entry.ticket,
          message,
          scope.document,
        );
        // Display-only methods never return executable edits or raw replies.
        const result = NAVIGATION_METHODS.has(entry.method)
          ? sanitizeLspNavigationLocations({
              method: entry.method,
              result: raw,
              allowedDocumentUris: scope.allowedDocumentUris,
            })
          : sanitizeLspReadOnlyDisplay({
              method: entry.method,
              result: raw,
              documentUri: scope.document.uri,
            });
        // Host authorization callbacks may synchronously cancel the session.
        // Do not deliver any response after the request is no longer pending.
        take(message.id)?.resolve(result);
      }
    } catch {
      close();
      throw Error("LSP_SESSION_PROTOCOL_FAILURE");
    }
  }

  return Object.freeze({
    request,
    receive,
    close,
    status() {
      return { closed, pending: pending.size, transportCloseFailed };
    },
  });
}
