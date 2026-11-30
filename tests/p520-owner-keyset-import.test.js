import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash, generateKeyPairSync } from "node:crypto";
import { fetchPinnedOwnerKeyset } from "../scripts/windows/import-p520-owner-keyset.mjs";

test("importer requests only exact public CodeBridge keyset and verifies root SPKI pin", async () => {
  const { publicKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ type: "spki", format: "der" });
  const raw = spki.subarray(-32);
  const pin = createHash("sha256").update(spki).digest("hex");
  const kid =
    "cb-license-" + createHash("sha256").update(raw).digest("hex").slice(0, 32);
  const now = Date.now();
  const body = {
    product: "KMJ_CODEBRIDGE",
    algorithm: "Ed25519",
    keys: [
      {
        kid,
        purpose: "license",
        public_key: raw.toString("base64url"),
        status: "active",
        not_before: new Date(now - 86400 * 1000).toISOString().slice(0, 19),
        not_after: new Date(now + 365 * 86400 * 1000)
          .toISOString()
          .slice(0, 19),
      },
    ],
  };
  let called = 0;
  const fetch = async (url, options) => {
    called += 1;
    assert.equal(url, "https://kmjtechno.com/api/v1/codebridge/license-keys");
    assert.deepEqual(options, { maxBytes: 32768 });
    return Buffer.from(JSON.stringify(body));
  };
  const result = await fetchPinnedOwnerKeyset(pin, fetch);
  assert.equal(called, 1);
  assert.equal(Object.keys(JSON.parse(result.json))[0], kid);
  assert.match(result.sha256, /^[a-f0-9]{64}$/);
  await assert.rejects(
    () => fetchPinnedOwnerKeyset("0".repeat(64), fetch),
    /OWNER_PUBLIC_KEYSET_DENIED/,
  );
});

test("native import remains owner-private and never writes enrollment or restarts jobs", () => {
  const source = fs.readFileSync(
    path.join(
      import.meta.dirname,
      "..",
      "scripts",
      "windows",
      "IMPORT-P520-OWNER-LICENSE-PUBLIC-KEYS.ps1",
    ),
    "utf8",
  );
  assert.match(source, /OWNER_APPROVES_PINNED_PUBLIC_KEY_IMPORT/);
  assert.match(source, /CreatePrivate \$stage/);
  assert.match(source, /PrivateAcl \$target/);
  assert.match(source, /OWNER_PUBLIC_KEYS_SHA256/);
  assert.match(source, /AGENT_RESTARTED=NO/);
  assert.doesNotMatch(
    source,
    /Stop-Process|Restart-Service|Set-Content|\bgit\s+reset\b/i,
  );
});
