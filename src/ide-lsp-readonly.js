// Internal request builder for an already initialized, trusted local LSP.
// The host must resolve and authorize the document with existing project
// policy, own server lifecycle, and sanitize responses before client delivery.
// This module grants no server launch, file read, edit, or external access.
import { fileURLToPath, pathToFileURL } from "node:url";

const POSITION_METHODS = new Set([
  "textDocument/definition",
  "textDocument/references",
  "textDocument/hover",
  "textDocument/completion",
]);
const SYMBOL_METHOD = "textDocument/documentSymbol";
const MAX_POSITION = 2147483647;

function coordinate(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_POSITION;
}

function documentIdentity(document) {
  if (
    !document ||
    typeof document.uri !== "string" ||
    document.uri.length > 4096 ||
    !Number.isSafeInteger(document.version) ||
    document.version < 0
  )
    throw Error("LSP_DOCUMENT_UNVERIFIED");
  try {
    const url = new URL(document.uri);
    if (
      url.protocol !== "file:" ||
      url.host ||
      url.search ||
      url.hash ||
      url.href !== document.uri
    )
      throw Error();
    const filename = fileURLToPath(url);
    if (filename.includes("\0") || pathToFileURL(filename).href !== url.href)
      throw Error();
    return { uri: url.href, version: document.version };
  } catch {
    throw Error("LSP_DOCUMENT_UNVERIFIED");
  }
}

// Accept only a host-authorized document identity, not arbitrary LSP params.
// Version is a local fence; LSP read-only requests do not carry it on wire.
export function buildLspReadOnlyRequest({ id, method, document, position }) {
  if (!Number.isSafeInteger(id) || id < 1) throw Error("LSP_ID_INVALID");
  if (!POSITION_METHODS.has(method) && method !== SYMBOL_METHOD)
    throw Error("LSP_METHOD_DENIED");
  const identity = documentIdentity(document);
  const params = { textDocument: { uri: identity.uri } };
  if (POSITION_METHODS.has(method)) {
    if (!coordinate(position?.line) || !coordinate(position?.character))
      throw Error("LSP_POSITION_INVALID");
    params.position = { line: position.line, character: position.character };
  } else if (position !== undefined) {
    throw Error("LSP_POSITION_UNEXPECTED");
  }
  if (method === "textDocument/references")
    params.context = { includeDeclaration: true };
  const body = Buffer.from(
    JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    "utf8",
  );
  return {
    frame: Buffer.concat([
      Buffer.from(`Content-Length: ${body.length}\r\n\r\n`),
      body,
    ]),
    ticket: Object.freeze({ id, ...identity }),
  };
}

// Caller supplies a freshly re-authorized identity after receiving the reply.
// This validates correlation and freshness; it does not trust result payloads.
export function acceptLspReadOnlyReply(ticket, reply, currentDocument) {
  const current = documentIdentity(currentDocument);
  if (current.uri !== ticket.uri || current.version !== ticket.version)
    throw Error("LSP_DOCUMENT_STALE");
  if (
    !reply ||
    reply.jsonrpc !== "2.0" ||
    reply.id !== ticket.id ||
    Object.hasOwn(reply, "method") ||
    Object.hasOwn(reply, "error") ||
    !Object.hasOwn(reply, "result")
  )
    throw Error("LSP_RESPONSE_UNVERIFIED");
  // Raw LSP data can contain private paths and executable-looking edits.
  // Only an internal host response sanitizer may consume this result.
  return reply.result;
}
