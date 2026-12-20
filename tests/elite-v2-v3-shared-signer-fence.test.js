import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  V2_V3_SIGNER_LOCK,
  requireOwnerSignerIdentity,
  withOwnerSignerFence,
  withPrivateSignerFence,
  withPrivateSignerFenceAsync,
  assertHeldSignerFence,
  managedSignerProcessGone,
} from "../scripts/production/elite-v2-v3-shared-signer-fence.mjs";
import { stageVerifiedEliteArtifact } from "../scripts/production/elite-artifact-spool-v3.mjs";

const allowed = {
  platform: "linux",
  uid: 1001,
  user: {
    uid: 1001,
    username: "kmjsigner",
    homedir: "/var/lib/kmj-codebridge-signer",
  },
  home: "/var/lib/kmj-codebridge-signer",
};
const linuxNonroot = {
  skip: process.platform !== "linux" || process.getuid?.() === 0,
};

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-cross-sign-lock-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lock = path.join(dir, "single-flight.lock");
  const run = (operation) =>
    withPrivateSignerFence({
      filesystem: fs,
      directory: dir,
      parentDirs: [],
      ownerUid: process.getuid(),
      operation,
    });
  return { dir, lock, run };
}

test("V3 signer identity admits only the exact nonroot owner account and home", () => {
  assert.equal(requireOwnerSignerIdentity(allowed), 1001);
  for (const mismatch of [
    { platform: "win32" },
    { uid: 0 },
    { uid: 1002 },
    { user: { ...allowed.user, username: "root" } },
    { user: { ...allowed.user, homedir: "/tmp/kmjsigner" } },
    { home: "/root" },
  ]) {
    assert.throws(
      () => requireOwnerSignerIdentity({ ...allowed, ...mismatch }),
      /V3_SHARED_SIGNER_FENCE_REQUIRED/,
    );
  }
});

test("production V3 uses fixed V2 owner signer lock, not caller-supplied lock", () => {
  assert.equal(
    V2_V3_SIGNER_LOCK,
    "/var/lib/kmj-codebridge-signer/.local/state/kmj-codebridge/auto-sign/single-flight.lock",
  );
  assert.equal(withOwnerSignerFence.length, 1);
  assert.equal(typeof stageVerifiedEliteArtifact, "function");
  const code = fs.readFileSync(
    "scripts/production/elite-artifact-spool-v3.mjs",
    "utf8",
  );
  assert.match(code, /stageVerifiedEliteArtifactUnderFence\(fence, evidence\)/);
});

test(
  "missing private signer directory fails with bounded reason only",
  linuxNonroot,
  (t) => {
    const f = fixture(t);
    fs.rmSync(f.dir, { recursive: true });
    assert.throws(
      () => f.run(() => true),
      (err) => err.message === "V3_SHARED_SIGNER_FENCE_REQUIRED",
    );
  },
);

test(
  "V2 and V3 share an exclusive durable lock during transaction",
  linuxNonroot,
  (t) => {
    const f = fixture(t);
    const output = f.run(() => {
      const s = fs.lstatSync(f.lock);
      assert.ok(s.isFile());
      assert.equal(s.mode & 0o077, 0);
      assert.throws(
        () => f.run(() => "nested cannot execute"),
        /V3_SHARED_SIGNER_FENCE_REQUIRED/,
      );
      return "STAGED_PRIVATE_ONLY";
    });
    assert.equal(output, "STAGED_PRIVATE_ONLY");
    assert.equal(fs.existsSync(f.lock), false);
  },
);

test(
  "an existing V2 lock is never overwritten, deleted or bypassed",
  linuxNonroot,
  (t) => {
    const f = fixture(t);
    fs.writeFileSync(f.lock, "owner-v2", { mode: 0o600 });
    let executed = false;
    assert.throws(
      () =>
        f.run(() => {
          executed = true;
        }),
      /V3_SHARED_SIGNER_FENCE_REQUIRED/,
    );
    assert.equal(executed, false);
    assert.equal(fs.readFileSync(f.lock, "utf8"), "owner-v2");
  },
);

test(
  "V3 never unlinks another transaction's replacement lock inode",
  linuxNonroot,
  (t) => {
    const f = fixture(t);
    assert.throws(
      () =>
        f.run(() => {
          fs.renameSync(f.lock, f.lock + ".held-by-v3");
          fs.writeFileSync(f.lock, "owner-v2-new", { mode: 0o600 });
          return "unsafe";
        }),
      /V3_SHARED_SIGNER_FENCE_REQUIRED/,
    );
    assert.equal(fs.readFileSync(f.lock, "utf8"), "owner-v2-new");
    assert.ok(fs.existsSync(f.lock + ".held-by-v3"));
  },
);

test(
  "V3 failure and asynchronous operation leave a sticky owner lock",
  linuxNonroot,
  (t) => {
    const f = fixture(t);
    assert.throws(
      () =>
        f.run(() => {
          throw Error("PRIVATE_FAILURE_SHOULD_NOT_LEAK");
        }),
      (e) => e.message === "V3_SHARED_SIGNER_FENCE_REQUIRED",
    );
    assert.ok(fs.existsSync(f.lock));
    assert.throws(() => f.run(() => true), /V3_SHARED_SIGNER_FENCE_REQUIRED/);
    fs.unlinkSync(f.lock);
    assert.throws(
      () => f.run(() => Promise.resolve("unsafe")),
      /V3_SHARED_SIGNER_FENCE_REQUIRED/,
    );
    assert.ok(fs.existsSync(f.lock));
  },
);

test(
  "unsafe directory permissions and symlinks deny before any file mutation",
  linuxNonroot,
  (t) => {
    const f = fixture(t);
    fs.chmodSync(f.dir, 0o755);
    assert.throws(() => f.run(() => 1), /V3_SHARED_SIGNER_FENCE_REQUIRED/);
    assert.equal(fs.existsSync(f.lock), false);
    fs.chmodSync(f.dir, 0o700);
    const alias = f.dir + "-symlink";
    fs.symlinkSync(f.dir, alias);
    t.after(() => fs.unlinkSync(alias));
    assert.throws(
      () =>
        withPrivateSignerFence({
          filesystem: fs,
          directory: alias,
          parentDirs: [],
          ownerUid: process.getuid(),
          operation: () => 1,
        }),
      /V3_SHARED_SIGNER_FENCE_REQUIRED/,
    );
    assert.equal(fs.existsSync(f.lock), false);
  },
);

test(
  "async source checks retain the same fence until their awaited work finishes",
  linuxNonroot,
  async (t) => {
    const f = fixture(t);
    let release;
    let token;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    const operation = withPrivateSignerFenceAsync({
      filesystem: fs,
      directory: f.dir,
      parentDirs: [],
      ownerUid: process.getuid(),
      operation: async (fence) => {
        token = fence;
        assertHeldSignerFence(fence);
        await pending;
        assertHeldSignerFence(fence);
        return "EXACT_STAGED_RESULT";
      },
    });
    assert.ok(fs.existsSync(f.lock));
    assert.throws(() => f.run(() => true));
    release();
    assert.equal(await operation, "EXACT_STAGED_RESULT");
    assert.equal(fs.existsSync(f.lock), false);
    assert.throws(() => assertHeldSignerFence(token));
  },
);

test(
  "async failure retains the transaction fence and an active process is never recovered",
  linuxNonroot,
  async (t) => {
    const f = fixture(t);
    await assert.rejects(
      withPrivateSignerFenceAsync({
        filesystem: fs,
        directory: f.dir,
        parentDirs: [],
        ownerUid: process.getuid(),
        operation: async () => {
          await Promise.resolve();
          throw Error("PRIVATE_FAILURE_MUST_NOT_LEAK");
        },
      }),
      (error) => error.message === "V3_SHARED_SIGNER_FENCE_REQUIRED",
    );
    const owner = JSON.parse(fs.readFileSync(f.lock, "utf8"));
    assert.equal(managedSignerProcessGone(owner), false);
    let reconciled = false;
    await assert.rejects(
      withPrivateSignerFenceAsync({
        filesystem: fs,
        directory: f.dir,
        parentDirs: [],
        ownerUid: process.getuid(),
        operation: async () => true,
        recoverAbandoned: () => {
          reconciled = true;
          return true;
        },
      }),
    );
    assert.equal(reconciled, false);
    assert.equal(
      fs.existsSync(path.join(f.dir, "single-flight-recovery.lock")),
      false,
    );
    assert.equal(
      managedSignerProcessGone({ pid: 999999, protocol: "unknown" }),
      false,
    );
  },
);

test(
  "unreadable process identity is unknown rather than evidence of death",
  linuxNonroot,
  (t) => {
    const f = fixture(t);
    f.run(() => {
      const owner = JSON.parse(fs.readFileSync(f.lock, "utf8"));
      const original = fs.readFileSync;
      t.mock.method(fs, "readFileSync", (file, ...args) => {
        if (file === `/proc/${process.pid}/stat`) {
          const error = Error("permission denied");
          error.code = "EPERM";
          throw error;
        }
        return original(file, ...args);
      });
      assert.equal(managedSignerProcessGone(owner), false);
    });
  },
);
