import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

const helper = new URL(
  "../scripts/repair-private-calibration-studio-repo.mjs",
  import.meta.url,
);
const hash = (data) => createHash("sha256").update(data).digest("hex");

function configFixture(t) {
  const root = fs.mkdtempSync(
    path.join(fs.realpathSync.native(os.tmpdir()), "kmj-studio-repo-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, "gateway.json");
  const config = {
    host: "127.0.0.1",
    port: 8787,
    oauth: {
      issuer: "https://kmjtechno.com",
      resource: "https://kmjtechno.com/mcp",
      jwksUri: "https://kmjtechno.com/.well-known/jwks.json",
    },
    github: {
      apiBase: "https://api.github.com/",
      tokenEnv: "KMJ_GITHUB_APP_TOKEN",
      repositories: ["kmjtechno/kmj-codebridge"],
    },
  };
  fs.writeFileSync(target, JSON.stringify(config) + "\n", { mode: 0o600 });
  fs.chmodSync(target, 0o600);
  return { root, target, initial: fs.readFileSync(target) };
}

function run(...args) {
  return spawnSync(process.execPath, [fileURLToPath(helper), ...args], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 10000,
    shell: false,
    env: { ...process.env, KMJ_GITHUB_APP_TOKEN: "" },
  });
}

test("Studio gateway helper never accepts caller-selected relative config", () => {
  const output = run("--apply", "gateway.json", "0".repeat(64));
  assert.notEqual(output.status, 0);
  // The protected operator helper intentionally redacts usage and paths.
  assert.match(output.stderr, /REPO_REPAIR_ABORTED/);
  assert.doesNotMatch(output.stderr, /Bearer|ghp_|github_pat_/);
});

test(
  "Studio gateway operator refuses stale hashes without touching protected config",
  { skip: process.platform !== "linux" },
  (t) => {
    const { root, target, initial } = configFixture(t);
    const output = run("--apply", target, "0".repeat(64));
    assert.equal(output.status, 3);
    assert.match(output.stderr, /REPO_REPAIR_CONFLICT/);
    assert.deepEqual(fs.readFileSync(target), initial);
    assert.deepEqual(fs.readdirSync(root), ["gateway.json"]);
  },
);

test(
  "Studio gateway operator cannot write without a server-held private token",
  { skip: process.platform !== "linux" },
  (t) => {
    const { root, target, initial } = configFixture(t);
    const output = run("--apply", target, hash(initial));
    assert.equal(output.status, 3);
    assert.match(output.stderr, /REPO_REPAIR_TOKEN_MISSING/);
    assert.doesNotMatch(
      output.stdout + output.stderr,
      /PRIVATE KEY|Bearer|ghp_/,
    );
    assert.deepEqual(fs.readFileSync(target), initial);
    assert.deepEqual(fs.readdirSync(root), ["gateway.json"]);
  },
);
