// Fixed-origin, read-only evidence acquisition for V3. No signer, publisher,
// subprocess, arbitrary URL, repository, branch, or privileged mutation.
import { readJsonLimited } from "../../src/http.js";
import { assessReleaseChecks } from "../release-ci-gate.mjs";
import { attestEliteLocalGitAncestry } from "./elite-artifact-local-ancestry-v3.mjs";

const REPO = "kmjtechno/kmj-codebridge";
const API = "https://api.github.com/repos/" + REPO + "/";
const SHA = /^[a-f0-9]{40}$/;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_AGE = 90000;
const validSha = (v) => typeof v === "string" && SHA.test(v);
const requireEvidence = (ok) => {
  if (!ok) throw Error("V3_GITHUB_EVIDENCE_UNVERIFIED");
};

export async function acquireEliteArtifactEvidence({
  expectedSha,
  previousRevision,
  token,
  request = globalThis.fetch,
  now = Date.now,
  localAncestry = attestEliteLocalGitAncestry,
}) {
  requireEvidence(
    validSha(expectedSha) &&
      validSha(previousRevision) &&
      previousRevision !== expectedSha &&
      typeof token === "string" &&
      token.length >= 16 &&
      token.length <= 512 &&
      !/[\x00-\x20\x7f]/.test(token),
  );
  const started = now();
  requireEvidence(Number.isSafeInteger(started));
  async function get(resource) {
    const response = await request(API + resource, {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Bearer " + token,
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(10000),
    });
    requireEvidence(
      response.ok &&
        response.body &&
        !/rel="next"/.test(response.headers.get("link") ?? ""),
    );
    const data = await readJsonLimited(response.body, MAX_BYTES);
    const current = now();
    requireEvidence(
      Number.isSafeInteger(current) &&
        current >= started &&
        current - started <= MAX_AGE,
    );
    return data;
  }
  try {
    const main = await get("git/ref/heads/main");
    requireEvidence(
      main.ref === "refs/heads/main" && main.object?.sha === expectedSha,
    );
    const protection = await get("branches/main/protection");
    const associated = await get(
      "commits/" + expectedSha + "/pulls?per_page=100",
    );
    requireEvidence(Array.isArray(associated) && associated.length <= 100);
    const matched = associated.filter(
      (p) =>
        p?.base?.ref === "main" &&
        p.base.repo?.full_name === REPO &&
        p.merge_commit_sha === expectedSha &&
        Number.isSafeInteger(p.number) &&
        p.number > 0,
    );
    requireEvidence(matched.length === 1);
    const number = matched[0].number;
    const pullRequest = await get("pulls/" + number);
    requireEvidence(
      pullRequest.number === number &&
        pullRequest.merged === true &&
        pullRequest.merge_commit_sha === expectedSha &&
        pullRequest.base?.ref === "main" &&
        pullRequest.base.repo?.full_name === REPO &&
        validSha(pullRequest.head?.sha),
    );
    const reviews = await get("pulls/" + number + "/reviews?per_page=100");
    requireEvidence(Array.isArray(reviews) && reviews.length <= 100);
    const checks = await get(
      "commits/" + expectedSha + "/check-runs?per_page=100&filter=all",
    );
    requireEvidence(assessReleaseChecks(checks, expectedSha).ready);
    const ancestry = await get(
      "compare/" + previousRevision + "..." + expectedSha + "?per_page=100",
    );
    requireEvidence(
      ancestry.status === "ahead" &&
        ancestry.merge_base_commit?.sha === previousRevision &&
        ancestry.behind_by === 0 &&
        Number.isSafeInteger(ancestry.ahead_by) &&
        ancestry.ahead_by > 0 &&
        ancestry.ahead_by <= 100,
    );
    // An upstream Git compare is insufficient on its own: the dedicated
    // nonroot signer must independently attest its private bare Git objects.
    requireEvidence(
      (await localAncestry({ expectedSha, previousRevision })) === true,
    );
    const after = await get("git/ref/heads/main");
    requireEvidence(
      after.ref === "refs/heads/main" && after.object?.sha === expectedSha,
    );
    return {
      repository: REPO,
      mainSha: expectedSha,
      previousRevision,
      observedAt: now(),
      ancestorVerified: true,
      reviewEvidenceComplete: true,
      protection,
      pullRequest,
      reviews,
      checks,
    };
  } catch {
    // Never reflect upstream body, request headers, token or raw exception.
    throw Error("V3_GITHUB_EVIDENCE_UNVERIFIED");
  }
}
