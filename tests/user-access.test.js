import test from "node:test";
import assert from "node:assert/strict";
import { createUserIntrospector } from "../src/user-access.js";

test("licensed user introspection validates and caches memberships", async (t) => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (
      String(url) ===
      "https://platform.example/api/codebridge/v1/user-access/introspect"
    ) {
      calls++;
      assert.equal(options.headers.authorization, "Bearer " + "x".repeat(48));
      return Response.json({
        active: true,
        user_id: "kmj-user:7",
        memberships: [
          {
            tenant_id: "tenant-a",
            permissions: ["read", "write", "execute", "read"],
          },
        ],
      });
    }
    return originalFetch(url, options);
  });
  const resolve = createUserIntrospector({
    endpoint:
      "https://platform.example/api/codebridge/v1/user-access/introspect",
    cacheSeconds: 30,
  });
  const auth = "Bearer " + "x".repeat(48);
  const first = await resolve(auth, "kmj-user:7");
  const second = await resolve(auth, "kmj-user:7");
  assert.equal(first.memberships[0].tenant, "tenant-a");
  assert.deepEqual(first.memberships[0].permissions, [
    "read",
    "write",
    "execute",
  ]);
  assert.equal(second.id, first.id);
  assert.equal(calls, 1);
});

test("licensed user introspection rejects subject and permission mismatches", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      active: true,
      user_id: "kmj-user:other",
      memberships: [{ tenant_id: "tenant-a", permissions: ["admin"] }],
    }),
  );
  const resolve = createUserIntrospector({
    endpoint:
      "https://platform.example/api/codebridge/v1/user-access/introspect",
    cacheSeconds: 30,
  });
  assert.equal(await resolve("Bearer " + "y".repeat(48), "kmj-user:7"), null);
});

test("OAuth introspection cache is bounded and evicts least-recently used tokens", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.json({
      active: true,
      user_id: "kmj-user:7",
      memberships: [{ tenant_id: "tenant-a", permissions: ["read"] }],
    });
  });
  const resolve = createUserIntrospector(
    { endpoint: "https://platform.example/introspect", cacheSeconds: 30 },
    { now: () => 1000 },
  );
  const auth = (index) => "Bearer " + String(index).padStart(48, "0");
  for (let i = 0; i < 256; i++)
    assert.ok(await resolve(auth(i), "kmj-user:7"));

  // Touch the oldest entry, then insert a new one at the capacity boundary.
  assert.ok(await resolve(auth(0), "kmj-user:7"));
  assert.equal(calls, 256);
  assert.ok(await resolve(auth(256), "kmj-user:7"));
  assert.equal(calls, 257);
  assert.ok(await resolve(auth(0), "kmj-user:7"));
  assert.equal(calls, 257);
  assert.ok(await resolve(auth(1), "kmj-user:7"));
  assert.equal(calls, 258);
});

test("OAuth cache hits never extend authorization TTL and revocation is not cached", async (t) => {
  let at = 1000;
  let calls = 0;
  let active = true;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.json({
      active,
      user_id: "kmj-user:7",
      memberships: [{ tenant_id: "tenant-a", permissions: ["read"] }],
    });
  });
  const resolve = createUserIntrospector(
    { endpoint: "https://platform.example/introspect", cacheSeconds: 30 },
    { now: () => at },
  );
  const auth = "Bearer " + "x".repeat(48);
  assert.ok(await resolve(auth, "kmj-user:7"));
  at = 30999;
  assert.ok(await resolve(auth, "kmj-user:7"));
  assert.equal(calls, 1);

  active = false;
  at = 31000;
  assert.equal(await resolve(auth, "kmj-user:7"), null);
  assert.equal(await resolve(auth, "kmj-user:7"), null);
  assert.equal(calls, 3);
});

test("OAuth cache prunes expired entries and does not revive them on clock regression", async (t) => {
  let at = 1000;
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.json({
      active: true,
      user_id: "kmj-user:7",
      memberships: [{ tenant_id: "tenant-a", permissions: ["read"] }],
    });
  });
  const resolve = createUserIntrospector(
    { endpoint: "https://platform.example/introspect", cacheSeconds: 30 },
    { now: () => at },
  );
  const first = "Bearer " + "x".repeat(48);
  const second = "Bearer " + "y".repeat(48);
  assert.ok(await resolve(first, "kmj-user:7"));
  at = 31000;
  assert.ok(await resolve(second, "kmj-user:7"));
  at = 2000;
  assert.ok(await resolve(first, "kmj-user:7"));
  assert.equal(calls, 3);
  assert.ok(await resolve(second, "kmj-user:7"));
  assert.equal(calls, 4);
});
