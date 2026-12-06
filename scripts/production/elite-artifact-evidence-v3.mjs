// Fixed-origin, read-only evidence acquisition for V3. No signer, publisher,
// subprocess, arbitrary URL, repository, branch, or privileged mutation.
import { readJsonLimited } from "../../src/http.js";
import { assessReleaseChecks } from "../release-ci-gate.mjs";
import {
  attestEliteLocalGitAncestry,
  V3_MAX_ANCESTRY_COMMITS,
} from "./elite-artifact-local-ancestry-v3.mjs";

const REPO = "kmjtechno/kmj-codebridge";
const API = "https://api.github.com/repos/" + REPO + "/";
const SHA = /^[a-f0-9]{40}$/;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_AGE = 90000;
const COMPARE_PAGE_SIZE = 100;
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
  async function get(resource, comparePage = false) {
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
    const hasNext = /rel="next"/.test(response.headers.get("link") ?? "");
    requireEvidence(response.ok && response.body && (comparePage || !hasNext));
    const data = await readJsonLimited(response.body, MAX_BYTES);
    const current = now();
    requireEvidence(
      Number.isSafeInteger(current) &&
        current >= started &&
        current - started <= MAX_AGE,
    );
    return comparePage ? { data, hasNext } : data;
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
    // Only the fixed compare endpoint can paginate. Never follow a Link URL.
    // Preserve the existing age/response bounds and require every commit,
    // stable metadata on every page, and exact independent local set equality.
    const comparePath =
      "compare/" +
      previousRevision +
      "..." +
      expectedSha +
      "?per_page=100&page=";
    const first = await get(comparePath + "1", true);
    const total = first.data?.ahead_by;
    requireEvidence(
      Number.isSafeInteger(total) &&
        total > 0 &&
        total <= V3_MAX_ANCESTRY_COMMITS,
    );
    const pageCount = Math.ceil(total / COMPARE_PAGE_SIZE);
    const seen = new Set();
    const expectedCommitShas = [];
    for (let page = 1; page <= pageCount; page++) {
      const { data: ancestry, hasNext } =
        page === 1 ? first : await get(comparePath + page, true);
      requireEvidence(
        ancestry?.status === "ahead" &&
          ancestry.base_commit?.sha === previousRevision &&
          ancestry.merge_base_commit?.sha === previousRevision &&
          ancestry.behind_by === 0 &&
          ancestry.ahead_by === total &&
          ancestry.total_commits === total &&
          Array.isArray(ancestry.commits) &&
          ancestry.commits.length ===
            Math.min(
              COMPARE_PAGE_SIZE,
              total - (page - 1) * COMPARE_PAGE_SIZE,
            ) &&
          hasNext === page < pageCount,
      );
      for (const commit of ancestry.commits) {
        const sha = commit?.sha;
        requireEvidence(
          validSha(sha) && sha !== previousRevision && !seen.has(sha),
        );
        seen.add(sha);
        expectedCommitShas.push(sha);
      }
    }
    requireEvidence(
      seen.size === total && expectedCommitShas.at(-1) === expectedSha,
    );
    // An upstream Git compare is insufficient on its own: the dedicated
    // nonroot signer must independently attest its private bare Git objects.
    requireEvidence(
      (await localAncestry({
        expectedSha,
        previousRevision,
        expectedCommitShas,
      })) === true,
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
