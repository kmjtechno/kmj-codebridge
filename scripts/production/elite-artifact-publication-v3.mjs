// V3 release admission kernel. No network, credentials, key access, filesystem
// writes, publication or deployment. A future root-owned adapter must acquire
// GitHub evidence itself and bind the same immutable bytes through publication.
import { createHash, createPublicKey, verify } from "node:crypto";
import { assessReleaseChecks } from "../release-ci-gate.mjs";

const REPO = "kmjtechno/kmj-codebridge";
const KEY_ID = "kmj-release-2026";
const PIN = "2c49c1cea01c662416fd6b6bb4f1eb1d666165c5fcb58bebc436c7e6416c51f8";
const ORIGIN = "https://kmjtechno.com/codebridge/releases/stable";
const SHA = /^[a-f0-9]{40}$/;
const HASH = /^[a-f0-9]{64}$/;
const VERSION = /^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/;
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const MAX_AGE = 120000;
const MAX_ARCHIVE = 300000000;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const denied = (reason) => ({ ready: false, reason });
const validSha = (value) => typeof value === "string" && SHA.test(value);
const exactFields = (value, fields) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join("|") === [...fields].sort().join("|");

// GitHub may add a required check after our static release gate was shipped.
// A complete exact-SHA list must also contain each live protection context.
// Never silently accept an empty, malformed or unsupported app binding.
function protectedChecksPass(protection, response, expectedSha) {
  const contexts = protection?.contexts;
  const checks = protection?.checks;
  if (
    !Array.isArray(contexts) ||
    !Array.isArray(checks) ||
    contexts.length > 100 ||
    checks.length > 100 ||
    contexts.length + checks.length === 0
  )
    return false;
  const validContext = (name) =>
    typeof name === "string" && name.length > 0 && name.length <= 256;
  if (
    !contexts.every(validContext) ||
    !checks.every(
      (check) =>
        validContext(check?.context) &&
        (check.app_id === -1 ||
          check.app_id === null ||
          (Number.isSafeInteger(check.app_id) && check.app_id > 0)),
    )
  )
    return false;
  const runs = response.check_runs;
  const success = (context, appId = null) =>
    runs.some(
      (run) =>
        run.name === context &&
        run.head_sha === expectedSha &&
        run.app?.slug === "github-actions" &&
        run.status === "completed" &&
        run.conclusion === "success" &&
        (appId === null || appId === -1 || run.app.id === appId),
    );
  return (
    contexts.every((context) => success(context)) &&
    checks.every((check) => success(check.context, check.app_id))
  );
}

// Pure signature/schema reader; the caller must separately verify the public
// key pin. Reading a manifest never authorizes signing or publication.
export function readSignedManifest(raw, signature, key) {
  if (
    !Buffer.isBuffer(raw) ||
    raw.length < 2 ||
    raw.length > 4096 ||
    typeof signature !== "string" ||
    !/^[A-Za-z0-9_-]{86}\n$/.test(signature)
  )
    throw Error("SIGNED_MANIFEST_INVALID");
  const sig = Buffer.from(signature.trim(), "base64url");
  if (
    sig.length !== 64 ||
    sig.toString("base64url") + "\n" !== signature ||
    !verify(null, raw, key, sig)
  )
    throw Error("SIGNED_MANIFEST_INVALID");
  const m = JSON.parse(raw.toString("utf8"));
  if (
    !exactFields(m, [
      "schema",
      "product",
      "channel",
      "sequence",
      "version",
      "revision",
      "archive",
      "sha256",
      "bytes",
      "nodeMajor",
      "publishedAt",
      "keyId",
    ]) ||
    !raw.equals(Buffer.from(JSON.stringify(m, null, 2) + "\n")) ||
    m.schema !== 1 ||
    m.product !== "KMJ CodeBridge" ||
    m.channel !== "stable" ||
    m.keyId !== KEY_ID ||
    m.nodeMajor !== 24 ||
    !validSha(m.revision) ||
    typeof m.version !== "string" ||
    !VERSION.test(m.version) ||
    typeof m.sha256 !== "string" ||
    !HASH.test(m.sha256) ||
    !Number.isSafeInteger(m.sequence) ||
    m.sequence < 1 ||
    m.sequence > 99999 ||
    !Number.isSafeInteger(m.bytes) ||
    m.bytes < 1024 ||
    m.bytes > MAX_ARCHIVE ||
    typeof m.publishedAt !== "string" ||
    !Number.isFinite(Date.parse(m.publishedAt)) ||
    m.archive !==
      ORIGIN +
        "/" +
        m.revision +
        "/kmj-codebridge-" +
        m.version +
        "-" +
        m.revision.slice(0, 12) +
        ".tar.gz"
  )
    throw Error("SIGNED_MANIFEST_INVALID");
  return m;
}

// The signer must pass these exact policy/source/review/CI checks BEFORE
// reading its private key or reserving a release sequence. The full artifact
// verifier below reuses the same checks after signing. No synthetic signature
// or caller-provided admission boolean can substitute for this gate.
export function evaluateArtifactOwnerPolicy(policy, { now }) {
  try {
    if (
      !exactFields(policy, [
        "schema",
        "mode",
        "repository",
        "enabled",
        "approvedAt",
        "expiresAt",
        "maxSequence",
        "reviewers",
      ]) ||
      policy.schema !== 3 ||
      policy.mode !== "reviewed-source-artifact-only" ||
      policy.repository !== REPO ||
      policy.enabled !== true ||
      !Number.isFinite(now) ||
      !Number.isSafeInteger(policy.approvedAt) ||
      !Number.isSafeInteger(policy.expiresAt) ||
      now < policy.approvedAt ||
      now >= policy.expiresAt ||
      policy.expiresAt - policy.approvedAt > 30 * 86400000 ||
      !Number.isSafeInteger(policy.maxSequence) ||
      policy.maxSequence < 1 ||
      policy.maxSequence > 99999 ||
      !Array.isArray(policy.reviewers) ||
      policy.reviewers.length < 1 ||
      policy.reviewers.length > 20 ||
      !policy.reviewers.every(
        (login) => typeof login === "string" && LOGIN.test(login),
      ) ||
      new Set(policy.reviewers.map((login) => login.toLowerCase())).size !==
        policy.reviewers.length
    )
      return denied("V3_POLICY_NOT_APPROVED");
    return { ready: true, reason: "V3_OWNER_POLICY_PASS" };
  } catch {
    return denied("V3_POLICY_NOT_APPROVED");
  }
}

export function evaluateArtifactSourceAdmission({ policy, snapshot }, { now }) {
  try {
    const approvedPolicy = evaluateArtifactOwnerPolicy(policy, { now });
    if (!approvedPolicy.ready) return approvedPolicy;
    if (
      !snapshot ||
      snapshot.repository !== REPO ||
      !Number.isSafeInteger(snapshot.observedAt) ||
      snapshot.observedAt > now ||
      now - snapshot.observedAt > MAX_AGE ||
      !validSha(snapshot.mainSha) ||
      snapshot.ancestorVerified !== true
    )
      return denied("V3_SOURCE_EVIDENCE_UNVERIFIED");
    const p = snapshot.protection;
    const count =
      p?.required_pull_request_reviews?.required_approving_review_count;
    if (
      !Number.isSafeInteger(count) ||
      count < 1 ||
      count > policy.reviewers.length ||
      p.enforce_admins?.enabled !== true ||
      p.required_status_checks?.strict !== true
    )
      return denied("V3_SOURCE_PROTECTION_UNVERIFIED");
    const pr = snapshot.pullRequest;
    if (
      !pr ||
      pr.merged !== true ||
      pr.base?.ref !== "main" ||
      pr.base?.repo?.full_name !== REPO ||
      pr.merge_commit_sha !== snapshot.mainSha ||
      !validSha(pr.head?.sha) ||
      typeof pr.user?.login !== "string" ||
      !Number.isFinite(Date.parse(pr.merged_at)) ||
      Date.parse(pr.merged_at) > snapshot.observedAt
    )
      return denied("V3_REVIEWED_SOURCE_MISSING");
    const reviews = snapshot.reviews;
    if (
      !Array.isArray(reviews) ||
      reviews.length < 1 ||
      reviews.length > 100 ||
      snapshot.reviewEvidenceComplete !== true
    )
      return denied("V3_REVIEW_EVIDENCE_INCOMPLETE");
    const latest = new Map();
    for (const review of reviews) {
      const login = review?.user?.login?.toLowerCase();
      const at = Date.parse(review?.submitted_at);
      if (
        typeof login !== "string" ||
        !LOGIN.test(login) ||
        !Number.isFinite(at) ||
        at > snapshot.observedAt ||
        !Number.isSafeInteger(review.id) ||
        !["APPROVED", "CHANGES_REQUESTED", "DISMISSED", "COMMENTED"].includes(
          review.state,
        )
      )
        return denied("V3_REVIEW_EVIDENCE_INVALID");
      if (review.state === "COMMENTED") continue;
      const prior = latest.get(login);
      if (!prior || at > prior.at || (at === prior.at && review.id > prior.id))
        latest.set(login, { at, id: review.id, review });
    }
    const approved = [...latest.entries()].filter(
      ([login, row]) =>
        login !== pr.user.login.toLowerCase() &&
        policy.reviewers.some((owner) => owner.toLowerCase() === login) &&
        row.review.state === "APPROVED" &&
        row.review.commit_id === pr.head.sha &&
        row.at <= Date.parse(pr.merged_at),
    );
    if (
      approved.length < count ||
      [...latest.values()].some(
        (row) => row.review.state === "CHANGES_REQUESTED",
      )
    )
      return denied("V3_INDEPENDENT_REVIEW_REQUIRED");
    if (!assessReleaseChecks(snapshot.checks, snapshot.mainSha).ready)
      return denied("V3_EXACT_MAIN_CI_REQUIRED");
    if (
      !protectedChecksPass(
        p.required_status_checks,
        snapshot.checks,
        snapshot.mainSha,
      )
    )
      return denied("V3_PROTECTED_CHECKS_UNVERIFIED");

    return {
      ready: true,
      reason: "SOURCE_ADMISSION_PASS",
      revision: snapshot.mainSha,
    };
  } catch {
    return denied("V3_EVIDENCE_INVALID");
  }
}

export function assessEliteArtifactSourceAdmission(evidence) {
  return evaluateArtifactSourceAdmission(evidence, { now: Date.now() });
}

// Pure test seam. Only the pinned wrapper below is eligible for integration.
// Input is trusted acquisition evidence, NOT a remote MCP request contract.
// The acquisition adapter must prove source ancestry itself and must never
// accept caller-supplied GitHub responses or policy files.
export function evaluateArtifactPublication(evidence, { now, expectedSpki }) {
  try {
    const { policy, snapshot, previous, candidate, publicKey } = evidence;
    const source = evaluateArtifactSourceAdmission(
      { policy, snapshot },
      { now },
    );
    if (!source.ready) return source;
    const pr = snapshot.pullRequest;

    const key = createPublicKey(publicKey);
    if (
      key.asymmetricKeyType !== "ed25519" ||
      digest(key.export({ format: "der", type: "spki" })) !== expectedSpki
    )
      return denied("V3_OWNER_KEY_UNTRUSTED");
    const baseline = readSignedManifest(
      previous.manifest,
      previous.signature,
      key,
    );
    const release = readSignedManifest(
      candidate.manifest,
      candidate.signature,
      key,
    );
    if (
      baseline.revision !== snapshot.previousRevision ||
      release.revision !== snapshot.mainSha ||
      release.revision === baseline.revision ||
      release.sequence !== baseline.sequence + 1 ||
      release.sequence > policy.maxSequence ||
      Date.parse(release.publishedAt) < Date.parse(pr.merged_at) ||
      Date.parse(release.publishedAt) > now
    )
      return denied("V3_SEQUENCE_OR_SOURCE_MISMATCH");
    if (
      !Buffer.isBuffer(candidate.archive) ||
      candidate.archive.length !== release.bytes ||
      digest(candidate.archive) !== release.sha256
    )
      return denied("V3_ARCHIVE_INTEGRITY_FAILED");
    return {
      ready: true,
      reason: "ARTIFACT_ADMISSION_PASS",
      revision: release.revision,
      sequence: release.sequence,
      manifestSha256: digest(candidate.manifest),
      archiveSha256: release.sha256,
      sourceReviewVerified: true,
      publicationAttempted: false,
      deploymentAttempted: false,
    };
  } catch {
    return denied("V3_EVIDENCE_INVALID");
  }
}

// Production integration MUST use this pinned entrypoint. No key override.
export function assessEliteArtifactPublication(evidence) {
  return evaluateArtifactPublication(evidence, {
    now: Date.now(),
    expectedSpki: PIN,
  });
}
