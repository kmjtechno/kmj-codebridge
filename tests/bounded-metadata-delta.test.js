import test from "node:test";
import assert from "node:assert/strict";
import { planBoundedMetadataDelta } from "../src/bounded-metadata-delta.js";

const zero = "0".repeat(64);
const one = "1".repeat(64);
const scope = { tenant: "owner", device: "P520", project: "kmj-codebridge" };
const snap = (records = [], scoped = scope) => ({ scope: scoped, records });

test("bounded metadata preview returns exact update, addition and honest missing classification", () => {
  const previous = snap([
    { key: "existing", version: 1, digest: zero },
    { key: "absent", version: 3, digest: zero },
  ]);
  const current = snap([
    { key: "existing", version: 2, digest: one },
    { key: "added", version: 1, digest: one },
  ]);
  const delta = planBoundedMetadataDelta({ previous, current });
  assert.deepEqual(delta.changes, [
    { key: "absent", action: "MISSING_RECONCILE", previousVersion: 3 },
    { key: "added", action: "UPSERT_METADATA", version: 1, digest: one },
    { key: "existing", action: "UPSERT_METADATA", version: 2, digest: one },
  ]);
  assert.equal(delta.payloadsTransferred, false);
  assert.equal(delta.deletesAuthorized, false);
  assert.equal(delta.executionAuthorized, false);
  assert.equal(delta.requiresAuthenticatedReadback, true);
  assert.equal(delta.complete, true);
  assert.equal(delta.nextCursor, null);
  assert.equal(JSON.stringify(delta).includes("privatePayload"), false);
});

test("unchanged records and insertion order produce deterministic empty delta", () => {
  const a = { key: "a", version: 2, digest: zero };
  const b = { key: "b", version: 3, digest: one };
  const first = planBoundedMetadataDelta({
    previous: snap([a, b]),
    current: snap([b, a], {
      project: scope.project,
      tenant: scope.tenant,
      device: scope.device,
    }),
  });
  assert.equal(first.changeCount, 0);
  assert.deepEqual(first.changes, []);
  assert.equal(first.previousDigest, first.currentDigest);
});

test("cursor pages are bounded, stable and reject stale snapshots", () => {
  const records = Array.from({ length: 75 }, (_, i) => ({
    key: "k" + String(i).padStart(3, "0"),
    version: 1,
    digest: zero,
  }));
  const previous = snap();
  const current = snap(records);
  const seen = [];
  let cursor = null;
  for (let page = 0; page < 8; page++) {
    const result = planBoundedMetadataDelta({
      previous,
      current,
      pageSize: 12,
      cursor,
    });
    assert.ok(result.changes.length <= 12);
    assert.equal(result.changeCount, 75);
    seen.push(...result.changes.map((item) => item.key));
    cursor = result.nextCursor;
    if (cursor === null) break;
  }
  assert.equal(cursor, null);
  assert.equal(new Set(seen).size, 75);
  const changed = snap([...records, { key: "new", version: 1, digest: one }]);
  const first = planBoundedMetadataDelta({ previous, current, pageSize: 12 });
  assert.throws(
    () =>
      planBoundedMetadataDelta({
        previous,
        current: changed,
        pageSize: 12,
        cursor: first.nextCursor,
      }),
    /DELTA_CURSOR_STALE/,
  );
  assert.throws(
    () =>
      planBoundedMetadataDelta({
        previous,
        current,
        pageSize: 13,
        cursor: first.nextCursor,
      }),
    /DELTA_CURSOR_STALE/,
  );
  assert.throws(
    () =>
      planBoundedMetadataDelta({
        previous,
        current,
        pageSize: 12,
        cursor: zero + ":0",
      }),
    /DELTA_CURSOR_INVALID/,
  );
});

test("scope mismatch, stale versions and colliding equal versions fail closed", () => {
  const old = snap([{ key: "job1", version: 2, digest: zero }]);
  for (const changed of [
    snap([{ key: "job1", version: 1, digest: zero }]),
    snap([{ key: "job1", version: 2, digest: one }]),
  ]) {
    assert.throws(
      () => planBoundedMetadataDelta({ previous: old, current: changed }),
      /DELTA_VERSION_/,
    );
  }
  assert.throws(
    () =>
      planBoundedMetadataDelta({
        previous: old,
        current: snap([], { ...scope, device: "other" }),
      }),
    /DELTA_SCOPE_MISMATCH/,
  );
});

test("untrusted source payloads, duplicates, invalid digests and excessive records reject", () => {
  const good = snap([{ key: "job1", version: 1, digest: zero }]);
  for (const invalid of [
    snap([
      { key: "job1", version: 1, digest: zero, payload: "privatePayload" },
    ]),
    snap([
      { key: "job1", version: 1, digest: zero },
      { key: "job1", version: 1, digest: zero },
    ]),
    snap([{ key: "../private", version: 1, digest: zero }]),
    snap([{ key: "job1", version: 1, digest: "not-a-hash" }]),
    snap([{ key: "job1", version: -1, digest: zero }]),
    snap(
      Array.from({ length: 1025 }, (_, i) => ({
        key: "job" + i,
        version: 1,
        digest: zero,
      })),
    ),
  ]) {
    assert.throws(
      () => planBoundedMetadataDelta({ previous: good, current: invalid }),
      /DELTA_/,
    );
  }
  for (const pageSize of [0, -1, 33, 1.5]) {
    assert.throws(
      () =>
        planBoundedMetadataDelta({ previous: good, current: good, pageSize }),
      /DELTA_PAGE_LIMIT/,
    );
  }
});
