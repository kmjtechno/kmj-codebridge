import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  acceptLspReadOnlyReply,
  buildLspReadOnlyRequest,
  LspFrameDecoder,
} from "../src/ide-lsp-readonly.js";

const document = {
  uri: pathToFileURL(path.resolve("fixture ü.js")).href,
  version: 4,
};
const request = {
  id: 12,
  method: "textDocument/references",
  document,
  position: { line: 2, character: 5 },
};

test("read-only LSP frame has a byte-accurate header and fixed params", () => {
  const { frame, ticket } = buildLspReadOnlyRequest(request);
  const end = frame.indexOf("\r\n\r\n");
  const body = frame.subarray(end + 4);
  assert.equal(
    frame.subarray(0, end).toString(),
    `Content-Length: ${body.length}`,
  );
  assert.deepEqual(JSON.parse(body), {
    jsonrpc: "2.0",
    id: 12,
    method: "textDocument/references",
    params: {
      textDocument: { uri: document.uri },
      position: request.position,
      context: { includeDeclaration: true },
    },
  });
  assert.deepEqual(ticket, { id: 12, ...document });
});

test("rejects edit, command, reverse request and non-file document inputs", () => {
  for (const method of [
    "workspace/executeCommand",
    "textDocument/rename",
    "workspace/applyEdit",
  ])
    assert.throws(
      () => buildLspReadOnlyRequest({ ...request, method }),
      /LSP_METHOD_DENIED/,
    );
  for (const uri of [
    "https://example.com/file",
    "file://remote/share",
    `${document.uri}?x=1`,
    "file:///tmp/../fixture.js",
  ])
    assert.throws(
      () =>
        buildLspReadOnlyRequest({ ...request, document: { ...document, uri } }),
      /LSP_DOCUMENT_UNVERIFIED/,
    );
  assert.throws(
    () =>
      buildLspReadOnlyRequest({
        ...request,
        position: { line: -1, character: 0 },
      }),
    /LSP_POSITION_INVALID/,
  );
});

test("accepts only correlated replies for the same freshly authorized version", () => {
  const { ticket } = buildLspReadOnlyRequest(request);
  const reply = { jsonrpc: "2.0", id: 12, result: [] };
  assert.deepEqual(acceptLspReadOnlyReply(ticket, reply, document), []);
  assert.throws(
    () => acceptLspReadOnlyReply(ticket, reply, { ...document, version: 5 }),
    /LSP_DOCUMENT_STALE/,
  );
  for (const invalid of [
    { ...reply, id: 13 },
    { ...reply, method: "workspace/applyEdit" },
    { ...reply, error: {} },
  ])
    assert.throws(
      () => acceptLspReadOnlyReply(ticket, invalid, document),
      /LSP_RESPONSE_UNVERIFIED/,
    );
});

function responseFrame(value) {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  return Buffer.concat([
    Buffer.from("Content-Length: " + body.length + "\r\n\r\n"),
    body,
  ]);
}

test("LSP decoder supports bytewise fragmentation and coalesced replies", () => {
  const first = { jsonrpc: "2.0", id: 1, result: "é" };
  const second = { jsonrpc: "2.0", id: 2, result: null };
  const bytes = Buffer.concat([responseFrame(first), responseFrame(second)]);
  const decoder = new LspFrameDecoder();
  const results = [];
  for (const byte of bytes) results.push(...decoder.push(Buffer.from([byte])));
  assert.deepEqual(results, [first, second]);
  assert.deepEqual(new LspFrameDecoder().push(bytes), [first, second]);
});

test("LSP decoder rejects malformed headers, invalid UTF-8 and excess data", () => {
  const invalid = [
    Buffer.from("Content-Length: 1\r\nContent-Length: 1\r\n\r\n{}"),
    Buffer.from("Content-Length: 9999999\r\n\r\n"),
    Buffer.from("Content-Length: 2\r\n\r\n[]"),
    Buffer.concat([
      Buffer.from("Content-Length: 1\r\n\r\n"),
      Buffer.from([255]),
    ]),
    Buffer.alloc(1025, 65),
  ];
  for (const bytes of invalid) {
    const decoder = new LspFrameDecoder();
    assert.throws(() => decoder.push(bytes), /LSP_FRAME_INVALID/);
    assert.throws(() => decoder.push(Buffer.alloc(0)), /LSP_DECODER_CLOSED/);
  }
});

test("LSP decoder rejects oversized batches and unsupported protocol version", () => {
  const frame = responseFrame({ jsonrpc: "2.0", id: 1, result: null });
  assert.throws(
    () => new LspFrameDecoder().push(Buffer.concat(Array(65).fill(frame))),
    /LSP_FRAME_INVALID/,
  );
  assert.throws(
    () =>
      new LspFrameDecoder().push(
        responseFrame({ jsonrpc: "1.0", id: 1, result: null }),
      ),
    /LSP_FRAME_INVALID/,
  );
});

test("pull diagnostics requests carry only the authorized document URI", () => {
  const { frame, ticket } = buildLspReadOnlyRequest({
    id: 9,
    method: "textDocument/diagnostic",
    document,
  });
  assert.deepEqual(new LspFrameDecoder().push(frame), [
    {
      jsonrpc: "2.0",
      id: 9,
      method: "textDocument/diagnostic",
      params: { textDocument: { uri: document.uri } },
    },
  ]);
  assert.deepEqual(ticket, { id: 9, ...document });
  assert.throws(
    () =>
      buildLspReadOnlyRequest({
        ...request,
        method: "textDocument/diagnostic",
      }),
    /LSP_POSITION_UNEXPECTED/,
  );
});
