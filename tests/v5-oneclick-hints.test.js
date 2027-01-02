import assert from "node:assert/strict";
import test from "node:test";
import {
  createSignedUpdateHint,
  gatewaySequence,
} from "../src/signed-update-hint.js";
import { VERSION } from "../src/version.js";

test("only a complete installed marker yields a sequence hint", () => {
  const marker = {
    schema: 1,
    sequence: 198,
    version: VERSION,
    revision: "a".repeat(40),
    sha256: "b".repeat(64),
  };
  assert.equal(
    gatewaySequence(() => JSON.stringify(marker)),
    "198",
  );
  assert.equal(
    gatewaySequence(() => "bad"),
    null,
  );
  marker.sha256 = "";
  assert.equal(
    gatewaySequence(() => JSON.stringify(marker)),
    null,
  );
});

test("poll hints never choose an operation or interrupt jobs", async () => {
  let idle = false;
  let clock = 0;
  const calls = [];
  const hint = createSignedUpdateHint({
    sequence: 197,
    idle: () => idle,
    now: () => clock,
    request: async (body) => {
      calls.push(body);
      if (calls.length === 1) throw new Error("OFFLINE");
      return { accepted: true };
    },
  });
  await hint("198");
  idle = true;
  for (const val of [null, "197", "196", "0198", "198/x", "9007199254740992"])
    await hint(val);
  assert.equal(calls.length, 0);
  await hint("198");
  await hint("198");
  assert.equal(calls.length, 1);
  clock += 30000;
  await Promise.all([hint("198"), hint("198")]);
  clock += 900000;
  await hint("198");
  assert.deepEqual(calls, [{ op: "update_check" }, { op: "update_check" }]);
  await hint("199");
  assert.equal(calls.length, 3);
  assert.equal(createSignedUpdateHint({ sequence: null }), null);
});
