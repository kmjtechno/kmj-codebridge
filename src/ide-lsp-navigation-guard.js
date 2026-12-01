// Internal host policy. Caller MUST authenticate and root-check every URI.
import { fileURLToPath, pathToFileURL } from "node:url";
const METHODS = new Set(["textDocument/definition", "textDocument/references"]);
const MAX_RESULT = 64;
const MAX_COORD = 2147483647;
function record(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
function canonical(v) {
  if (typeof v !== "string" || v.length > 4096) return false;
  try {
    const u = new URL(v);
    return (
      u.protocol === "file:" &&
      !u.host &&
      !u.search &&
      !u.hash &&
      pathToFileURL(fileURLToPath(u)).href === v
    );
  } catch {
    return false;
  }
}
function position(p) {
  if (
    !record(p) ||
    !Number.isSafeInteger(p.line) ||
    p.line < 0 ||
    p.line > MAX_COORD ||
    !Number.isSafeInteger(p.character) ||
    p.character < 0 ||
    p.character > MAX_COORD
  )
    throw Error("LSP_LOCATION_INVALID");
  return { line: p.line, character: p.character };
}
function range(r) {
  if (!record(r)) throw Error("LSP_LOCATION_INVALID");
  const start = position(r.start),
    end = position(r.end);
  if (
    start.line > end.line ||
    (start.line === end.line && start.character > end.character)
  )
    throw Error("LSP_LOCATION_INVALID");
  return { start, end };
}
// Remove untrusted LSP extras (raw source, edits, command data).
// No URI can be admitted just because it appears in an LSP response.
export function sanitizeLspNavigationLocations({
  method,
  result,
  allowedDocumentUris,
  maxResults = MAX_RESULT,
}) {
  if (!METHODS.has(method)) throw Error("LSP_RESULT_METHOD_DENIED");
  if (
    !Array.isArray(allowedDocumentUris) ||
    allowedDocumentUris.length < 1 ||
    allowedDocumentUris.length > 128 ||
    !allowedDocumentUris.every(canonical) ||
    !Number.isSafeInteger(maxResults) ||
    maxResults < 1 ||
    maxResults > MAX_RESULT
  )
    throw Error("LSP_RESULT_SCOPE_INVALID");
  const allowed = new Set(allowedDocumentUris);
  if (allowed.size !== allowedDocumentUris.length)
    throw Error("LSP_RESULT_SCOPE_INVALID");
  if (result === null) return [];
  const items = Array.isArray(result) ? result : [result];
  if (items.length > maxResults) throw Error("LSP_RESULT_LIMIT");
  return items.map((item) => {
    if (!record(item)) throw Error("LSP_LOCATION_INVALID");
    const link = Object.hasOwn(item, "targetUri");
    if (link && method !== "textDocument/definition")
      throw Error("LSP_LOCATION_INVALID");
    const uri = link ? item.targetUri : item.uri;
    if (!canonical(uri) || !allowed.has(uri))
      throw Error("LSP_LOCATION_SCOPE_DENIED");
    return { uri, range: range(link ? item.targetSelectionRange : item.range) };
  });
}
