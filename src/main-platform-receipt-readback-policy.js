import { createHash } from "node:crypto";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { fail } from "./errors.js";

// Install the exact independently reviewed six-file closure in a separate
// root-only directory. Never import Python from a writable project checkout.
export const RECEIPT_ROOT = "/opt/kmj-main-platform-receipt-readback";
export const RECEIPT_PINS = Object.freeze({
  "elite_release_receipt_readback.py":
    "5ae3e0f778264fc98570aaed880bec9d7805e45c916fae94f5a4f6832dc14efb",
  "elite_collect_staging_origin_receipt.py":
    "ae4f0639e5c74c4115ce120052d11238a2a0f97e62512c5e62e7c21e566d9080",
  "main_platform_autopublish_gate.py":
    "b4868a88e7c79f3311c064a7fff2515bc1a9b019b4d1dbc43c727db2c4ebd0ea",
  "release_admission_receipts.py":
    "43be3adb41b567a1712afa3771ac2fa88268ca3c4ce17d734c6578ac59a48ddc",
  "release_receipt_store.py":
    "cbcee357b0017926a0be1b6e826d96e52dcc3bd5264bc0a0e8d227dda5608512",
  "check-staging-readback.py":
    "d0bb11d45997da9eac4cbe58234e48d5e25f246148907e843e30d1d365e5c5c1",
});

// The adjacent wrapper ships in the same signed runtime as this policy.
// Never follow a caller-selected path or execute code from a project worktree.
const WRAPPER = fileURLToPath(
  new URL(
    "../scripts/production/elite_staging_receipt_readback.py",
    import.meta.url,
  ),
);
const WRAPPER_PIN =
  "05d06d722fc76ba90b9d6c94006d2fa3592c405d6b3c0b7bbcf78610c8020be5";
export const STAGED_READBACK_SCHEMA = "kmj.elite.release-receipt-readback.v2";

const KINDS = [
  "staging-origin",
  "public-qa",
  "backup-witness",
  "disposable-restore",
  "rollback-rehearsal",
  "migration-storage",
];
const SHA = /^[a-f0-9]{40}$/;
const RELEASE = /^platform-[a-f0-9]{12}$/;
const SCHEMA = "kmj.elite.release-receipt-readback.v1";
const keys = (value, allowed) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === allowed.length &&
  allowed.every((key) => Object.hasOwn(value, key));
const identity = (value, pattern) =>
  value === null || (typeof value === "string" && pattern.test(value));

const bad = () => fail("SUPERVISOR_RECEIPT_INVALID");

// Accept legacy reports during a signed rollout, retaining their original
// production-only meaning. Only v2 carries independent staging receipts.
export function validateReceiptReadback(value) {
  const staged = value?.schema === STAGED_READBACK_SCHEMA;
  if (
    !keys(value, [
      "schema",
      "mode",
      "approvalStatus",
      "approvedSha",
      "expectedCurrentRelease",
      "liveRelease",
      "stagingSha",
      "admissionStatus",
      ...(staged
        ? [
            "approvalReceipts",
            "stagingReceipts",
            "stagingApprovedSha",
            "stagingExpectedProductionRelease",
            "stagingHttpsSha",
          ]
        : ["receipts"]),
      "ownerQa",
      "activationAuthorized",
    ]) ||
    (!staged && value.schema !== SCHEMA) ||
    value.mode !== "READ_ONLY" ||
    value.activationAuthorized !== false ||
    value.ownerQa !== "SEPARATE_OWNER_STEP_REQUIRED" ||
    !identity(value.approvedSha, SHA) ||
    !identity(value.stagingSha, SHA) ||
    !identity(value.expectedCurrentRelease, RELEASE) ||
    !identity(value.liveRelease, RELEASE) ||
    ![
      "UNTRUSTED",
      "APPROVAL_FLAGS_INCOMPLETE",
      "APPROVED_RELEASE_ALREADY_LIVE",
      "PREDECESSOR_MISMATCH",
      "PREDECESSOR_MATCH",
    ].includes(value.approvalStatus) ||
    ![
      "NOT_CHECKED",
      "SCHEMA_MISMATCH",
      "IDENTITY_MISMATCH",
      "FLAGS_INCOMPLETE",
      "EXACT_FIELDS_ONLY",
      "MISSING_OR_UNTRUSTED",
    ].includes(value.admissionStatus)
  )
    bad();
  const trusted = value.approvalStatus !== "UNTRUSTED";
  if (
    trusted !== (value.approvedSha !== null) ||
    trusted !== (value.expectedCurrentRelease !== null) ||
    (!trusted && value.admissionStatus !== "NOT_CHECKED")
  )
    bad();
  if (!staged)
    return { ...value, receipts: validateReceipts(value.receipts, trusted) };
  const {
    stagingSha,
    stagingHttpsSha,
    stagingApprovedSha,
    stagingExpectedProductionRelease,
    liveRelease,
  } = value;
  if (
    !identity(stagingHttpsSha, SHA) ||
    !identity(stagingApprovedSha, SHA) ||
    !identity(stagingExpectedProductionRelease, RELEASE) ||
    (stagingApprovedSha === null) !==
      (stagingExpectedProductionRelease === null)
  )
    bad();
  const bound =
    stagingSha !== null &&
    stagingSha === stagingApprovedSha &&
    stagingExpectedProductionRelease === liveRelease &&
    liveRelease !== "platform-" + stagingSha.slice(0, 12) &&
    (stagingHttpsSha === null || stagingHttpsSha === stagingSha);
  return {
    ...value,
    approvalReceipts: validateReceipts(value.approvalReceipts, trusted),
    stagingReceipts: validateReceipts(value.stagingReceipts, bound),
  };
}

function validateReceipts(map, bound) {
  const expected = bound ? KINDS : [];
  if (!keys(map, expected)) bad();
  const receipts = {};
  for (const kind of expected) {
    const entry = map[kind];
    if (
      !keys(entry, ["status", "ageSeconds"]) ||
      ![
        "MISSING_OR_UNTRUSTED",
        "RECEIPT_KIND_MISMATCH",
        "RECEIPT_SCHEMA",
        "RECEIPT_HOST",
        "RECEIPT_IDENTITY",
        "RECEIPT_ARTIFACT",
        "RECEIPT_TIME",
        "RECEIPT_STALE",
        "RECEIPT_NOT_PASS",
        "FRESH_PASS",
      ].includes(entry.status) ||
      (entry.ageSeconds !== null &&
        (!Number.isSafeInteger(entry.ageSeconds) ||
          entry.ageSeconds < -60 ||
          entry.ageSeconds > 31 * 86400)) ||
      (entry.status === "FRESH_PASS" &&
        (entry.ageSeconds === null || entry.ageSeconds > 4 * 3600))
    )
      bad();
    receipts[kind] = {
      status: entry.status,
      ageSeconds: entry.ageSeconds,
    };
  }
  return receipts;
}

function trustedClosure({ lstat, readFile, readdir }) {
  const directories = new Set(["/", "/opt", RECEIPT_ROOT]);
  for (let dir = dirname(WRAPPER); ; dir = dirname(dir)) {
    directories.add(dir);
    if (dir === dirname(dir)) break;
  }
  for (const dir of directories) {
    const info = lstat(dir);
    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      info.uid !== 0 ||
      (info.mode & 0o7022) !== 0 ||
      (dir === RECEIPT_ROOT && (info.mode & 0o077) !== 0)
    )
      return false;
  }
  const names = Object.keys(RECEIPT_PINS).sort();
  const actual = readdir(RECEIPT_ROOT).sort();
  if (
    actual.length !== names.length ||
    actual.some((name, i) => name !== names[i])
  )
    return false;
  const files = names.map((name) => [
    RECEIPT_ROOT + "/" + name,
    RECEIPT_PINS[name],
  ]);
  files.push([WRAPPER, WRAPPER_PIN]);
  for (const [file, pin] of files) {
    const info = lstat(file);
    if (
      !info.isFile() ||
      info.isSymbolicLink() ||
      info.uid !== 0 ||
      info.nlink !== 1 ||
      (info.mode & 0o7022) !== 0 ||
      info.size <= 0 ||
      info.size > 32768
    )
      return false;
    const raw = readFile(file);
    if (
      typeof raw !== "string" ||
      Buffer.byteLength(raw) !== info.size ||
      createHash("sha256").update(raw).digest("hex") !== pin
    )
      return false;
  }
  return true;
}

export function runReceiptReadback(adapters) {
  try {
    if (!trustedClosure(adapters)) throw Error("closure");
  } catch {
    fail("SUPERVISOR_RECEIPT_READBACK_NOT_READY");
  }
  let output;
  try {
    output = adapters.run("/usr/bin/python3", ["-I", "-B", "-S", WRAPPER], {
      timeout: 1800,
      maxBuffer: 8192,
      cwd: "/",
    });
  } catch {
    // Fail closed within the ordinary Supervisor RPC deadline. Slow HTTPS
    // is unavailable evidence, not a release failure or a PASS.
    fail("SUPERVISOR_RECEIPT_READBACK_UNAVAILABLE");
  }
  try {
    if (
      !trustedClosure(adapters) ||
      typeof output !== "string" ||
      Buffer.byteLength(output) > 8192
    )
      throw Error("closure");
    const parsed = JSON.parse(output);
    if (parsed.schema !== STAGED_READBACK_SCHEMA) bad();
    return validateReceiptReadback(parsed);
  } catch {
    fail("SUPERVISOR_RECEIPT_INVALID");
  }
}
