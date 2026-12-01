import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { sanitizeLspNavigationLocations as sanitize } from "../src/ide-lsp-navigation-guard.js";
const uri = pathToFileURL(path.resolve("test/code.js")).href;
const foreign = pathToFileURL(path.resolve("private/code.js")).href;
const range = {
  start: { line: 2, character: 1 },
  end: { line: 3, character: 4 },
};
const scope = { method: "textDocument/definition", allowedDocumentUris: [uri] };
test("only returns allowlisted navigation coordinates", () => {
  assert.deepEqual(
    sanitize({
      ...scope,
      result: [
        { uri, range, data: "secret" },
        { targetUri: uri, targetSelectionRange: range, data: "secret" },
      ],
    }),
    [
      { uri, range },
      { uri, range },
    ],
  );
  assert.deepEqual(sanitize({ ...scope, result: null }), []);
});
test("rejects foreign and ambiguous URIs", () => {
  for (const input of [
    foreign,
    "https://example.com/a.js",
    "file://remote/a",
    "file:///tmp/../wrong.js",
    uri + "?query",
  ]) {
    assert.throws(
      () => sanitize({ ...scope, result: { uri: input, range } }),
      /LSP_LOCATION_SCOPE_DENIED/,
    );
  }
  assert.throws(
    () => sanitize({ ...scope, allowedDocumentUris: [uri, uri], result: [] }),
    /LSP_RESULT_SCOPE_INVALID/,
  );
});
test("rejects inverted/invalid coordinates and unexpected link types", () => {
  for (const start of [
    { line: -1, character: 0 },
    { line: 0.5, character: 0 },
    { line: 2147483648, character: 0 },
    { line: 0, character: "1" },
    { line: 4, character: 0 },
  ])
    assert.throws(
      () =>
        sanitize({
          ...scope,
          result: { uri, range: { start, end: range.end } },
        }),
      /LSP_LOCATION_INVALID/,
    );
  assert.throws(
    () =>
      sanitize({
        ...scope,
        method: "textDocument/references",
        result: { targetUri: uri, targetSelectionRange: range },
      }),
    /LSP_LOCATION_INVALID/,
  );
});
test("rejects oversized result and unsupported methods", () => {
  assert.throws(
    () => sanitize({ ...scope, result: Array(65).fill({ uri, range }) }),
    /LSP_RESULT_LIMIT/,
  );
  assert.throws(
    () => sanitize({ ...scope, result: [], maxResults: 1000 }),
    /LSP_RESULT_SCOPE_INVALID/,
  );
  assert.throws(
    () =>
      sanitize({ ...scope, method: "workspace/executeCommand", result: [] }),
    /LSP_RESULT_METHOD_DENIED/,
  );
});
