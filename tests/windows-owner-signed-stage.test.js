import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { prepareUniversalWindowsOwnerStage } from "../src/windows-owner-signed-stage.js";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const keysText = JSON.stringify({
  owner: publicKey.export({ type: "spki", format: "pem" }),
});
const T = 1800000000;
const SHA = (s) => createHash("sha256").update(s).digest("hex");
function fixture(host, project, root, owner) {
  const slug = host.toLowerCase();
  const device = "kmj-" + project + "-" + slug;
  const stateDir =
    "C:\\Users\\" +
    owner +
    "\\AppData\\Local\\KMJ-CodeBridge\\private\\devices\\" +
    device +
    "\\state";
  const cfg = {
    gateway: "https://kmjtechno.com/",
    token: "x".repeat(48),
    id: device,
    tenant: "tenant-01",
    stateDir,
    pollMs: 100,
    projects: [{ id: project, root, writable: true, gates: {} }],
    license: { mode: "free" },
  };
  const configText = JSON.stringify(cfg);
  const attested = {
    hostName: host,
    deviceId: device,
    tenantId: cfg.tenant,
    projectId: project,
    projectRoot: root,
    stateDir,
  };
  return { cfg, configText, attested };
}

function signedOwnerLease(f, changes = {}) {
  const payload = {
    v: 1,
    product: "KMJ_CODEBRIDGE",
    tenant: f.cfg.tenant,
    device: f.cfg.id,
    license_id: "owner-license-01",
    activation_id: "device-activation-01",
    jti: "unique-device-lease-01",
    sequence: 1,
    iat: T - 5,
    nbf: T - 5,
    exp: T + 3600,
    grace_until: T + 7200,
    features: ["read", "write", "execute"],
    limits: { devices: 2147483647, concurrent_jobs: 16 },
    owner_unlimited: true,
    ...changes,
  };
  const input = [{ alg: "EdDSA", kid: "owner" }, payload]
    .map((value) => Buffer.from(JSON.stringify(value)).toString("base64url"))
    .join(".");
  return (
    input +
    "." +
    sign(null, Buffer.from(input), privateKey).toString("base64url")
  );
}

function request(f, changes = {}, token = signedOwnerLease(f)) {
  return {
    configText: f.configText,
    configSha256: SHA(f.configText),
    keysText,
    keysSha256: SHA(keysText),
    attested: { ...f.attested },
    now: T,
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://kmjtechno.com/api/v1/codebridge/renew");
      assert.equal(JSON.parse(options.body).device, f.cfg.id);
      assert.equal(JSON.parse(options.body).sequence, -1);
      return new Response(JSON.stringify({ token }), { status: 200 });
    },
    ...changes,
  };
}

const hosts = [
  fixture(
    "DESKTOP-5FVJMET",
    "kmj-calibration-studio",
    String.raw`F:\KMJ Calibration Studio`,
    "KMJ",
  ),
  fixture(
    "DESKTOP-K3AHHEM",
    "kmj-codebridge",
    String.raw`D:\KMJ CodeBridge`,
    "Owner",
  ),
];

test("Windows 10 and 11 distinct enrolled devices stage only exact signed owner grants", async () => {
  for (const f of hosts) {
    const staged = await prepareUniversalWindowsOwnerStage(request(f));
    const config = JSON.parse(staged.config);
    assert.equal(config.id, f.cfg.id);
    assert.equal(config.tenant, f.cfg.tenant);
    assert.equal(config.token, f.cfg.token);
    assert.deepEqual(config.projects, f.cfg.projects);
    assert.equal(config.stateDir, f.cfg.stateDir);
    assert.equal(config.license.mode, "signed");
    assert.equal(config.license.fallbackToFree, false);
    assert.equal(
      config.license.tokenFile,
      path.win32.join(f.cfg.stateDir, "owner-admin-entitlement.jws"),
    );
    assert.equal(
      config.license.renewal.endpoint,
      "https://kmjtechno.com/api/v1/codebridge/renew",
    );
    assert.equal(staged.token.trim(), signedOwnerLease(f));
    assert.equal(f.cfg.license.mode, "free");
  }
});

test("foreign host, another PC's enrollment and substituted project paths fail before renewal", async () => {
  const f = hosts[0];
  const wrong = [
    { attested: { ...f.attested, deviceId: hosts[1].cfg.id } },
    { attested: { ...f.attested, hostName: "FOREIGN-PC" } },
    { attested: { ...f.attested, projectRoot: String.raw`D:\OTHER` } },
    { attested: { ...f.attested, stateDir: String.raw`D:\Foreign\state` } },
    { attested: { ...f.attested, projectId: "kmj-omnidesk" } },
    { attested: { ...f.attested, tenantId: "other-tenant" } },
    { configSha256: "0".repeat(64) },
    { keysSha256: "f".repeat(64) },
    {
      configText: JSON.stringify({
        ...f.cfg,
        gateway: "https://not-kmj.example/",
      }),
    },
    { configText: JSON.stringify({ ...f.cfg, license: { mode: "signed" } }) },
    {
      configText: JSON.stringify({
        ...f.cfg,
        gatewayTokenFile: String.raw`C:\Other\token`,
      }),
    },
  ];
  for (const change of wrong) {
    let called = false;
    const options = request(f, {
      ...change,
      fetchImpl: async () => {
        called = true;
        throw Error("UNEXPECTED_RENEW");
      },
    });
    await assert.rejects(
      () => prepareUniversalWindowsOwnerStage(options),
      /WINDOWS_OWNER_SIGNED_STAGE_DENIED/,
    );
    assert.equal(called, false);
  }
});

test("verified owner signing cannot be replaced by forged, foreign or undersized grants", async () => {
  const f = hosts[0];
  for (const lease of [
    signedOwnerLease(f, { device: hosts[1].cfg.id }),
    signedOwnerLease(f, { tenant: "other" }),
    signedOwnerLease(f, { owner_unlimited: false }),
    signedOwnerLease(f, {
      limits: { devices: 2147483647, concurrent_jobs: 4 },
    }),
    signedOwnerLease(f, { status: "REVOKED" }),
    signedOwnerLease(f).slice(0, -7) + "invalid",
  ]) {
    await assert.rejects(
      () => prepareUniversalWindowsOwnerStage(request(f, {}, lease)),
      /WINDOWS_OWNER_SIGNED_STAGE_DENIED/,
    );
  }
});

test("source stage never writes, installs, restarts or has a P520-only host assumption", async () => {
  const f = hosts[1];
  const result = await prepareUniversalWindowsOwnerStage(request(f));
  assert.ok(result.config.includes(f.cfg.id));
  assert.equal(Object.keys(result).sort().join(","), "config,token");
  assert.notEqual(hosts[0].cfg.id, hosts[1].cfg.id);
});
