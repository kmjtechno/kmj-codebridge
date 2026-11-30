import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { stagePrivateArtifactBundle } from "../scripts/production/elite-artifact-spool-v3.mjs";

const linuxOnly = { skip: process.platform !== "linux" };
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-v3-spool-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const candidate = {
    manifest: Buffer.from("{}\n"),
    signature: "A".repeat(86) + "\n",
    archive: Buffer.alloc(2048, 7),
  };
  const admission = {
    ready: true,
    revision: "a".repeat(40),
    sequence: 52,
    manifestSha256: digest(candidate.manifest),
    archiveSha256: digest(candidate.archive),
  };
  const stage = () => stagePrivateArtifactBundle(root, admission, candidate);
  return { root, candidate, admission, stage };
}

test(
  "private artifact spool persists exact bytes without public mutation",
  linuxOnly,
  (t) => {
    const f = fixture(t);
    const result = f.stage();
    const entries = fs.readdirSync(f.root);
    assert.deepEqual(entries, ["seq-52-" + f.admission.revision]);
    const dir = path.join(f.root, entries[0]);
    assert.deepEqual(
      fs.readFileSync(path.join(dir, "release-manifest.json")),
      f.candidate.manifest,
    );
    assert.deepEqual(
      fs.readFileSync(path.join(dir, "runtime.tar.gz")),
      f.candidate.archive,
    );
    assert.equal(
      fs.readFileSync(path.join(dir, "release-manifest.sig"), "utf8"),
      f.candidate.signature,
    );
    assert.equal(fs.statSync(dir).mode & 0o077, 0);
    assert.equal(result.publicationAttempted, false);
    assert.equal(result.deploymentAttempted, false);
  },
);

test(
  "spool preserves existing bundles and fences duplicate transactions",
  linuxOnly,
  (t) => {
    const f = fixture(t);
    f.stage();
    assert.throws(f.stage, /V3_PRIVATE_SPOOL_REVIEW_REQUIRED/);
    assert.ok(fs.existsSync(path.join(f.root, "publication.lock")));
    const dir = path.join(f.root, "seq-52-" + f.admission.revision);
    assert.deepEqual(
      fs.readFileSync(path.join(dir, "runtime.tar.gz")),
      f.candidate.archive,
    );
    assert.throws(f.stage);
  },
);

test(
  "spool refuses unsafe permissions and tampered candidate bytes",
  linuxOnly,
  (t) => {
    const f = fixture(t);
    f.candidate.archive[0] = 9;
    assert.throws(f.stage, /V3_PRIVATE_SPOOL_REVIEW_REQUIRED/);
    assert.deepEqual(fs.readdirSync(f.root), []);
    f.candidate.archive[0] = 7;
    fs.chmodSync(f.root, 0o755);
    assert.throws(f.stage, /V3_PRIVATE_SPOOL_REVIEW_REQUIRED/);
    assert.deepEqual(fs.readdirSync(f.root), []);
  },
);

test(
  "spool does not follow a symbolic link to another directory",
  linuxOnly,
  (t) => {
    const f = fixture(t);
    const linked = path.join(f.root, "linked");
    fs.symlinkSync(f.root, linked);
    assert.throws(
      () => stagePrivateArtifactBundle(linked, f.admission, f.candidate),
      /V3_PRIVATE_SPOOL_REVIEW_REQUIRED/,
    );
    assert.deepEqual(fs.readdirSync(f.root), ["linked"]);
  },
);

test(
  "spool checks durable readback before returning a staged bundle",
  linuxOnly,
  (t) => {
    const f = fixture(t);
    const original = fs.readFileSync;
    let changed = false;
    t.mock.method(fs, "readFileSync", (file, ...args) => {
      const raw = original(file, ...args);
      if (
        typeof file === "number" &&
        Buffer.isBuffer(raw) &&
        raw.length === 87
      ) {
        changed = true;
        return Buffer.alloc(raw.length, 9);
      }
      return raw;
    });
    assert.throws(f.stage, /V3_PRIVATE_SPOOL_REVIEW_REQUIRED/);
    assert.equal(changed, true);
    assert.ok(fs.existsSync(path.join(f.root, "publication.lock")));
    assert.ok(
      !fs.existsSync(path.join(f.root, "seq-52-" + f.admission.revision)),
    );
  },
);
