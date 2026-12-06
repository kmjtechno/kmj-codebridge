import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  UniversalReleaseIntentStore,
  readReleaseIntent,
} from "../src/universal-release-intent-store.js";

const NOW = 1_790_000_000_000;
const hostSupported =
  process.platform === "linux" &&
  typeof process.getuid === "function" &&
  process.getuid() > 0;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "release-intent-store-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stateDir = fs.realpathSync(root);
  return {
    stateDir,
    request: {
      requestKey: "release-01",
      projectId: "codebridge",
      mode: "one-click",
      notBefore: null,
    },
    context: {
      origin: "codebridge-mcp",
      subjectId: "owner-fixture",
      allowedProjectIds: ["codebridge"],
    },
    observation: {
      repository: "kmjtechno/kmj-codebridge",
      branch: "main",
      revision: "a".repeat(40),
      observedAt: NOW,
    },
  };
}

function record(store, f, now = NOW) {
  return store.record(f.request, f.context, f.observation, now);
}

test(
  "Release intents survive process-store restart and preserve the original receipt",
  { skip: !hostSupported },
  (t) => {
    const f = fixture(t);
    const first = new UniversalReleaseIntentStore(f.stateDir);
    let accepted;
    try {
      accepted = record(first, f);
      assert.equal(accepted.state, "REQUEST_RECORDED");
      assert.equal(accepted.replay, false);
      assert.equal(accepted.authorization, "NONE");
      assert.equal(accepted.execution, "NOT_PERFORMED");
    } finally {
      first.close();
    }
    const next = new UniversalReleaseIntentStore(f.stateDir);
    try {
      const replay = record(next, f, NOW + 1000);
      assert.equal(replay.replay, true);
      assert.equal(replay.id, accepted.id);
      assert.deepEqual(replay.intent, accepted.intent);
      f.observation.revision = "b".repeat(40);
      assert.throws(() => record(next, f), /RELEASE_LEDGER_REQUEST_CONFLICT/);
      f.observation.revision = "a".repeat(40);
      f.context.allowedProjectIds = ["main-platform"];
      assert.throws(() => record(next, f), /RELEASE_INTENT_SCOPE_DENIED/);
    } finally {
      next.close();
    }
  },
);

test(
  "Independent connections cannot overwrite an immutable request or cross subjects",
  { skip: !hostSupported },
  (t) => {
    const f = fixture(t);
    const first = new UniversalReleaseIntentStore(f.stateDir);
    const second = new UniversalReleaseIntentStore(f.stateDir);
    try {
      const a = record(first, f);
      assert.equal(record(second, f).replay, true);
      f.context.subjectId = "another-owner";
      const b = record(second, f);
      assert.equal(b.replay, false);
      assert.notEqual(a.id, b.id);
      f.context.subjectId = "owner-fixture";
      f.request.mode = "automatic";
      assert.throws(() => record(second, f), /RELEASE_LEDGER_REQUEST_CONFLICT/);
    } finally {
      second.close();
      first.close();
    }
  },
);

test(
  "Ledger refuses modified stored receipts rather than granting execution",
  { skip: !hostSupported },
  (t) => {
    const f = fixture(t);
    const store = new UniversalReleaseIntentStore(f.stateDir);
    const accepted = record(store, f);
    store.close();
    const db = new DatabaseSync(
      path.join(f.stateDir, "universal-release-intents-v1", "requests.sqlite"),
    );
    try {
      db.prepare("UPDATE intents SET intent_json = ? WHERE id = ?").run(
        JSON.stringify({ ...accepted.intent, execution: "PERFORMED" }),
        accepted.id,
      );
    } finally {
      db.close();
    }
    const reopened = new UniversalReleaseIntentStore(f.stateDir);
    try {
      assert.throws(() => record(reopened, f), /RELEASE_LEDGER_ROW_INVALID/);
    } finally {
      reopened.close();
    }
  },
);

test(
  "Ledger rejects shared directories and symlink storage",
  { skip: !hostSupported },
  (t) => {
    const f = fixture(t);
    fs.chmodSync(f.stateDir, 0o755);
    assert.throws(
      () => new UniversalReleaseIntentStore(f.stateDir),
      /RELEASE_LEDGER_DIRECTORY_UNSAFE/,
    );
    fs.chmodSync(f.stateDir, 0o700);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "release-outside-"));
    t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
    fs.symlinkSync(
      outside,
      path.join(f.stateDir, "universal-release-intents-v1"),
    );
    assert.throws(
      () => new UniversalReleaseIntentStore(f.stateDir),
      /RELEASE_LEDGER_DIRECTORY_UNSAFE/,
    );
    assert.deepEqual(fs.readdirSync(outside), []);
  },
);

test(
  "Unsupported host must not initialize a release ledger",
  { skip: hostSupported },
  (t) => {
    const f = fixture(t);
    assert.throws(
      () => new UniversalReleaseIntentStore(f.stateDir),
      /RELEASE_LEDGER_HOST_UNSUPPORTED/,
    );
    assert.deepEqual(fs.readdirSync(f.stateDir), []);
  },
);

test(
  "Read-only status neither initializes storage nor grants deployment",
  { skip: !hostSupported },
  (t) => {
    const f = fixture(t);
    const status = () =>
      readReleaseIntent(
        f.stateDir,
        f.request.requestKey,
        f.request.projectId,
        f.context,
      );
    assert.equal(status().state, "REQUEST_NOT_FOUND");
    assert.deepEqual(fs.readdirSync(f.stateDir), []);
    const store = new UniversalReleaseIntentStore(f.stateDir);
    const accepted = record(store, f);
    store.close();
    const receipt = status();
    assert.equal(receipt.state, "REQUEST_RECORDED");
    assert.equal(receipt.id, accepted.id);
    assert.equal(receipt.liveStatus, "UNVERIFIED");
    assert.equal(receipt.authorization, "NONE");
    f.context.subjectId = "another-owner";
    assert.equal(status().state, "REQUEST_NOT_FOUND");
    f.context.allowedProjectIds = ["main-platform"];
    assert.throws(status, /RELEASE_LEDGER_SCOPE_DENIED/);
  },
);

test(
  "Read-only receipt lookup does not reveal the same key on a different project",
  { skip: !hostSupported },
  (t) => {
    const f = fixture(t);
    const store = new UniversalReleaseIntentStore(f.stateDir);
    try {
      record(store, f);
      const context = { ...f.context, allowedProjectIds: ["main-platform"] };
      const result = readReleaseIntent(
        f.stateDir,
        f.request.requestKey,
        "main-platform",
        context,
      );
      assert.equal(result.state, "REQUEST_NOT_FOUND");
      assert.equal(result.intent, undefined);
    } finally {
      store.close();
    }
  },
);

test(
  "Unexpected ledger schema fails both read and write before a trigger can run",
  { skip: !hostSupported },
  (t) => {
    const f = fixture(t);
    const store = new UniversalReleaseIntentStore(f.stateDir);
    try {
      record(store, f);
      const db = new DatabaseSync(
        path.join(
          f.stateDir,
          "universal-release-intents-v1",
          "requests.sqlite",
        ),
      );
      try {
        db.exec(
          "CREATE TRIGGER fixture_no_insert BEFORE INSERT ON intents BEGIN SELECT RAISE(ABORT, 'unexpected trigger'); END;",
        );
      } finally {
        db.close();
      }
      assert.throws(
        () =>
          readReleaseIntent(
            f.stateDir,
            f.request.requestKey,
            f.request.projectId,
            f.context,
          ),
        /RELEASE_LEDGER_SCHEMA_UNSUPPORTED/,
      );
      assert.throws(
        () => record(store, f),
        /RELEASE_LEDGER_SCHEMA_UNSUPPORTED/,
      );
      assert.throws(
        () => new UniversalReleaseIntentStore(f.stateDir),
        /RELEASE_LEDGER_SCHEMA_UNSUPPORTED/,
      );
    } finally {
      store.close();
    }
  },
);
