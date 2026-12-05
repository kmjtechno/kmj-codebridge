import test from "node:test";
import assert from "node:assert/strict";
import { readJsonLimited, readTextLimited } from "../src/http.js";
test("stream reader bounds bytes before buffering a whole response", async () => {
  let produced = 0,
    closed = false;
  async function* source() {
    try {
      for (let i = 0; i < 100; i++) {
        produced++;
        yield Buffer.alloc(1024, 32);
      }
    } finally {
      closed = true;
    }
  }
  await assert.rejects(readJsonLimited(source(), 2048), /BODY_TOO_LARGE/);
  assert.equal(produced, 3);
  assert.equal(closed, true);
});
test("stream reader parses valid JSON and rejects invalid JSON", async () => {
  async function* valid() {
    yield Buffer.from('{"ok":');
    yield Buffer.from("true}");
  }
  assert.deepEqual(await readJsonLimited(valid()), { ok: true });
  async function* invalid() {
    yield Buffer.from("{");
  }
  await assert.rejects(readJsonLimited(invalid()), /INVALID_JSON/);
});
test("stream readers handle null or empty streams without TypeError", async () => {
  await assert.rejects(readJsonLimited(null), /INVALID_JSON/);
  await assert.rejects(readJsonLimited(undefined), /INVALID_JSON/);
  assert.equal(await readTextLimited(null), "");
  assert.equal(await readTextLimited(undefined), "");
});

test("stream readers preserve synchronous iterable support", async () => {
  assert.deepEqual(await readJsonLimited([Buffer.from('{"ok":true}')]), {
    ok: true,
  });
  assert.equal(await readTextLimited([Buffer.from("ok")]), "ok");
  await assert.rejects(readJsonLimited({}), /INVALID_JSON/);
  assert.equal(await readTextLimited({}), "");
});
