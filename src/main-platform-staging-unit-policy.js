import { createHash } from "node:crypto";
import { posix } from "node:path";

// All paths and operations are compiled into the trusted Supervisor. Neither
// the agent nor the MCP caller may choose a command, path, unit, or branch.
export const STAGING_DEPLOY_UNIT = "kmj-main-platform-staging-deploy.service";
const UNIT_FILE = "/etc/systemd/system/" + STAGING_DEPLOY_UNIT;
const RUNNER_FILE =
  "/usr/local/libexec/kmj-codebridge/kmj-main-platform-staging-deploy.sh";
const APPROVAL_FILE = "/etc/kmj-codebridge/main-platform-staging-approval.json";
const STAGING_LINK = "/home/kmjstage/htdocs/staging.kmjtechno.com";
const PRODUCTION_LINK = "/home/kmjprod/current";
const STAGING_SOCKET = "/run/php/kmjstage-php84-fpm.sock";
const SYSTEMCTL = "/usr/bin/systemctl";
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const RELEASE = /^[a-z0-9][a-z0-9_-]{3,100}$/;
const KEYS = [
  "schema",
  "approvedSha",
  "expectedCurrentSha",
  "expectedProductionRelease",
  "runnerSha256",
  "unitSha256",
  "backupVerified",
  "rollbackVerified",
  "storageVerified",
  "zeroAdditionalCostVerified",
];

// The root approval is a fixed flat object of strings and booleans.
// JSON.parse alone silently accepts duplicate keys, including escaped aliases.
// Tokenize only the allowed scalar grammar and reject ambiguity before using
// any field as evidence. No generic nested or executable input is accepted.
function parseApproval(raw) {
  const scalar =
    /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|true|false/y;
  const whitespace = /[ \t\r\n]*/y;
  let offset = 0;
  const skip = () => {
    whitespace.lastIndex = offset;
    offset += whitespace.exec(raw)[0].length;
  };
  const take = (char) => {
    skip();
    if (raw[offset] !== char) throw Error("INVALID_APPROVAL");
    offset++;
  };
  const read = () => {
    skip();
    scalar.lastIndex = offset;
    const match = scalar.exec(raw);
    if (!match) throw Error("INVALID_APPROVAL");
    offset = scalar.lastIndex;
    return JSON.parse(match[0]);
  };
  const result = Object.create(null);
  take("{");
  for (let i = 0; i < KEYS.length; i++) {
    if (i) take(",");
    const key = read();
    if (
      typeof key !== "string" ||
      !KEYS.includes(key) ||
      Object.hasOwn(result, key)
    )
      throw Error("INVALID_APPROVAL");
    take(":");
    result[key] = read();
  }
  take("}");
  skip();
  if (offset !== raw.length) throw Error("INVALID_APPROVAL");
  return result;
}

// systemctl is an attestation input, not a best-effort status parser.
// Duplicate, missing, extra or malformed properties must never turn an
// ambiguous response into permission to start the privileged staging unit.
function properties(text, expectedKeys) {
  if (
    typeof text !== "string" ||
    text.length > 4096 ||
    !text.endsWith("\n") ||
    /[\r\0]/.test(text)
  )
    return {};
  const lines = text.slice(0, -1).split("\n");
  if (lines.length !== expectedKeys.length) return {};
  const parsed = Object.create(null);
  for (const line of lines) {
    const separator = line.indexOf("=");
    if (separator < 1) return {};
    const key = line.slice(0, separator);
    if (!expectedKeys.includes(key) || Object.hasOwn(parsed, key)) return {};
    parsed[key] = line.slice(separator + 1);
  }
  return parsed;
}

// A root-owned file is replaceable when an ancestor is writable or symlinked.
function protectedAncestors(path, lstat) {
  let parent = posix.dirname(path);
  for (;;) {
    try {
      const info = lstat(parent);
      if (
        !info.isDirectory() ||
        info.isSymbolicLink() ||
        info.uid !== 0 ||
        (info.mode & 0o022) !== 0
      )
        return false;
    } catch {
      return false;
    }
    if (parent === "/") return true;
    parent = posix.dirname(parent);
  }
}

function protectedText(path, maxBytes, { lstat, readFile }) {
  if (!protectedAncestors(path, lstat)) return null;
  try {
    const info = lstat(path);
    if (
      !info.isFile() ||
      info.isSymbolicLink() ||
      info.uid !== 0 ||
      info.nlink !== 1 ||
      (info.mode & 0o022) !== 0 ||
      !Number.isInteger(info.size) ||
      info.size < 1 ||
      info.size > maxBytes
    )
      return null;
    const text = readFile(path);
    return typeof text === "string" &&
      Buffer.byteLength(text, "utf8") <= maxBytes
      ? text
      : null;
  } catch {
    return null;
  }
}

// Accept only the canonical absolute target or a single, exact relative
// spelling from this trusted link directory. Never resolve arbitrary ../
// sequences, because that would authorize aliases or path traversal.
function pointerSha(
  link,
  absolutePattern,
  relativePattern,
  { lstat, readlink },
) {
  try {
    if (!lstat(link).isSymbolicLink()) return null;
    const target = readlink(link);
    if (
      typeof target !== "string" ||
      target.length > 240 ||
      /[\u0000-\u001f\u007f]/.test(target)
    )
      return null;
    return (
      absolutePattern.exec(target)?.[1] ??
      relativePattern.exec(target)?.[1] ??
      null
    );
  } catch {
    return null;
  }
}

function serviceProperties(name, fields, run) {
  try {
    return properties(
      run(SYSTEMCTL, [
        "show",
        name,
        "--property=LoadState",
        ...fields.map((key) => "--property=" + key),
        "--no-pager",
      ]),
      ["LoadState", ...fields],
    );
  } catch {
    return {};
  }
}

function digest(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function attestMainPlatformStaging({
  lstat,
  readFile,
  readlink,
  stat,
  run,
}) {
  const blockers = [];
  const raw = protectedText(APPROVAL_FILE, 4096, { lstat, readFile });
  let approval = null;
  if (raw !== null) {
    try {
      const value = parseApproval(raw);
      if (
        value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.keys(value).length === KEYS.length &&
        Object.keys(value).every((key) => KEYS.includes(key)) &&
        value.schema === "kmj.main-platform.staging-approval.v1" &&
        typeof value.approvedSha === "string" &&
        value.approvedSha.length === 40 &&
        SHA.test(value.approvedSha) &&
        typeof value.expectedCurrentSha === "string" &&
        value.expectedCurrentSha.length === 40 &&
        SHA.test(value.expectedCurrentSha) &&
        value.approvedSha !== value.expectedCurrentSha &&
        typeof value.expectedProductionRelease === "string" &&
        !/[\u0000-\u001f\u007f]/.test(value.expectedProductionRelease) &&
        RELEASE.test(value.expectedProductionRelease) &&
        typeof value.runnerSha256 === "string" &&
        value.runnerSha256.length === 64 &&
        DIGEST.test(value.runnerSha256) &&
        typeof value.unitSha256 === "string" &&
        value.unitSha256.length === 64 &&
        DIGEST.test(value.unitSha256) &&
        value.backupVerified === true &&
        value.rollbackVerified === true &&
        value.storageVerified === true &&
        value.zeroAdditionalCostVerified === true
      )
        approval = value;
    } catch {
      // An unreadable or invalid root-owned manifest cannot grant privileges.
    }
  }
  if (!approval) blockers.push("PROTECTED_STAGING_APPROVAL_INVALID");

  const stageSha = pointerSha(
    STAGING_LINK,
    /^\/home\/kmjstage\/releases\/([a-f0-9]{40})\/apps\/platform$/,
    /^\.\.\/releases\/([a-f0-9]{40})\/apps\/platform$/,
    { lstat, readlink },
  );
  const prodRelease = pointerSha(
    PRODUCTION_LINK,
    /^\/home\/kmjprod\/releases\/([a-z0-9][a-z0-9_-]{3,100})$/,
    /^releases\/([a-z0-9][a-z0-9_-]{3,100})$/,
    { lstat, readlink },
  );
  if (!stageSha) blockers.push("STAGING_POINTER_UNVERIFIED");
  if (!prodRelease) blockers.push("PRODUCTION_POINTER_UNVERIFIED");
  if (approval && stageSha !== approval.expectedCurrentSha)
    blockers.push("STAGING_BASELINE_DRIFT");
  if (approval && prodRelease !== approval.expectedProductionRelease)
    blockers.push("PRODUCTION_DRIFT");

  const unit = serviceProperties(
    STAGING_DEPLOY_UNIT,
    ["ActiveState", "FragmentPath", "DropInPaths", "NeedDaemonReload"],
    run,
  );
  const unitReady =
    unit.LoadState === "loaded" &&
    unit.ActiveState === "inactive" &&
    unit.FragmentPath === UNIT_FILE &&
    unit.DropInPaths === "" &&
    unit.NeedDaemonReload === "no";
  if (!unitReady) blockers.push("GUARDED_STAGING_UNIT_UNAVAILABLE");

  // systemd drop-ins and unit/script content are independently checked.
  // A root-owned approval file alone is not enough for arbitrary root code.
  const runner = protectedText(RUNNER_FILE, 131072, { lstat, readFile });
  const unitText = protectedText(UNIT_FILE, 16384, { lstat, readFile });
  // A missing/invalid approval must NOT be mislabeled as a file digest
  // mismatch: there is no trusted expected digest yet. Independently report
  // missing/untrusted installed files so the owner can repair the right gate.
  if (runner === null) blockers.push("STAGING_RUNNER_UNTRUSTED_OR_MISSING");
  else if (approval && digest(runner) !== approval.runnerSha256)
    blockers.push("STAGING_RUNNER_ATTESTATION_FAILED");
  if (unitText === null) blockers.push("STAGING_UNIT_UNTRUSTED_OR_MISSING");
  else if (approval && digest(unitText) !== approval.unitSha256)
    blockers.push("STAGING_UNIT_ATTESTATION_FAILED");
  if (unitText && !unitText.includes("ExecStart=/usr/bin/bash " + RUNNER_FILE))
    blockers.push("STAGING_FIXED_EXECSTART_MISSING");

  for (const service of ["nginx.service", "php8.4-fpm.service"]) {
    const status = serviceProperties(service, ["ActiveState"], run);
    if (status.LoadState !== "loaded" || status.ActiveState !== "active")
      blockers.push(
        service === "nginx.service" ? "NGINX_NOT_ACTIVE" : "PHP_FPM_NOT_ACTIVE",
      );
  }
  try {
    if (!stat(STAGING_SOCKET).isSocket())
      blockers.push("STAGING_PHP_SOCKET_INVALID");
  } catch {
    blockers.push("STAGING_PHP_SOCKET_INVALID");
  }

  return {
    approvedSha: approval?.approvedSha ?? null,
    approvalDigest: approval ? digest(raw) : null,
    expectedCurrentSha: approval?.expectedCurrentSha ?? null,
    currentSha: stageSha,
    expectedProductionRelease: approval?.expectedProductionRelease ?? null,
    currentProductionRelease: prodRelease,
    productionUnchanged: Boolean(
      approval && prodRelease === approval.expectedProductionRelease,
    ),
    unitInstalled: unit.LoadState === "loaded",
    ready: blockers.length === 0,
    blockers,
    // Distinguishes this approval-gated digest policy from earlier signed
    // stable releases where an absent approval falsely raised digest failures.
    // Informational only: never treat this marker as approval or signer proof.
    stagingPolicyContract: "approval-gated-digests-v2",
    // Never expose root-owned scripts, command lines or private unit contents.
  };
}
