// Run only as the Main Platform service user in the active installed runtime.
// Never print credentials, token contents, server bodies, or exception text.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

let stage = "RUNTIME";
let http = 0;
let temp;
function check(ok, name) {
  stage = name;
  if (!ok) throw new Error();
}
function read(file, max) {
  const s = fs.lstatSync(file);
  check(s.isFile() && s.nlink === 1 && s.size <= max, "FILE_POLICY");
  return fs.readFileSync(file, "utf8");
}
try {
  const root = process.cwd();
  check(process.getuid() !== 0 && root.startsWith("/opt/kmj-codebridge"), "SERVICE_USER");
  const load = (file) => import(pathToFileURL(path.join(root, "src", file)));
  const { verifyEntitlement } = await load("license.js");
  const { requestRenewal } = await load("renewal.js");
  const config = "/etc/kmj-codebridge-main-platform/agent.json";
  const original = read(config, 1048576);
  const a = JSON.parse(original);
  const l = a.license;
  const dir = "/var/lib/kmj-codebridge-kmj-main-platform";
  check(a.id === "kmj-elite-main-platform" && a.stateDir === dir &&
    a.projects.some((p) => p.id === "kmj-main-platform") &&
    l.mode === "signed" && l.renewal.endpoint === "https://kmjtechno.com/api/v1/codebridge/renew", "SCOPE");
  const target = l.tokenFile;
  const parent = path.dirname(target);
  const inState = parent === dir || parent.startsWith(dir + "/");
  check(inState && path.isAbsolute(target) && path.resolve(target) === target, "LEASE_SCOPE");
  check(fs.realpathSync(target) === target && !fs.lstatSync(target).isSymbolicLink(), "LEASE_LINK");
  function privateDirectory(name) {
    const s = fs.lstatSync(name);
    return s.isDirectory() && s.uid === process.getuid() && !(s.mode & 0o022);
  }
  for (let d = parent; ; d = path.dirname(d)) {
    check(privateDirectory(d), "DIRECTORY_POLICY");
    if (d === dir) break;
  }
  const identity = fs.lstatSync(parent);
  const file = fs.lstatSync(target);
  check(file.uid === process.getuid() && !(file.mode & 0o022), "LEASE_OWNER");
  const fence = path.join(dir, "license-state.json");
  stage = "FENCE_READ";
  const state = read(fence, 256);
  const trusted = JSON.parse(state);
  const raw = read(target, 16386);
  const binding = { tenant: a.tenant, device: a.id };
  let expired = false;
  try {
    verifyEntitlement(raw.trim(), l.keys, binding);
  } catch (e) {
    expired = e.code === "LICENSE_EXPIRED";
  }
  check(expired, "REQUIRE_VERIFIED_EXPIRY");
  const old = JSON.parse(Buffer.from(raw.trim().split(".")[1], "base64url"));
  check(Number.isSafeInteger(trusted.sequence) && trusted.sequence >= 0 &&
    old.sequence === trusted.sequence && Number.isSafeInteger(trusted.lastTime) &&
    trusted.lastTime > 0 && trusted.lastTime <= Date.now() / 1000 + 60, "FENCE");
  stage = "WRITE_ACCESS";
  fs.accessSync(parent, fs.constants.W_OK | fs.constants.X_OK);
  stage = "RENEW";
  const result = await requestRenewal(l.renewal, l.keys, binding, trusted.sequence, {
    fetch: async (url, options) => {
      if (url !== l.renewal.endpoint || options.redirect !== "error") throw new Error();
      const response = await fetch(url, options);
      http = response.status;
      return response;
    },
  });
  const p = verifyEntitlement(result.token, l.keys, binding);
  check(p.state === "ACTIVE" && p.sequence > trusted.sequence &&
    p.license_id === old.license_id && p.activation_id === old.activation_id &&
    p.features.includes("execute"), "SIGNED_BINDING");
  check(p.owner_unlimited === true, "OWNER_CLAIM_REQUIRED");
  stage = "STAGE";
  const candidate = target + ".renew-" + randomUUID();
  const fd = fs.openSync(candidate, "wx", 0o600);
  temp = candidate;
  try {
    fs.writeFileSync(fd, result.token);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  check(read(config, 1048576) === original && read(fence, 256) === state &&
    read(target, 16386) === raw && read(temp, 16386) === result.token, "CONCURRENT_CHANGE");
  const current = fs.lstatSync(parent);
  check(current.ino === identity.ino && current.dev === identity.dev &&
    fs.realpathSync(target) === target && privateDirectory(parent), "PATH_DRIFT");
  stage = "REPLACE";
  fs.renameSync(temp, target);
  temp = undefined;
  check(read(target, 16386) === result.token, "READBACK");
  console.log("LEASE=INSTALLED OWNER_UNLIMITED=true VERIFY_RUNTIME_REQUIRED");
} catch (e) {
  const code = /^(LICENSE_[A-Z_]+|EACCES|EROFS|ENOENT|EPERM|ENOSPC|ETIMEDOUT|ECONNRESET|ENOTFOUND)$/.test(e.code) ? e.code : "CHECK_FAILED";
  console.log("LEASE=BLOCKED STAGE=" + stage + " HTTP=" + http + " CODE=" + code);
  process.exitCode = 1;
} finally {
  if (temp) fs.rmSync(temp, { force: true });
}
