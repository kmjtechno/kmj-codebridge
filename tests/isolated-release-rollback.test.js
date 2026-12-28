import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { ReleaseStore } from "../src/release-store.js";
import {
  prepareVerifiedRelease,
  activateReleaseWithHealthCheck,
} from "../src/update-orchestrator.js";
import { verifyReleaseManifest, verifyReleaseArchive } from "../src/update.js";

// Disposable Linux test only. No production key, network downloads or system services.
test(
  "isolated signed update restores the original process identity after a failing HTTP probe",
  { skip: process.platform !== "linux", timeout: 30000 },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-release-qa-"));
    const store = new ReleaseStore({
      installRoot: path.join(root, "install"),
      stateDir: path.join(root, "state"),
    });
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const trustedKeys = {
      fixture: publicKey.export({ type: "spki", format: "pem" }),
    };
    let child, port;
    async function stop() {
      if (child && child.exitCode === null && child.signalCode === null) {
        const done = once(child, "exit");
        child.kill();
        await done;
      }
    }
    t.after(async () => {
      await stop();
      fs.rmSync(root, { recursive: true, force: true });
    });
    async function stage(sequence, revision, status) {
      const name = "kmj-codebridge-0.0.1-" + revision.slice(0, 12);
      const base = path.join(root, name);
      fs.mkdirSync(path.join(base, "src"), { recursive: true });
      fs.writeFileSync(
        path.join(base, "package.json"),
        JSON.stringify({
          name: "@kmjtechno/codebridge",
          version: "0.0.1",
          type: "module",
        }),
      );
      const program = [
        'import http from "node:http"',
        "const server=http.createServer((req,res)=>{res.writeHead(" +
          status +
          ");res.end(JSON.stringify({pid:process.pid,revision:" +
          JSON.stringify(revision) +
          "}))})",
        'server.listen(0,"127.0.0.1",()=>process.send(server.address().port))',
      ].join(";");
      fs.writeFileSync(path.join(base, "src/cli.js"), program);
      const bytes = execFileSync("tar", ["-czf", "-", "-C", root, name]);
      const manifest = {
        schema: 1,
        product: "KMJ CodeBridge",
        channel: "stable",
        sequence,
        version: "0.0.1",
        revision,
        archive: "https://fixture.invalid/test.tar.gz",
        sha256: createHash("sha256").update(bytes).digest("hex"),
        bytes: bytes.length,
        nodeMajor: 24,
        publishedAt: "2026-01-01T00:00:00Z",
        keyId: "fixture",
      };
      const rawManifest = JSON.stringify(manifest);
      const signature = sign(
        null,
        Buffer.from(rawManifest),
        privateKey,
      ).toString("base64url");
      assert.throws(
        () =>
          verifyReleaseManifest(rawManifest, signature, trustedKeys, {
            minimumSequence: sequence,
          }),
        { code: "UPDATE_ROLLBACK_REJECTED" },
      );
      assert.throws(
        () => verifyReleaseManifest(rawManifest + " ", signature, trustedKeys),
        { code: "UPDATE_SIGNATURE_INVALID" },
      );
      const damaged = Buffer.from(bytes);
      damaged[0] ^= 1;
      assert.throws(() => verifyReleaseArchive(damaged, manifest), {
        code: "UPDATE_ARCHIVE_HASH_MISMATCH",
      });
      const result = await prepareVerifiedRelease({
        rawManifest,
        signature,
        trustedKeys,
        minimumSequence: sequence - 1,
        store,
        workDir: root,
        download: async (signed) => {
          verifyReleaseArchive(bytes, signed);
          const archive = path.join(root, name + ".tar.gz");
          fs.writeFileSync(archive, bytes, { flag: "wx" });
          return { path: archive };
        },
      });
      return result.release.name;
    }
    const oldRev = "1".repeat(40),
      newRev = "2".repeat(40);
    const oldName = await stage(1, oldRev, 200),
      newName = await stage(2, newRev, 503);
    const observed = [];
    async function restart() {
      await stop();
      child = fork(path.join(store.currentLink, "src/cli.js"), [], {
        env: {},
        execArgv: [],
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      const message = once(child, "message", {
        signal: AbortSignal.timeout(5000),
      });
      [port] = await message;
      assert(Number.isInteger(port));
    }
    async function probe(revision) {
      const r = await fetch("http://127.0.0.1:" + port + "/", {
        signal: AbortSignal.timeout(2500),
        redirect: "error",
      });
      const reported = await r.json();
      assert.equal(reported.pid, child.pid);
      assert.equal(reported.revision, revision);
      observed.push([reported.revision, r.status, child.pid]);
      return r.status === 200;
    }
    const common = { store, restart, attempts: 2, delayMs: 10 };
    await activateReleaseWithHealthCheck({
      ...common,
      releaseName: oldName,
      healthCheck: () => probe(oldRev),
    });
    await assert.rejects(
      activateReleaseWithHealthCheck({
        ...common,
        releaseName: newName,
        healthCheck: () => probe(newRev),
        rollbackHealthCheck: () => probe(oldRev),
      }),
      { code: "UPDATE_ACTIVATION_ROLLED_BACK" },
    );
    assert.deepEqual(
      observed.map(([rev, code]) => [rev, code]),
      [
        [oldRev, 200],
        [newRev, 503],
        [newRev, 503],
        [oldRev, 200],
      ],
    );
    assert.equal(new Set(observed.map((o) => o[2])).size, 3);
    const state = store.status();
    assert.equal(state.current, oldName);
    assert.equal(state.previous, newName);
    assert.deepEqual(
      state.history.map((e) => e.action),
      ["activate", "activate", "rollback"],
    );
    assert.equal(
      JSON.parse(
        fs.readFileSync(
          path.join(store.currentLink, ".codebridge-release.json"),
          "utf8",
        ),
      ).revision,
      oldRev,
    );
  },
);
