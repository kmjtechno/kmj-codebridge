import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { sanitizeLspReadOnlyDisplay as sanitize } from "../src/ide-lsp-display-sanitizer.js";

const uri = pathToFileURL(path.resolve("source.js")).href;
const other = pathToFileURL(path.resolve("secret.js")).href;
const span = {
  start: { line: 1, character: 0 },
  end: { line: 4, character: 5 },
};

function inspect(method, result, documentUri = uri) {
  return sanitize({ method, result, documentUri });
}

test("hover returns literal bounded text and strips untrusted extras", () => {
  assert.deepEqual(
    inspect("textDocument/hover", {
      contents: { kind: "markdown", value: "[private](file:///secret)" },
      range: span,
      command: "execute",
    }),
    { plainText: "[private](file:///secret)", range: span },
  );
  assert.equal(inspect("textDocument/hover", null), null);
});

test("hover rejects markup objects, bidi/terminal controls and oversized payloads", () => {
  for (const contents of [
    [{ language: "js", value: "code" }],
    { kind: "bad", value: "code" },
    "test\u001b[31m",
    "test\u202eabc",
    "x".repeat(8193),
  ]) {
    assert.throws(
      () => inspect("textDocument/hover", { contents }),
      /LSP_DISPLAY_TEXT_INVALID/,
    );
  }
});

test("completion discards text edits, commands, arbitrary data and URLs", () => {
  const actual = inspect("textDocument/completion", {
    isIncomplete: false,
    items: [
      {
        label: "item",
        kind: 6,
        detail: "safe",
        textEdit: { newText: "danger", range: span },
        command: { command: "execute" },
        documentation: { kind: "markdown", value: "http://private" },
        data: { secret: "token" },
      },
    ],
  });
  assert.deepEqual(actual, {
    isIncomplete: false,
    items: [{ label: "item", kind: 6, detail: "safe" }],
  });
  assert.deepEqual(inspect("textDocument/completion", null), {
    isIncomplete: false,
    items: [],
  });
});

test("completion bounds result size, length, controls and kind", () => {
  for (const result of [
    Array(65).fill({ label: "a" }),
    [{ label: "bad\u0000" }],
    [{ label: "x".repeat(257) }],
    [{ label: "valid", kind: 999 }],
    { isIncomplete: "false", items: [] },
  ]) {
    assert.throws(
      () => inspect("textDocument/completion", result),
      /LSP_COMPLETION_INVALID|LSP_DISPLAY_TEXT_INVALID|LSP_DISPLAY_KIND_INVALID/,
    );
  }
});

test("symbols preserve same-document nesting but discard extras", () => {
  const actual = inspect("textDocument/documentSymbol", [
    {
      name: "class A",
      kind: 5,
      range: span,
      selectionRange: span,
      deprecated: true,
      children: [
        {
          name: "method",
          kind: 6,
          range: span,
          selectionRange: span,
          detail: "private",
        },
      ],
    },
  ]);
  assert.deepEqual(actual, [
    {
      name: "class A",
      kind: 5,
      range: span,
      selectionRange: span,
      children: [
        { name: "method", kind: 6, range: span, selectionRange: span },
      ],
    },
  ]);
});

test("symbol locations must match the currently authorized document", () => {
  assert.throws(
    () =>
      inspect("textDocument/documentSymbol", [
        { name: "other", kind: 6, location: { uri: other, range: span } },
      ]),
    /LSP_SYMBOL_SCOPE_DENIED/,
  );
  assert.deepEqual(
    inspect("textDocument/documentSymbol", [
      {
        name: "here",
        kind: 6,
        location: { uri, range: span },
        command: "exec",
      },
    ]),
    [{ name: "here", kind: 6, range: span, selectionRange: span }],
  );
});

test("symbols reject inverted selection, bad child nesting and deep trees", () => {
  assert.throws(
    () =>
      inspect("textDocument/documentSymbol", [
        {
          name: "wrong",
          kind: 6,
          range: span,
          selectionRange: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 1 },
          },
        },
      ]),
    /LSP_DISPLAY_RANGE_INVALID/,
  );
  let nested = { name: "level", kind: 1, range: span, selectionRange: span };
  for (let i = 0; i < 9; i++)
    nested = {
      name: "level",
      kind: 1,
      range: span,
      selectionRange: span,
      children: [nested],
    };
  assert.throws(
    () => inspect("textDocument/documentSymbol", [nested]),
    /LSP_SYMBOL_LIMIT/,
  );
});

test("unsupported methods and remote/noncanonical document URIs fail closed", () => {
  assert.throws(
    () => inspect("workspace/executeCommand", [], uri),
    /LSP_DISPLAY_METHOD_DENIED/,
  );
  for (const documentUri of [
    "https://example.com/code.js",
    "file://remote/code.js",
    uri + "?data",
  ]) {
    assert.throws(
      () => inspect("textDocument/hover", null, documentUri),
      /LSP_DOCUMENT_UNVERIFIED/,
    );
  }
});

test("full diagnostics expose only bounded same-document display fields", () => {
  assert.deepEqual(
    inspect("textDocument/diagnostic", {
      kind: "full",
      resultId: "private",
      relatedDocuments: { [other]: { kind: "full", items: [] } },
      items: [
        {
          range: span,
          message: "Missing semicolon",
          severity: 2,
          codeDescription: { href: "https://example.com" },
          relatedInformation: [{ location: { uri: other, range: span } }],
          data: "private",
        },
      ],
    }),
    { items: [{ range: span, message: "Missing semicolon", severity: 2 }] },
  );
  assert.deepEqual(
    inspect("textDocument/diagnostic", { kind: "full", items: [] }),
    { items: [] },
  );
});

test("diagnostics reject incremental, oversized and malformed reports", () => {
  for (const result of [
    { kind: "unchanged", resultId: "cached" },
    { kind: "full", items: Array(65).fill({ range: span, message: "x" }) },
    { kind: "full", items: [{ range: span, message: "x", severity: 5 }] },
    { kind: "full", items: [{ range: span, message: "x".repeat(2049) }] },
    { kind: "full", items: [{ range: span, message: "bad\u001b" }] },
    { kind: "full", items: [{ range: {}, message: "x" }] },
  ]) {
    assert.throws(
      () => inspect("textDocument/diagnostic", result),
      /LSP_DIAGNOSTICS_INVALID|LSP_DISPLAY_TEXT_INVALID|LSP_DISPLAY_RANGE_INVALID/,
    );
  }
});
