import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, generateKeyPairSync } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  withPrivateSignerFence,
  withPrivateSignerFenceAsync,
} from "../scripts/production/elite-v2-v3-shared-signer-fence.mjs";
import {
  V3_SEQUENCE_LEDGER_NAME,
  openPrivateReleaseSequenceLedger,
  openOwnerReleaseSequenceLedger,
  canRecoverPrivateReleaseTransaction,
  readPrivateAcknowledgedReservedArtifact,
} from "../scripts/production/elite-release-sequence-ledger-v3.mjs";
import {
  publicationAcknowledgment,
  readPrivateArtifactBundle,
  stagePrivateArtifactBundle,
  readPrivateReservedArtifactBundle,
} from "../scripts/production/elite-artifact-spool-v3.mjs";
import { makeSignedRelease } from "../scripts/production/owner-auto-sign-stable-v2.mjs";

const linux = {
  skip: process.platform !== "linux" || process.getuid?.() === 0,
};
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const production = new URL("../scripts/production/", import.meta.url).href;

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-v3-ledger-"));
  const spool = path.join(directory, "v3-spool");
  const ackDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-v3-ack-"));
  fs.mkdirSync(spool, { mode: 0o700 });
  t.after(() => {
    fs.rmSync(directory, { recursive: true, force: true });
    fs.rmSync(ackDirectory, { recursive: true, force: true });
  });
  const baseline = {
    sequence: 61,
    revision: "a".repeat(40),
    manifestSha256: "1".repeat(64),
    archiveSha256: "2".repeat(64),
  };
  const pair = generateKeyPairSync("ed25519");
  const publicKey = pair.publicKey.export({ format: "pem", type: "spki" });
  const expectedSpki = hash(
    pair.publicKey.export({ format: "der", type: "spki" }),
  );
  const archive = Buffer.alloc(2048, 7);
  const signed = makeSignedRelease({
    revision: "b".repeat(40),
    sequence: 62,
    version: "0.3.2",
    archive,
    publicKey,
    expectedSpki,
    privateKey: pair.privateKey.export({ format: "pem", type: "pkcs8" }),
    publishedAt: "2026-12-04T12:00:00.000Z",
  });
  const candidate = {
    manifest: signed.manifestBytes,
    signature: signed.signatureBytes.toString("utf8"),
    archive,
  };
  const identity = {
    sequence: 62,
    revision: "b".repeat(40),
    manifestSha256: hash(candidate.manifest),
    archiveSha256: hash(candidate.archive),
  };
  const options = {
    ackDirectory,
    ackUid: process.getuid(),
    publicKey,
    expectedSpki,
  };
  const fenceOptions = (operation, recoverAbandoned) => ({
    filesystem: fs,
    directory,
    parentDirs: [],
    ownerUid: process.getuid(),
    operation,
    recoverAbandoned,
  });
  const run = (operation) => withPrivateSignerFence(fenceOptions(operation));
  const runAsync = (operation, recoverAbandoned) =>
    withPrivateSignerFenceAsync(fenceOptions(operation, recoverAbandoned));
  const open = (fence, extra = {}) =>
    openPrivateReleaseSequenceLedger(fence, baseline, { ...options, ...extra });
  const stage = () =>
    stagePrivateArtifactBundle(spool, { ready: true, ...identity }, candidate);
  const ack = () =>
    fs.writeFileSync(
      path.join(
        ackDirectory,
        `seq-${identity.sequence}-${identity.revision}.json`,
      ),
      JSON.stringify(publicationAcknowledgment(identity)) + "\n",
      { mode: 0o644 },
    );
  const crash = (phase) => {
    const script = `
      import fs from 'node:fs';
      import { withPrivateSignerFence } from ${JSON.stringify(production + "elite-v2-v3-shared-signer-fence.mjs")};
      import { openPrivateReleaseSequenceLedger } from ${JSON.stringify(production + "elite-release-sequence-ledger-v3.mjs")};
      import { stagePrivateArtifactBundle } from ${JSON.stringify(production + "elite-artifact-spool-v3.mjs")};
      const [directory,spool,baseline,identity,phase,encoded]=process.argv.slice(1).map((v)=>JSON.parse(v));
      const candidate={manifest:Buffer.from(encoded.manifest,'base64'),signature:encoded.signature,archive:Buffer.from(encoded.archive,'base64')};
      withPrivateSignerFence({filesystem:fs,directory,parentDirs:[],ownerUid:process.getuid(),operation:(fence)=>{
        const ledger=openPrivateReleaseSequenceLedger(fence,baseline);
        ledger.reserve({sequence:identity.sequence,revision:identity.revision});
        if(phase==='reserved')process.exit(0);
        if(phase==='spool-rename'){
          const original=fs.unlinkSync;
          fs.unlinkSync=(file)=>{if(file===spool+'/publication.lock')process.exit(0);return original(file);};
        }
        stagePrivateArtifactBundle(spool,{ready:true,...identity},candidate);
        if(phase==='renamed')process.exit(0);
        ledger.recordStaged(identity);
        process.exit(0);
      }});`;
    const child = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        script,
        ...[
          directory,
          spool,
          baseline,
          identity,
          phase,
          {
            manifest: candidate.manifest.toString("base64"),
            signature: candidate.signature,
            archive: candidate.archive.toString("base64"),
          },
        ].map((value) => JSON.stringify(value)),
      ],
      { encoding: "utf8" },
    );
    assert.equal(child.status, 0, child.stderr);
  };
  return {
    directory,
    spool,
    ackDirectory,
    baseline,
    identity,
    candidate,
    options,
    run,
    runAsync,
    open,
    stage,
    ack,
    crash,
  };
}

test(
  "preflight inspects without initializing a ledger or authorizing test fences",
  linux,
  (t) => {
    const f = fixture(t);
    f.run((fence) => {
      const ledger = f.open(fence, { readOnly: true });
      assert.deepEqual(ledger.snapshot, {
        baseline: f.baseline,
        latestPublished: f.baseline,
        pending: null,
      });
      assert.throws(() =>
        ledger.reserve({ sequence: 62, revision: f.identity.revision }),
      );
      assert.throws(() => openOwnerReleaseSequenceLedger(fence, f.baseline));
    });
    assert.deepEqual(fs.readdirSync(f.directory), ["v3-spool"]);
    assert.throws(() => openPrivateReleaseSequenceLedger({}, f.baseline));
  },
);

test(
  "durable sequence claim prevents reuse, skips and signing the next release before ACK",
  linux,
  (t) => {
    const f = fixture(t);
    f.run((fence) => {
      const ledger = f.open(fence);
      assert.throws(() =>
        ledger.reserve({ sequence: 63, revision: f.identity.revision }),
      );
      ledger.reserve({ sequence: 62, revision: f.identity.revision });
      assert.equal(
        JSON.parse(
          fs.readFileSync(path.join(f.directory, V3_SEQUENCE_LEDGER_NAME)),
        ).entries[0].state,
        "reserved",
      );
      assert.throws(() =>
        ledger.reserve({ sequence: 62, revision: f.identity.revision }),
      );
      assert.throws(() => ledger.recordStaged(f.identity));
      f.stage();
      ledger.recordStaged(f.identity);
      assert.equal(ledger.snapshot.pending.state, "staged");
      assert.throws(() =>
        ledger.reserve({ sequence: 63, revision: "c".repeat(40) }),
      );
      assert.throws(() => ledger.acknowledgePublished(f.identity));
    });
    f.run((fence) => {
      assert.equal(f.open(fence).snapshot.pending.sequence, 62);
      assert.throws(() =>
        openPrivateReleaseSequenceLedger(fence, {
          ...f.baseline,
          sequence: 62,
        }),
      );
    });
  },
);

test(
  "root ACK archives retained predecessor and enables exactly one next sequence",
  linux,
  (t) => {
    const f = fixture(t);
    f.run((fence) => {
      const ledger = f.open(fence);
      ledger.reserve({ sequence: 62, revision: f.identity.revision });
      f.stage();
      ledger.recordStaged(f.identity);
      f.ack();
      ledger.acknowledgePublished(f.identity);
      assert.deepEqual(ledger.snapshot.latestPublished, f.identity);
      assert.equal(ledger.snapshot.pending, null);
      assert.deepEqual(
        readPrivateArtifactBundle(f.spool, f.identity),
        f.candidate,
      );
      assert.deepEqual(fs.readdirSync(f.spool), ["archive"]);
      ledger.reserve({ sequence: 63, revision: "c".repeat(40) });
      assert.equal(ledger.snapshot.pending.sequence, 63);
      assert.deepEqual(
        JSON.parse(
          fs.readFileSync(path.join(f.directory, V3_SEQUENCE_LEDGER_NAME)),
        ).entries.map((entry) => [entry.sequence, entry.state]),
        [
          [62, "published"],
          [63, "reserved"],
        ],
      );
    });
  },
);

test(
  "dead completed signer resumes exact staged bytes without creating a second signature",
  linux,
  async (t) => {
    const f = fixture(t);
    f.crash("staged");
    assert.ok(fs.existsSync(path.join(f.directory, "single-flight.lock")));
    await f.runAsync(
      async (fence) => {
        const ledger = f.open(fence);
        assert.equal(ledger.snapshot.pending.state, "staged");
        assert.deepEqual(
          readPrivateArtifactBundle(f.spool, f.identity),
          f.candidate,
        );
      },
      (fence) => canRecoverPrivateReleaseTransaction(fence, f.options),
    );
    assert.equal(
      fs.existsSync(path.join(f.directory, "single-flight.lock")),
      false,
    );
    assert.equal(
      fs.existsSync(path.join(f.directory, "single-flight-recovery.lock")),
      false,
    );
  },
);

test(
  "matching root ACK still permits exact reserved-bundle reconciliation",
  linux,
  async (t) => {
    const f = fixture(t);
    f.crash("renamed");
    f.ack();
    await f.runAsync(
      async (fence) => {
        const ledger = f.open(fence);
        assert.equal(ledger.snapshot.pending.state, "reserved");
        const recovery = readPrivateAcknowledgedReservedArtifact(
          fence,
          ledger.snapshot.pending,
          f.options,
        );
        assert.deepEqual(recovery.candidate, f.candidate);
        ledger.recordStaged(recovery.identity);
        ledger.acknowledgePublished(recovery.identity);
        assert.equal(ledger.snapshot.pending, null);
      },
      (fence) => canRecoverPrivateReleaseTransaction(fence, f.options),
    );
    assert.deepEqual(
      readPrivateArtifactBundle(f.spool, f.identity),
      f.candidate,
    );
  },
);

for (const phase of ["renamed", "spool-rename"]) {
  test(
    `complete signed bundle recovers ${phase} crash before root ACK without resigning`,
    linux,
    async (t) => {
      const f = fixture(t);
      f.crash(phase);
      assert.deepEqual(fs.readdirSync(f.ackDirectory), []);
      await f.runAsync(
        async (fence) => {
          const ledger = f.open(fence);
          assert.equal(ledger.snapshot.pending.state, "reserved");
          const complete = readPrivateReservedArtifactBundle(
            f.spool,
            ledger.snapshot.pending,
          );
          assert.deepEqual(complete.candidate, f.candidate);
          // The production orchestrator rechecks fresh source/policy and uses the
          // fixed-pin admission wrapper before this same-byte replay operation.
          stagePrivateArtifactBundle(
            f.spool,
            { ready: true, ...complete.identity },
            complete.candidate,
            { recoverCompleted: true },
          );
          ledger.recordStaged(complete.identity);
          assert.equal(ledger.snapshot.pending.state, "staged");
          assert.throws(() => ledger.acknowledgePublished(complete.identity));
          assert.equal(
            fs.existsSync(path.join(f.spool, "publication.lock")),
            false,
          );
        },
        (fence) => canRecoverPrivateReleaseTransaction(fence, f.options),
      );
      f.ack();
      f.run((fence) => f.open(fence).acknowledgePublished(f.identity));
      assert.deepEqual(
        readPrivateArtifactBundle(f.spool, f.identity),
        f.candidate,
      );
    },
  );
}

test(
  "complete files with an invalid signature cannot recover a reserved signer",
  linux,
  async (t) => {
    const f = fixture(t);
    f.crash("renamed");
    fs.writeFileSync(
      path.join(
        f.spool,
        `seq-62-${f.identity.revision}`,
        "release-manifest.sig",
      ),
      "A".repeat(86) + "\n",
    );
    let entered = false;
    await assert.rejects(
      f.runAsync(
        async () => {
          entered = true;
        },
        (fence) => canRecoverPrivateReleaseTransaction(fence, f.options),
      ),
    );
    assert.equal(entered, false);
    assert.ok(fs.existsSync(path.join(f.directory, "single-flight.lock")));
  },
);

test(
  "uncertain reserved claim cannot clear dead lock or allocate another sequence",
  linux,
  async (t) => {
    const f = fixture(t);
    f.crash("reserved");
    let entered = false;
    await assert.rejects(
      f.runAsync(
        async () => {
          entered = true;
        },
        (fence) => canRecoverPrivateReleaseTransaction(fence, f.options),
      ),
      /V3_SHARED_SIGNER_FENCE_REQUIRED/,
    );
    assert.equal(entered, false);
    assert.equal(
      JSON.parse(
        fs.readFileSync(path.join(f.directory, V3_SEQUENCE_LEDGER_NAME)),
      ).entries.length,
      1,
    );
    assert.ok(fs.existsSync(path.join(f.directory, "single-flight.lock")));
  },
);

test(
  "malformed ledger and post-stage byte tampering never become a new baseline",
  linux,
  (t) => {
    const f = fixture(t);
    f.run((fence) => {
      const ledger = f.open(fence);
      ledger.reserve({ sequence: 62, revision: f.identity.revision });
      f.stage();
      ledger.recordStaged(f.identity);
      const file = path.join(f.directory, V3_SEQUENCE_LEDGER_NAME);
      const raw = fs.readFileSync(file, "utf8");
      const changed = JSON.parse(raw);
      changed.entries[0].sequence = 63;
      fs.writeFileSync(file, JSON.stringify(changed, null, 2) + "\n");
      assert.throws(() => f.open(fence));
      fs.writeFileSync(file, raw);
      f.ack();
      fs.writeFileSync(
        path.join(f.spool, `seq-62-${f.identity.revision}`, "runtime.tar.gz"),
        Buffer.alloc(2048, 9),
      );
      assert.throws(() => ledger.acknowledgePublished(f.identity));
      assert.equal(ledger.snapshot.pending.state, "staged");
    });
  },
);
