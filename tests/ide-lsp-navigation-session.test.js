import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createLspNavigationSession } from "../src/ide-lsp-navigation-session.js";

const uri = pathToFileURL(path.resolve("source.js")).href;
const foreign = pathToFileURL(path.resolve("other.js")).href;
const position = { line: 1, character: 2 };
const range = { start: position, end: position };
const request = {
  method: "textDocument/definition",
  documentKey: "source.js",
  position,
};

function frame(value) {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  return Buffer.concat([
    Buffer.from("Content-Length: " + body.length + "\r\n\r\n"),
    body,
  ]);
}

function fixture(overrides = {}) {
  let scope = {
    document: { uri, version: 1 },
    allowedDocumentUris: [uri],
  };
  let closed = 0;
  const writes = [];
  const session = createLspNavigationSession({
    write: (bytes) => writes.push(bytes),
    closeTransport: () => closed++,
    authorizeDocument: (key) => (key === "source.js" ? scope : null),
    ...overrides,
  });
  return {
    session,
    writes,
    setScope(next) {
      scope = next;
    },
    closedCount() {
      return closed;
    },
  };
}

test("navigation session correlates fragmented replies and strips raw data", async () => {
  const f = fixture();
  const pending = f.session.request(request);
  const bytes = frame({
    jsonrpc: "2.0",
    id: 1,
    result: { uri, range, data: "private" },
  });
  for (const byte of bytes) f.session.receive(Buffer.from([byte]));
  assert.deepEqual(await pending, [{ uri, range }]);
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.session.status(), {
    closed: false,
    pending: 0,
    transportCloseFailed: false,
  });
  f.session.close();
  f.session.close();
  assert.equal(f.closedCount(), 1);
});

test("rejects unapproved request before writing any bytes", async () => {
  const f = fixture();
  await assert.rejects(
    f.session.request({ ...request, documentKey: "outside" }),
    /LSP_REQUEST_DENIED/,
  );
  await assert.rejects(
    f.session.request({ ...request, method: "workspace/executeCommand" }),
    /LSP_SESSION_METHOD_DENIED/,
  );
  assert.equal(f.writes.length, 0);
  f.session.close();
});

test("closes on stale version, revoked scope or foreign location", async () => {
  for (const variant of ["version", "revoked", "foreign"]) {
    const f = fixture();
    const pending = f.session.request(request);
    const rejection = assert.rejects(pending, /LSP_SESSION_CLOSED/);
    if (variant === "version")
      f.setScope({
        document: { uri, version: 2 },
        allowedDocumentUris: [uri],
      });
    if (variant === "revoked") f.setScope(null);
    assert.throws(
      () =>
        f.session.receive(
          frame({
            jsonrpc: "2.0",
            id: 1,
            result: { uri: variant === "foreign" ? foreign : uri, range },
          }),
        ),
      /LSP_SESSION_PROTOCOL_FAILURE/,
    );
    await rejection;
    assert.equal(f.closedCount(), 1);
  }
});

test("discards known notifications but refuses reverse requests", async () => {
  const f = fixture();
  f.session.receive(
    frame({
      jsonrpc: "2.0",
      method: "textDocument/publishDiagnostics",
      params: { secret: "not retained" },
    }),
  );
  assert.equal(f.session.status().closed, false);
  const pending = f.session.request(request);
  const rejection = assert.rejects(pending, /LSP_SESSION_CLOSED/);
  assert.throws(
    () =>
      f.session.receive(
        frame({ jsonrpc: "2.0", id: 99, method: "workspace/applyEdit" }),
      ),
    /LSP_SESSION_PROTOCOL_FAILURE/,
  );
  await rejection;
  assert.equal(f.closedCount(), 1);
});

test("enforces bounded concurrent requests and cleans up on close", async () => {
  const f = fixture();
  const pending = Array.from({ length: 16 }, () =>
    assert.rejects(f.session.request(request), /LSP_SESSION_CLOSED/),
  );
  await assert.rejects(f.session.request(request), /LSP_PENDING_LIMIT/);
  assert.equal(f.writes.length, 16);
  f.session.close();
  await Promise.all(pending);
  assert.equal(f.session.status().pending, 0);
});

test("timeouts close the dedicated transport without retransmission", async () => {
  const f = fixture({ timeoutMs: 100 });
  await assert.rejects(f.session.request(request), /LSP_REQUEST_TIMEOUT/);
  assert.equal(f.writes.length, 1);
  assert.equal(f.closedCount(), 1);
});

test("server error exposes no raw server error payload", async () => {
  const f = fixture();
  const pending = f.session.request(request);
  const rejection = assert.rejects(pending, /^Error: LSP_SERVER_ERROR$/);
  f.session.receive(
    frame({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32603, message: "private path" },
    }),
  );
  await rejection;
  assert.equal(f.session.status().pending, 0);
  f.session.close();
});

test("reports host cleanup failure without leaking error or uncaught timeout", async () => {
  const f = fixture({
    timeoutMs: 100,
    closeTransport() {
      throw Error("private process path");
    },
  });
  await assert.rejects(f.session.request(request), /LSP_REQUEST_TIMEOUT/);
  assert.deepEqual(f.session.status(), {
    closed: true,
    pending: 0,
    transportCloseFailed: true,
  });
});

test("session routes hover, completion and symbols through display policy", async () => {
  const f = fixture();
  try {
    const hover = f.session.request({
      ...request,
      method: "textDocument/hover",
    });
    const completion = f.session.request({
      ...request,
      method: "textDocument/completion",
    });
    const symbols = f.session.request({
      documentKey: request.documentKey,
      method: "textDocument/documentSymbol",
    });
    const replies = [
      {
        jsonrpc: "2.0",
        id: 2,
        result: [
          {
            label: "value",
            kind: 6,
            command: { command: "untrusted" },
            textEdit: { newText: "untrusted", range },
          },
        ],
      },
      {
        jsonrpc: "2.0",
        id: 1,
        result: {
          contents: { kind: "markdown", value: "[literal](file:///outside)" },
          range,
          command: "untrusted",
        },
      },
      {
        jsonrpc: "2.0",
        id: 3,
        result: [
          {
            name: "local",
            kind: 6,
            location: { uri, range },
            data: "untrusted",
          },
        ],
      },
    ];
    f.session.receive(Buffer.concat(replies.map(frame)));
    assert.deepEqual(await hover, {
      plainText: "[literal](file:///outside)",
      range,
    });
    assert.deepEqual(await completion, {
      isIncomplete: false,
      items: [{ label: "value", kind: 6 }],
    });
    assert.deepEqual(await symbols, [
      { name: "local", kind: 6, range, selectionRange: range },
    ]);
    const symbolRequest = f.writes[2];
    const body = JSON.parse(
      symbolRequest.subarray(symbolRequest.indexOf("\r\n\r\n") + 4),
    );
    assert.deepEqual(body.params, { textDocument: { uri } });
    assert.equal(f.session.status().pending, 0);
  } finally {
    f.session.close();
  }
});

test("display replies remain fenced by fresh authorization and scope", async () => {
  for (const variant of ["stale", "revoked", "foreign-symbol", "bad-text"]) {
    const f = fixture();
    const symbols = variant === "foreign-symbol";
    const pending = f.session.request(
      symbols
        ? {
            documentKey: request.documentKey,
            method: "textDocument/documentSymbol",
          }
        : { ...request, method: "textDocument/hover" },
    );
    const rejected = assert.rejects(pending, /LSP_SESSION_CLOSED/);
    if (variant === "stale")
      f.setScope({
        document: { uri, version: 2 },
        allowedDocumentUris: [uri],
      });
    if (variant === "revoked") f.setScope(null);
    assert.throws(
      () =>
        f.session.receive(
          frame({
            jsonrpc: "2.0",
            id: 1,
            result: symbols
              ? [
                  {
                    name: "foreign",
                    kind: 6,
                    location: { uri: foreign, range },
                  },
                ]
              : { contents: variant === "bad-text" ? "bad\u001b" : "ok" },
          }),
        ),
      /LSP_SESSION_PROTOCOL_FAILURE/,
    );
    await rejected;
    assert.equal(f.closedCount(), 1);
    assert.equal(f.session.status().pending, 0);
  }
});

test("display requests cannot bypass project allowlist or request edits", async () => {
  const f = fixture();
  try {
    f.setScope({
      document: { uri, version: 1 },
      allowedDocumentUris: [foreign],
    });
    await assert.rejects(
      f.session.request({ ...request, method: "textDocument/completion" }),
      /LSP_REQUEST_DENIED/,
    );
    await assert.rejects(
      f.session.request({ ...request, method: "textDocument/rename" }),
      /LSP_SESSION_METHOD_DENIED/,
    );
    assert.equal(f.writes.length, 0);
  } finally {
    f.session.close();
  }
});

test("pull diagnostics are version-fenced and do not expose related data", async () => {
  const f = fixture();
  const diagnostics = {
    method: "textDocument/diagnostic",
    documentKey: request.documentKey,
  };
  const first = f.session.request(diagnostics);
  const result = {
    kind: "full",
    items: [{ range, message: "warning", severity: 2, data: "private" }],
    relatedDocuments: { [foreign]: { kind: "full", items: [] } },
  };
  f.session.receive(frame({ jsonrpc: "2.0", id: 1, result }));
  assert.deepEqual(await first, {
    items: [{ range, message: "warning", severity: 2 }],
  });
  const stale = assert.rejects(
    f.session.request(diagnostics),
    /LSP_SESSION_CLOSED/,
  );
  f.setScope({ document: { uri, version: 2 }, allowedDocumentUris: [uri] });
  assert.throws(
    () => f.session.receive(frame({ jsonrpc: "2.0", id: 2, result })),
    /LSP_SESSION_PROTOCOL_FAILURE/,
  );
  await stale;
  assert.equal(f.closedCount(), 1);
});

test("pre-aborted LSP requests send no bytes and keep the session usable", async () => {
  const f = fixture();
  const controller = new AbortController();
  controller.abort("private reason");
  await assert.rejects(
    f.session.request({ ...request, signal: controller.signal }),
    /^Error: LSP_REQUEST_CANCELLED$/,
  );
  assert.equal(f.writes.length, 0);
  assert.equal(f.session.status().closed, false);
  f.session.close();
});

test("in-flight cancellation closes the session and rejects remaining work", async () => {
  const f = fixture();
  const controller = new AbortController();
  const cancelled = assert.rejects(
    f.session.request({ ...request, signal: controller.signal }),
    /^Error: LSP_REQUEST_CANCELLED$/,
  );
  const other = assert.rejects(
    f.session.request(request),
    /LSP_SESSION_CLOSED/,
  );
  controller.abort("private reason");
  await Promise.all([cancelled, other]);
  f.session.receive(frame({ jsonrpc: "2.0", id: 1, result: [] }));
  assert.equal(f.closedCount(), 1);
  assert.equal(f.session.status().pending, 0);
  assert.equal(f.writes.length, 2);
});

test("a completed request removes its abort listener", async () => {
  const f = fixture();
  const controller = new AbortController();
  const pending = f.session.request({ ...request, signal: controller.signal });
  f.session.receive(frame({ jsonrpc: "2.0", id: 1, result: [] }));
  assert.deepEqual(await pending, []);
  controller.abort();
  assert.equal(f.session.status().closed, false);
  f.session.close();
});

test("cancellation during authorization never sends a request", async () => {
  const controller = new AbortController();
  const f = fixture({
    authorizeDocument() {
      controller.abort();
      return {
        document: { uri, version: 1 },
        allowedDocumentUris: [uri],
      };
    },
  });
  await assert.rejects(
    f.session.request({ ...request, signal: controller.signal }),
    /LSP_REQUEST_CANCELLED/,
  );
  assert.equal(f.writes.length, 0);
  f.session.close();
});
