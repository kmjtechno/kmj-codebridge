// Universal Automatic Release System (P0 #6) and Scoped Owner-Authorized
// Operations (P0 #7). Enforces the 10-stage release flow, KMJ-elite signing
// and deployment host authority (Google VPS restricted strictly to CloudOS),
// duplicate-release prevention, and signed project-scoped operation manifests.
import crypto from "node:crypto";

export const RELEASE_STAGES = Object.freeze([
  "source",
  "build",
  "qa",
  "independent_review",
  "signed_artifact",
  "staging",
  "health_verification",
  "production",
  "post_release_verification",
  "rollback_readiness",
]);

const SHA40_RE = /^[a-f0-9]{40}$/;
const SHA64_RE = /^[a-f0-9]{64}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const SECRET_PATTERN =
  /(?:ghp_|gho_|github_pat_|sk-[A-Za-z0-9]{16,}|PRIVATE\s+KEY)/i;

export function evaluateUniversalReleasePipeline(input = {}) {
  const {
    project = "",
    targetHost = "",
    commitSha = "",
    liveCommitSha = "",
    stages = {},
    receiptMaxAgeMs = 86400000,
    nowMs = Date.now(),
    seenReleaseKeys = [],
    releaseKey = "",
  } = input;

  const blockers = [];
  const stageResults = {};

  if (typeof project !== "string" || !project.trim()) {
    blockers.push("RELEASE_PROJECT_UNSPECIFIED");
  }
  if (!SHA40_RE.test(commitSha)) {
    blockers.push("RELEASE_COMMIT_SHA_INVALID");
  }

  const normalizedHost = String(targetHost).toLowerCase();
  const isCloudOs = project === "kmj-cloudos";
  if (normalizedHost === "google-vps" && !isCloudOs) {
    blockers.push("DEPLOYMENT_HOST_POLICY_VIOLATION");
  } else if (
    normalizedHost !== "kmj-elite" &&
    normalizedHost !== "google-vps"
  ) {
    blockers.push("DEPLOYMENT_HOST_UNAUTHORIZED");
  }

  if (commitSha && liveCommitSha && commitSha === liveCommitSha) {
    blockers.push("DUPLICATE_RELEASE_ALREADY_LIVE");
  }
  if (releaseKey && Array.isArray(seenReleaseKeys)) {
    if (seenReleaseKeys.includes(releaseKey)) {
      blockers.push("DUPLICATE_RELEASE_KEY");
    }
  }

  for (const stage of RELEASE_STAGES) {
    const rec = stages?.[stage] ?? null;
    if (!rec || rec.passed !== true) {
      stageResults[stage] = { passed: false, reason: "STAGE_NOT_PASSED" };
      blockers.push(`STAGE_INCOMPLETE:${stage}`);
      continue;
    }
    const fresh =
      typeof rec.verifiedAt === "string" &&
      ISO_RE.test(rec.verifiedAt) &&
      nowMs - Date.parse(rec.verifiedAt) <= receiptMaxAgeMs;
    if (!fresh) {
      stageResults[stage] = { passed: false, reason: "STAGE_RECEIPT_STALE" };
      blockers.push(`STAGE_STALE:${stage}`);
      continue;
    }
    stageResults[stage] = { passed: true, reason: null };
  }

  return {
    eligible: blockers.length === 0,
    project: String(project),
    targetHost: String(targetHost),
    commitSha: String(commitSha),
    stageResults,
    blockers,
  };
}

export function verifyScopedOwnerOperation(manifest = {}, options = {}) {
  const {
    expectedProject = "",
    verifySignature = null,
    nowMs = Date.now(),
  } = options;

  const blockers = [];

  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return {
      authorized: false,
      receiptSha256: null,
      blockers: ["OWNER_MANIFEST_INVALID"],
    };
  }

  if (
    typeof manifest.project !== "string" ||
    !manifest.project.trim() ||
    manifest.project !== expectedProject
  ) {
    blockers.push("CROSS_PROJECT_ACCESS_DENIED");
  }

  if (manifest.unrestrictedRoot === true || manifest.bypassSecurity === true) {
    blockers.push("SECURITY_BYPASS_FORBIDDEN");
  }

  const expiresOk =
    typeof manifest.expiresAt === "string" &&
    ISO_RE.test(manifest.expiresAt) &&
    Date.parse(manifest.expiresAt) > nowMs;
  if (!expiresOk) {
    blockers.push("OWNER_APPROVAL_EXPIRED");
  }

  const serialized = JSON.stringify({
    action: String(manifest.action ?? ""),
    expiresAt: String(manifest.expiresAt ?? ""),
    operationId: String(manifest.operationId ?? ""),
    project: String(manifest.project ?? ""),
    scope: String(manifest.scope ?? ""),
  });

  if (SECRET_PATTERN.test(serialized)) {
    blockers.push("SECRET_REDACTION_VIOLATION");
  }

  const digest = crypto.createHash("sha256").update(serialized).digest("hex");
  const sigOk =
    typeof verifySignature === "function" &&
    typeof manifest.signature === "string" &&
    SHA64_RE.test(manifest.manifestSha256 ?? "") &&
    manifest.manifestSha256 === digest &&
    Boolean(verifySignature(serialized, manifest.signature, manifest));

  if (!sigOk) {
    blockers.push("OWNER_SIGNATURE_UNVERIFIED");
  }

  return {
    authorized: blockers.length === 0,
    receiptSha256: blockers.length === 0 ? digest : null,
    blockers,
  };
}
