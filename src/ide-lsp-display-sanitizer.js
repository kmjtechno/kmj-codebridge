// Internal read-only LSP presentation boundary. The caller MUST independently
// authorize the current document/version and treat all returned text as literal.
// This module never delivers executable edits, command objects or raw LSP data.
import { fileURLToPath, pathToFileURL } from "node:url";

const MAX_HOVER = 8192;
const MAX_COMPLETIONS = 64;
const MAX_DIAGNOSTICS = 64;
const MAX_SYMBOLS = 128;
const MAX_DEPTH = 6;
const MAX_COORDINATE = 2147483647;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;
const METHODS = new Set([
  "textDocument/hover",
  "textDocument/completion",
  "textDocument/documentSymbol",
  "textDocument/diagnostic",
]);

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function canonicalFileUri(value) {
  if (typeof value !== "string" || value.length > 4096) return false;
  try {
    const u = new URL(value);
    return (
      u.protocol === "file:" &&
      !u.host &&
      !u.search &&
      !u.hash &&
      pathToFileURL(fileURLToPath(u)).href === value
    );
  } catch {
    return false;
  }
}

function safeText(value, limit, allowEmpty = false) {
  if (
    typeof value !== "string" ||
    value.length > limit ||
    (!allowEmpty && value.length < 1) ||
    CONTROL.test(value)
  )
    throw Error("LSP_DISPLAY_TEXT_INVALID");
  return value;
}

function position(value) {
  if (
    !record(value) ||
    !Number.isSafeInteger(value.line) ||
    value.line < 0 ||
    value.line > MAX_COORDINATE ||
    !Number.isSafeInteger(value.character) ||
    value.character < 0 ||
    value.character > MAX_COORDINATE
  )
    throw Error("LSP_DISPLAY_RANGE_INVALID");
  return { line: value.line, character: value.character };
}

function comparePosition(a, b) {
  return a.line === b.line
    ? Math.sign(a.character - b.character)
    : Math.sign(a.line - b.line);
}

function range(value) {
  if (!record(value)) throw Error("LSP_DISPLAY_RANGE_INVALID");
  const start = position(value.start);
  const end = position(value.end);
  if (comparePosition(start, end) > 0) throw Error("LSP_DISPLAY_RANGE_INVALID");
  return { start, end };
}

function inside(inner, outer) {
  return (
    comparePosition(outer.start, inner.start) <= 0 &&
    comparePosition(inner.end, outer.end) <= 0
  );
}

function kind(value) {
  if (!Number.isInteger(value) || value < 1 || value > 26)
    throw Error("LSP_DISPLAY_KIND_INVALID");
  return value;
}

function hover(result) {
  if (result === null) return null;
  if (!record(result)) throw Error("LSP_HOVER_INVALID");
  let contents = result.contents;
  if (record(contents) && ["plaintext", "markdown"].includes(contents.kind))
    contents = contents.value;
  // Decline legacy MarkedString arrays and command-bearing objects; a later
  // dedicated adapter may admit them with separate, reviewed policies.
  const text = safeText(contents, MAX_HOVER, true);
  return {
    plainText: text,
    ...(result.range === undefined ? {} : { range: range(result.range) }),
  };
}

function completion(result) {
  if (result === null) return { isIncomplete: false, items: [] };
  const isList = record(result);
  const items = isList ? result.items : result;
  if (
    !Array.isArray(items) ||
    items.length > MAX_COMPLETIONS ||
    (isList && typeof result.isIncomplete !== "boolean")
  )
    throw Error("LSP_COMPLETION_INVALID");
  return {
    isIncomplete: isList ? result.isIncomplete : false,
    items: items.map((item) => {
      if (!record(item)) throw Error("LSP_COMPLETION_INVALID");
      return {
        label: safeText(item.label, 256),
        ...(item.kind === undefined ? {} : { kind: kind(item.kind) }),
        ...(item.detail === undefined
          ? {}
          : { detail: safeText(item.detail, 512, true) }),
      };
    }),
  };
}

function documentSymbols(result, documentUri) {
  if (result === null) return [];
  if (!Array.isArray(result)) throw Error("LSP_SYMBOL_INVALID");
  let visited = 0;
  function symbol(item, depth, parentRange) {
    if (!record(item) || depth > MAX_DEPTH || ++visited > MAX_SYMBOLS)
      throw Error("LSP_SYMBOL_LIMIT");
    const name = safeText(item.name, 256);
    const symbolKind = kind(item.kind);
    let symbolRange;
    let selectionRange;
    if (item.location !== undefined) {
      if (
        !record(item.location) ||
        item.location.uri !== documentUri ||
        item.children !== undefined
      )
        throw Error("LSP_SYMBOL_SCOPE_DENIED");
      symbolRange = range(item.location.range);
      selectionRange = symbolRange;
    } else {
      symbolRange = range(item.range);
      selectionRange = range(item.selectionRange);
    }
    if (
      !inside(selectionRange, symbolRange) ||
      (parentRange && !inside(symbolRange, parentRange))
    )
      throw Error("LSP_DISPLAY_RANGE_INVALID");
    const children = item.children;
    if (children !== undefined && !Array.isArray(children))
      throw Error("LSP_SYMBOL_INVALID");
    if (children && children.length > MAX_SYMBOLS - visited)
      throw Error("LSP_SYMBOL_LIMIT");
    return {
      name,
      kind: symbolKind,
      range: symbolRange,
      selectionRange,
      ...(children
        ? {
            children: children.map((child) =>
              symbol(child, depth + 1, symbolRange),
            ),
          }
        : {}),
    };
  }
  if (result.length > MAX_SYMBOLS) throw Error("LSP_SYMBOL_LIMIT");
  return result.map((item) => symbol(item, 0, null));
}

// Full, same-document pull reports only. No related-document results,
// incremental cache tokens, code actions, links or raw server data escape.
function diagnostics(result) {
  if (
    !record(result) ||
    result.kind !== "full" ||
    !Array.isArray(result.items) ||
    result.items.length > MAX_DIAGNOSTICS
  )
    throw Error("LSP_DIAGNOSTICS_INVALID");
  return {
    items: result.items.map((item) => {
      if (
        !record(item) ||
        (item.severity !== undefined &&
          (!Number.isInteger(item.severity) ||
            item.severity < 1 ||
            item.severity > 4))
      )
        throw Error("LSP_DIAGNOSTICS_INVALID");
      return {
        range: range(item.range),
        message: safeText(item.message, 2048),
        ...(item.severity === undefined ? {} : { severity: item.severity }),
      };
    }),
  };
}

export function sanitizeLspReadOnlyDisplay({ method, result, documentUri }) {
  if (!METHODS.has(method)) throw Error("LSP_DISPLAY_METHOD_DENIED");
  if (!canonicalFileUri(documentUri)) throw Error("LSP_DOCUMENT_UNVERIFIED");
  if (method === "textDocument/hover") return hover(result);
  if (method === "textDocument/completion") return completion(result);
  if (method === "textDocument/diagnostic") return diagnostics(result);
  return documentSymbols(result, documentUri);
}
