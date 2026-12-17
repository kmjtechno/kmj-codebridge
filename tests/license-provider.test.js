import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync, sign } from "node:crypto";
import { createLicenseProvider } from "../src/license-provider.js";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const keys = { k1: publicKey.export({ type: "spki", format: "pem" }) };
const T = 1800000000;
const base = {
  v: 1,
  product: "KMJ_CODEBRIDGE",
  tenant: "t1",
  device: "d1",
  license_id: "l1",
  activation_id: "a1",
  jti: "j1",
  sequence: 1,
  iat: T - 100,
  nbf: T - 100,
  exp: T + 100,
  grace_until: T + 200,
  features: ["read", "write", "execute"],
  limits: { devices: 3, concurrent_jobs: 4 },
};
function token(change = {}) {
  const body = [
    { alg: "EdDSA", kid: "k1", typ: "JWT" },
    { ...base, ...change },
  ]
    .map((v) => Buffer.from(JSON.stringify(v)).toString("base64url"))
    .join(".");
  return (
    body + "." + sign(null, Buffer.from(body), privateKey).toString("base64url")
  );
}
function setup(fallbackToFree, jws, onTransition) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-licprov-"));
  const tokenFile = path.join(dir, "license.jws");
  if (jws !== undefined) fs.writeFileSync(tokenFile, jws);
  const clock = { now: T };
  const c = {
    id: "d1",
    tenant: "t1",
    license: { mode: "signed", tokenFile, keys, fallbackToFree },
  };
  const provider = createLicenseProvider(c, dir, {
    now: () => clock.now,
    onTransition,
  });
  return { dir, tokenFile, clock, provider };
}

test("active lease returns its own entitlement and persists the sequence", () => {
  const { dir, provider } = setup(false, token());
  const e = provider();
  assert.equal(e.state, "ACTIVE");
  assert.equal(e.limits.concurrent_jobs, 4);
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(dir, "license-state.json"), "utf8"))
      .sequence,
    1,
  );
});

test("repeated signed checks avoid redundant disk writes but retain instant replay fences", () => {
  const { dir, tokenFile, clock, provider } = setup(true, token());
  const stateFile = path.join(dir, "license-state.json");
  assert.equal(provider().state, "ACTIVE");

  const originalRename = fs.renameSync;
  let persistCount = 0;
  fs.renameSync = (source, destination) => {
    if (destination === stateFile) persistCount++;
    return originalRename(source, destination);
  };
  try {
    // Capacity admission still verifies the signed token on every call.
    assert.equal(provider().state, "ACTIVE");
    assert.equal(provider().state, "ACTIVE");
    assert.equal(persistCount, 0);

    // A higher signed revocation sequence is saved before Free fallback.
    fs.writeFileSync(tokenFile, token({ sequence: 2, status: "REVOKED" }));
    assert.equal(provider().state, "FREE_FALLBACK");
    assert.equal(persistCount, 1);
    fs.writeFileSync(tokenFile, token({ sequence: 1 }));
    assert.throws(() => provider(), /LICENSE_REPLAY/);
    assert.equal(persistCount, 1);

    // A newer valid signature and clock second persist the new high water.
    fs.writeFileSync(tokenFile, token({ sequence: 3 }));
    clock.now = T + 1;
    assert.equal(provider().state, "ACTIVE");
    assert.equal(persistCount, 2);
    assert.deepEqual(JSON.parse(fs.readFileSync(stateFile, "utf8")), {
      sequence: 3,
      lastTime: T + 1,
    });
  } finally {
    fs.renameSync = originalRename;
  }
});

test("failed durable replay fence write cannot authorize the signed lease", () => {
  const { dir, provider } = setup(false, token({ sequence: 7 }));
  const stateFile = path.join(dir, "license-state.json");
  const originalRename = fs.renameSync;
  fs.renameSync = (source, destination) => {
    if (destination === stateFile) throw new Error("FENCE_RENAME_DENIED");
    return originalRename(source, destination);
  };
  try {
    assert.throws(() => provider(), /FENCE_RENAME_DENIED/);
    assert.equal(provider.trusted().sequence, -1);
    assert.equal(fs.existsSync(stateFile), false);
  } finally {
    fs.renameSync = originalRename;
  }
  assert.equal(provider().state, "ACTIVE");
  assert.equal(JSON.parse(fs.readFileSync(stateFile, "utf8")).sequence, 7);
});

test("signed replay fence uses fresh exclusive synced temp rather than a stale fixed path", () => {
  const { dir, tokenFile, clock, provider } = setup(false, token());
  const stateFile = path.join(dir, "license-state.json");
  const staleFile = stateFile + ".tmp";
  fs.writeFileSync(staleFile, "OWNER_STALE_TEMP_MUST_NOT_BE_MODIFIED");
  const originalOpen = fs.openSync;
  const originalSync = fs.fsyncSync;
  const tempPaths = [];
  let synced = 0;
  fs.openSync = (file, flags, mode) => {
    if (
      typeof file === "string" &&
      file.startsWith(stateFile + ".") &&
      file.endsWith(".tmp")
    ) {
      assert.notEqual(file, staleFile);
      assert.equal(flags, "wx");
      assert.equal(mode, 0o600);
      tempPaths.push(file);
    }
    return originalOpen(file, flags, mode);
  };
  fs.fsyncSync = (fd) => {
    synced++;
    return originalSync(fd);
  };
  try {
    assert.equal(provider().state, "ACTIVE");
    assert.equal(provider().state, "ACTIVE");
    fs.writeFileSync(tokenFile, token({ sequence: 2 }));
    clock.now = T + 1;
    assert.equal(provider().state, "ACTIVE");
  } finally {
    fs.openSync = originalOpen;
    fs.fsyncSync = originalSync;
  }
  // Each signed advance flushes one temp file, then on POSIX the parent
  // directory after rename. Windows native directory flush is separate.
  assert.equal(synced, process.platform === "win32" ? 2 : 4);
  assert.equal(tempPaths.length, 2);
  assert.notEqual(tempPaths[0], tempPaths[1]);
  assert.equal(
    fs.readFileSync(staleFile, "utf8"),
    "OWNER_STALE_TEMP_MUST_NOT_BE_MODIFIED",
  );
  assert.deepEqual(
    fs
      .readdirSync(dir)
      .filter(
        (entry) =>
          entry.startsWith("license-state.json.") &&
          entry.endsWith(".tmp") &&
          entry !== "license-state.json.tmp",
      ),
    [],
  );
  assert.equal(JSON.parse(fs.readFileSync(stateFile, "utf8")).sequence, 2);
});

test(
  "POSIX replay fence syncs the renamed directory before signed admission",
  { skip: process.platform === "win32" },
  () => {
    const { dir, provider } = setup(false, token({ sequence: 8 }));
    const stateFile = path.join(dir, "license-state.json");
    const originalRename = fs.renameSync;
    const originalSync = fs.fsyncSync;
    let renamed = false;
    let fileFlushed = false;
    let directoryFlushAttempted = false;
    fs.renameSync = (from, to) => {
      assert.equal(to, stateFile);
      assert.equal(fileFlushed, true);
      const result = originalRename(from, to);
      renamed = true;
      return result;
    };
    fs.fsyncSync = (fd) => {
      if (fs.fstatSync(fd).isDirectory()) {
        assert.equal(renamed, true);
        directoryFlushAttempted = true;
        throw new Error("REPLAY_DIRECTORY_SYNC_DENIED");
      }
      assert.equal(renamed, false);
      fileFlushed = true;
      return originalSync(fd);
    };
    try {
      assert.throws(() => provider(), /REPLAY_DIRECTORY_SYNC_DENIED/);
      assert.equal(provider.trusted().sequence, -1);
      assert.equal(directoryFlushAttempted, true);
      assert.equal(renamed, true);
      assert.equal(JSON.parse(fs.readFileSync(stateFile, "utf8")).sequence, 8);
    } finally {
      fs.renameSync = originalRename;
      fs.fsyncSync = originalSync;
    }
    // Even when rename reached the disk namespace, failed directory
    // durability cannot silently become an accepted in-process grant.
    assert.throws(() => provider(), /LICENSE_STATE_DRIFT/);
  },
);

test("failed synced temp write denies lease and never advances in-memory trust", () => {
  const { dir, provider } = setup(false, token({ sequence: 8 }));
  const stateFile = path.join(dir, "license-state.json");
  const originalSync = fs.fsyncSync;
  fs.fsyncSync = () => {
    throw new Error("FENCE_SYNC_DENIED");
  };
  try {
    assert.throws(() => provider(), /FENCE_SYNC_DENIED/);
    assert.equal(provider.trusted().sequence, -1);
    assert.equal(fs.existsSync(stateFile), false);
    assert.deepEqual(
      fs
        .readdirSync(dir)
        .filter(
          (entry) =>
            entry.startsWith("license-state.json.") && entry.endsWith(".tmp"),
        ),
      [],
    );
  } finally {
    fs.fsyncSync = originalSync;
  }
  assert.equal(provider().state, "ACTIVE");
  assert.equal(JSON.parse(fs.readFileSync(stateFile, "utf8")).sequence, 8);
});

test("an unchanged signed admission fails closed if durable replay state disappears or drifts", () => {
  const { dir, provider } = setup(false, token());
  const stateFile = path.join(dir, "license-state.json");
  assert.equal(provider().state, "ACTIVE");
  const trusted = JSON.parse(fs.readFileSync(stateFile, "utf8"));

  fs.unlinkSync(stateFile);
  assert.throws(() => provider(), /LICENSE_STATE_UNAVAILABLE/);
  assert.equal(provider.trusted().sequence, trusted.sequence);

  fs.writeFileSync(stateFile, "{broken-json");
  assert.throws(() => provider(), /LICENSE_STATE_UNAVAILABLE/);
  fs.writeFileSync(
    stateFile,
    JSON.stringify({
      sequence: trusted.sequence - 1,
      lastTime: trusted.lastTime,
    }),
  );
  assert.throws(() => provider(), /LICENSE_STATE_DRIFT/);
  assert.equal(provider.trusted().sequence, trusted.sequence);

  fs.writeFileSync(stateFile, JSON.stringify(trusted));
  assert.equal(provider().state, "ACTIVE");
});

test("malformed persisted signed replay high-water state is refused before any entitlement", () => {
  for (const invalid of [
    { sequence: -1, lastTime: T },
    { sequence: null, lastTime: T },
    { sequence: 1, lastTime: null },
    { sequence: 1, lastTime: "1800000000" },
    { sequence: 1.5, lastTime: T },
    [],
  ]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-licstate-"));
    const stateFile = path.join(dir, "license-state.json");
    const tokenFile = path.join(dir, "license.jws");
    fs.writeFileSync(stateFile, JSON.stringify(invalid));
    fs.writeFileSync(tokenFile, token());
    const cfg = {
      id: "d1",
      tenant: "t1",
      license: { mode: "signed", tokenFile, keys },
    };
    assert.throws(
      () => createLicenseProvider(cfg, dir, { now: () => T }),
      /LICENSE_STATE_INVALID/,
    );
    assert.equal(fs.readFileSync(stateFile, "utf8"), JSON.stringify(invalid));
  }
});

test("newer signed lease and clock cannot overwrite a missing or downgraded durable fence", () => {
  const { dir, tokenFile, clock, provider } = setup(false, token());
  const stateFile = path.join(dir, "license-state.json");
  assert.equal(provider().state, "ACTIVE");
  const first = fs.readFileSync(stateFile, "utf8");

  // Even a higher signed token and later time cannot hide fence deletion.
  fs.unlinkSync(stateFile);
  fs.writeFileSync(tokenFile, token({ sequence: 2 }));
  clock.now = T + 1;
  assert.throws(() => provider(), /LICENSE_STATE_UNAVAILABLE/);
  assert.equal(provider.trusted().sequence, 1);
  assert.equal(fs.existsSync(stateFile), false);

  // Restore the exact trusted state; a legitimate monotonic advance works.
  fs.writeFileSync(stateFile, first);
  assert.equal(provider().state, "ACTIVE");
  const second = fs.readFileSync(stateFile, "utf8");
  assert.equal(JSON.parse(second).sequence, 2);

  // An externally downgraded fence cannot be overwritten by sequence three.
  fs.writeFileSync(stateFile, first);
  fs.writeFileSync(tokenFile, token({ sequence: 3 }));
  clock.now = T + 2;
  assert.throws(() => provider(), /LICENSE_STATE_DRIFT/);
  assert.equal(provider.trusted().sequence, 2);
  assert.equal(fs.readFileSync(stateFile, "utf8"), first);

  fs.writeFileSync(stateFile, second);
  assert.equal(provider().state, "ACTIVE");
  assert.equal(JSON.parse(fs.readFileSync(stateFile, "utf8")).sequence, 3);
});

test("two independent signed providers cannot race a revoked high-water fence", () => {
  const { dir, tokenFile, clock, provider: older } = setup(false, token());
  const stateFile = path.join(dir, "license-state.json");
  assert.equal(older().state, "ACTIVE");
  const second = createLicenseProvider(
    {
      id: "d1",
      tenant: "t1",
      license: { mode: "signed", tokenFile, keys, fallbackToFree: false },
    },
    dir,
    { now: () => clock.now },
  );
  // Both providers have the same first signed sequence, but neither gets
  // a stale grant after another process persists a newer signed revocation.
  assert.equal(second().state, "ACTIVE");
  fs.writeFileSync(tokenFile, token({ sequence: 2, status: "REVOKED" }));
  assert.throws(() => second(), /LICENSE_REVOKED/);
  assert.equal(JSON.parse(fs.readFileSync(stateFile, "utf8")).sequence, 2);
  assert.throws(() => older(), /LICENSE_STATE_DRIFT/);
  fs.writeFileSync(tokenFile, token({ sequence: 1 }));
  assert.throws(() => older(), /LICENSE_STATE_DRIFT/);
  assert.throws(() => second(), /LICENSE_REPLAY/);
  const fresh = createLicenseProvider(
    {
      id: "d1",
      tenant: "t1",
      license: { mode: "signed", tokenFile, keys, fallbackToFree: false },
    },
    dir,
    { now: () => clock.now },
  );
  assert.throws(() => fresh(), /LICENSE_REPLAY/);
});

test("expired lease locks out unless fallbackToFree is set", () => {
  const lapsed = token({ exp: T - 20, grace_until: T - 10 });
  assert.throws(() => setup(false, lapsed).provider(), /LICENSE_EXPIRED/);
  const e = setup(true, lapsed).provider();
  assert.equal(e.state, "FREE_FALLBACK");
  assert.equal(e.reason, "LICENSE_EXPIRED");
  assert.equal(e.limits.concurrent_jobs, 1);
  assert.deepEqual(e.features, ["read", "write", "execute"]);
});

test("revoked lease falls back to Free and the revoke blocks an older token", () => {
  const { tokenFile, provider } = setup(
    true,
    token({ status: "REVOKED", sequence: 5 }),
  );
  const e = provider();
  assert.equal(e.state, "FREE_FALLBACK");
  assert.equal(e.reason, "LICENSE_REVOKED");
  // Swapping an older, still valid ACTIVE token back in must not undo the revoke.
  fs.writeFileSync(tokenFile, token({ sequence: 4 }));
  assert.throws(() => provider(), /LICENSE_REPLAY/);
  // A strictly newer ACTIVE token reactivates.
  fs.writeFileSync(tokenFile, token({ sequence: 6 }));
  assert.equal(provider().state, "ACTIVE");
});

test("revoked lease without fallback is refused", () => {
  assert.throws(
    () => setup(false, token({ status: "REVOKED", sequence: 2 })).provider(),
    /LICENSE_REVOKED/,
  );
});

test("fallback never masks tampering, wrong binding, rollback or a missing token", () => {
  const good = token();
  const parts = good.split(".");
  parts[1] = Buffer.from(JSON.stringify({ ...base, sequence: 99 })).toString(
    "base64url",
  );
  assert.throws(
    () => setup(true, parts.join(".")).provider(),
    /LICENSE_INVALID/,
  );
  assert.throws(
    () => setup(true, token({ device: "other" })).provider(),
    /LICENSE_INVALID/,
  );
  assert.throws(() => setup(true).provider(), /ENOENT/);
  const rolled = setup(true, token());
  rolled.provider();
  rolled.clock.now = T - 3600;
  assert.throws(() => rolled.provider(), /LICENSE_CLOCK_ROLLBACK/);
});

test("free mode is unchanged and returns fresh objects", () => {
  const p = createLicenseProvider(
    { id: "d1", tenant: "t1", license: { mode: "free" } },
    fs.mkdtempSync(path.join(os.tmpdir(), "cb-licprov-free-")),
  );
  const a = p();
  a.limits.concurrent_jobs = 99;
  assert.equal(p().limits.concurrent_jobs, 1);
});

test("state changes are reported once, first ACTIVE is silent, hook errors are ignored", () => {
  const events = [];
  const { tokenFile, clock, provider } = setup(true, token(), (e) =>
    events.push(e),
  );
  provider();
  provider();
  assert.deepEqual(events, []);
  fs.writeFileSync(tokenFile, token({ sequence: 2, status: "REVOKED" }));
  assert.equal(provider().state, "FREE_FALLBACK");
  provider();
  assert.deepEqual(events, [
    { from: "ACTIVE", to: "FREE_FALLBACK", code: "LICENSE_REVOKED" },
  ]);
  clock.now = T;
  const thrower = setup(true, token(), () => {
    throw new Error("boom");
  });
  assert.equal(thrower.provider().state, "ACTIVE");
});

test("hard failures are reported as DENIED with the code only", () => {
  const events = [];
  const { provider } = setup(false, "garbage", (e) => events.push(e));
  assert.throws(() => provider());
  assert.equal(events.length, 1);
  assert.equal(events[0].to, "DENIED");
  assert.match(events[0].code, /^[A-Z0-9_]+$/);
});
