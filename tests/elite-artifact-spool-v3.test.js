import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  stagePrivateArtifactBundle,
  publicationAcknowledgment,
  acknowledgePrivateArtifactPublication,
  readPrivateArtifactBundle,
} from "../scripts/production/elite-artifact-spool-v3.mjs";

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
  "spool replays exact completed bundles without leaving a success lock",
  linuxOnly,
  (t) => {
    const f = fixture(t);
    f.stage();
    assert.equal(f.stage().sequence, f.admission.sequence);
    assert.equal(fs.existsSync(path.join(f.root, "publication.lock")), false);
    const dir = path.join(f.root, "seq-52-" + f.admission.revision);
    assert.deepEqual(
      fs.readFileSync(path.join(dir, "runtime.tar.gz")),
      f.candidate.archive,
    );
    const changed = { ...f.candidate, signature: "B".repeat(86) + "\n" };
    assert.throws(
      () => stagePrivateArtifactBundle(f.root, f.admission, changed),
      /V3_PRIVATE_SPOOL_REVIEW_REQUIRED/,
    );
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

test(
  "acknowledged bundle remains available while the next release is staged",
  linuxOnly,
  (t) => {
    const f = fixture(t);
    const ack = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-spool-root-ack-"));
    t.after(() => fs.rmSync(ack, { recursive: true, force: true }));
    f.stage();
    assert.equal(
      acknowledgePrivateArtifactPublication(f.root, f.admission, ack, {
        ackUid: process.getuid(),
      }),
      null,
    );
    const file = path.join(ack, `seq-52-${f.admission.revision}.json`);
    fs.writeFileSync(
      file,
      JSON.stringify(publicationAcknowledgment(f.admission)) + "\n",
      { mode: 0o644 },
    );
    const first = acknowledgePrivateArtifactPublication(
      f.root,
      f.admission,
      ack,
      { ackUid: process.getuid() },
    );
    assert.equal(first.sequence, 52);
    assert.deepEqual(
      acknowledgePrivateArtifactPublication(f.root, f.admission, ack, {
        ackUid: process.getuid(),
      }),
      first,
    );
    const next = { ...f.admission, sequence: 53, revision: "b".repeat(40) };
    assert.equal(
      stagePrivateArtifactBundle(f.root, next, f.candidate).sequence,
      53,
    );
    assert.deepEqual(
      readPrivateArtifactBundle(f.root, f.admission),
      f.candidate,
    );
    assert.deepEqual(readPrivateArtifactBundle(f.root, next), f.candidate);
  },
);

test(
  "forged, writable and mismatched acknowledgments cannot archive a pending bundle",
  linuxOnly,
  (t) => {
    const f = fixture(t);
    const ack = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-spool-ack-deny-"));
    t.after(() => fs.rmSync(ack, { recursive: true, force: true }));
    f.stage();
    const file = path.join(ack, `seq-52-${f.admission.revision}.json`);
    fs.writeFileSync(
      file,
      JSON.stringify(publicationAcknowledgment(f.admission)) + "\n",
      { mode: 0o644 },
    );
    const invoke = () =>
      acknowledgePrivateArtifactPublication(f.root, f.admission, ack, {
        ackUid: process.getuid(),
      });
    if (process.getuid() !== 0)
      assert.throws(() =>
        acknowledgePrivateArtifactPublication(f.root, f.admission, ack),
      );
    fs.chmodSync(file, 0o666);
    assert.throws(invoke);
    fs.chmodSync(file, 0o644);
    fs.writeFileSync(
      file,
      JSON.stringify(
        publicationAcknowledgment({
          ...f.admission,
          archiveSha256: "0".repeat(64),
        }),
      ) + "\n",
    );
    assert.throws(invoke);
    assert.equal(fs.existsSync(path.join(f.root, "archive")), false);
    assert.deepEqual(
      readPrivateArtifactBundle(f.root, f.admission),
      f.candidate,
    );
  },
);

test(
  "completed spool-lock replay requires held-fence recovery and exact bytes",
  linuxOnly,
  (t) => {
    const f = fixture(t);
    f.stage();
    const lock = path.join(f.root, "publication.lock");
    fs.writeFileSync(lock, `seq-52-${f.admission.revision}\n`, { mode: 0o600 });
    assert.throws(f.stage);
    assert.equal(
      stagePrivateArtifactBundle(f.root, f.admission, f.candidate, {
        recoverCompleted: true,
      }).sequence,
      52,
    );
    assert.equal(fs.existsSync(lock), false);
  },
);
