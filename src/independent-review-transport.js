// Separate, owner-enrolled reviewer transport. Never wire this into
// the general gateway or reuse the source author's GitHub credential.
// The protected host must supply the trusted key, credential and a fresh
// authorization callback that independently checks CI, review and journal.
import { createHash } from "node:crypto";
import { readJsonLimited } from "./http.js";
import { verifyOwnerStandingReviewPolicy } from "./owner-standing-review-policy.js";

const ORIGIN = "https://api.github.com";
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const match = (pattern, value) =>
  typeof value === "string" && pattern.exec(value)?.[0] === value;

function need(ok, reason) {
  if (!ok) throw Error(reason);
}

function transactionId(input) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        input.repositoryId,
        input.number,
        input.reviewerId,
        input.commitId,
      ]),
    )
    .digest("hex");
}

function marker(input) {
  return (
    "KMJ independent review transaction " +
    input.transactionId +
    "\nReview output SHA256: " +
    input.outputDigest
  );
}

export function createIndependentReviewTransport({
  enrollment,
  credential,
  authorize,
  request = globalThis.fetch,
} = {}) {
  need(
    typeof enrollment === "function" &&
      typeof credential === "function" &&
      typeof authorize === "function" &&
      typeof request === "function",
    "REVIEW_TRANSPORT_HOST_REQUIRED",
  );

  const attempted = new Set();
  let pinnedCredential;


  function policy() {
    return verifyOwnerStandingReviewPolicy(enrollment());
  }

  async function call(p, route, method = "GET", body) {
    let response;
    try {
      need(policy().digest === p.digest, "REVIEW_TRANSPORT_POLICY_DRIFT");
      const token = credential();
      if (pinnedCredential === undefined) pinnedCredential = token;
      need(
        token === pinnedCredential &&
          typeof token === "string" &&
          token.length >= 20 &&
          token.length <= 256 &&
          match(/^[A-Za-z0-9_]+$/, token),
        "REVIEW_TRANSPORT_CREDENTIAL_REQUIRED",
      );
      response = await request(ORIGIN + route, {
        method,
        redirect: "error",
        cache: "no-store",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: "Bearer " + token,
          "X-GitHub-Api-Version": "2022-11-28",
          ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
        },
        ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(15000),
      });
      need(
        response.status === 200 &&
          response.body &&
          (!response.url || response.url === ORIGIN + route),
        "REVIEW_TRANSPORT_RESPONSE",
      );
      const result = await readJsonLimited(response.body, 256 * 1024);
      need(
        policy().digest === p.digest && credential() === pinnedCredential,
        "REVIEW_TRANSPORT_POLICY_OR_CREDENTIAL_DRIFT",
      );
      return result;
    } catch {
      try {
        if (response?.body && !response.body.locked)
          void response.body.cancel().catch(() => {});
      } catch {}
      throw Error(
        method === "POST"
          ? "REVIEW_TRANSPORT_WRITE_UNCERTAIN"
          : "REVIEW_TRANSPORT_READ_BLOCKED",
      );
    }
  }

  function route(p, number) {
    need(positive(number), "REVIEW_TRANSPORT_PR_NUMBER");
    return "/repos/" + p.repository + "/pulls/" + number;
  }

  async function inspect(p, number) {
    const user = await call(p, "/user");
    need(
      user?.id === p.reviewerId &&
        user?.login === p.reviewerLogin &&
        user?.type === "User",
      "REVIEW_TRANSPORT_IDENTITY",
    );
    const repo = await call(p, "/repos/" + p.repository);
    need(
      repo?.id === p.repositoryId &&
        repo?.full_name === p.repository &&
        repo?.permissions?.push === true &&
        repo?.archived === false &&
        repo?.disabled === false &&
        repo?.default_branch === p.baseRef,
      "REVIEW_TRANSPORT_REPOSITORY",
    );
    const permission = await call(
      p,
      "/repos/" +
        p.repository +
        "/collaborators/" +
        p.reviewerLogin +
        "/permission",
    );
    need(
      ["write", "maintain", "admin"].includes(permission?.permission) &&
        permission?.user?.id === p.reviewerId,
      "REVIEW_TRANSPORT_ELIGIBILITY",
    );
    const pr = await call(p, route(p, number));
    need(
      pr?.number === number &&
        pr?.state === "open" &&
        pr?.draft === false &&
        pr?.base?.repo?.id === p.repositoryId &&
        pr?.base?.ref === p.baseRef &&
        match(SHA, pr?.head?.sha) &&
        match(SHA, pr?.base?.sha) &&
        positive(pr?.user?.id) &&
        pr.user.id !== p.reviewerId,
      "REVIEW_TRANSPORT_PR_SCOPE",
    );
    return {
      repositoryId: p.repositoryId,
      number,
      reviewerId: p.reviewerId,
      head: pr.head.sha,
      base: pr.base.sha,
      authorId: pr.user.id,
      policyDigest: p.digest,
    };
  }

  async function admitted(p, input, observed) {
    need(
      input?.repositoryId === p.repositoryId &&
        input?.reviewerId === p.reviewerId &&
        input?.event === "APPROVE" &&
        match(SHA, input?.commitId) &&
        match(DIGEST, input?.transactionId) &&
        match(DIGEST, input?.outputDigest) &&
        transactionId(input) === input.transactionId &&
        observed.head === input.commitId,
      "REVIEW_TRANSPORT_REQUEST_SCOPE",
    );
    const proof = await authorize({
      ...observed,
      transactionId: input.transactionId,
      outputDigest: input.outputDigest,
    });
    need(
      proof?.authorized === true &&
        proof?.journalReserved === true &&
        proof?.repositoryId === observed.repositoryId &&
        proof?.number === observed.number &&
        proof?.reviewerId === observed.reviewerId &&
        proof?.head === observed.head &&
        proof?.base === observed.base &&
        proof?.policyDigest === p.digest &&
        proof?.transactionId === input.transactionId &&
        proof?.outputDigest === input.outputDigest &&
        policy().digest === p.digest,
      "REVIEW_TRANSPORT_AUTHORITY",
    );
  }

  function receipt(p, input, row) {
    need(
      positive(row?.id) &&
        row?.user?.id === p.reviewerId &&
        row?.user?.login === p.reviewerLogin &&
        row?.commit_id === input.commitId &&
        row?.state === "APPROVED" &&
        row?.pull_request_url === ORIGIN + route(p, input.number) &&
        row?.body === marker(input),
      "REVIEW_TRANSPORT_RECEIPT",
    );
    return {
      reviewId: row.id,
      repositoryId: p.repositoryId,
      number: input.number,
      reviewerId: p.reviewerId,
      commit: input.commitId,
      state: "APPROVED",
    };
  }

  // Bound to one worker transaction. The local set prevents reuse in the
  // same process; durable cross-process fencing belongs to the journal.
  let active = null;
  return {
    async inspect(number) {
      return inspect(policy(), number);
    },
    async submit(input) {
      const p = policy();
      need(active === null, "REVIEW_TRANSPORT_BUSY");
      const immutableInput = structuredClone(input);
      const observed = await inspect(p, immutableInput.number);
      await admitted(p, immutableInput, observed);
      need(
        active === null &&
          attempted.size < 4096 &&
          !attempted.has(immutableInput.transactionId),
        "REVIEW_TRANSPORT_NO_REPLAY",
      );
      attempted.add(immutableInput.transactionId);
      active = { input: immutableInput, policyDigest: p.digest };
      const row = await call(
        p,
        route(p, immutableInput.number) + "/reviews",
        "POST",
        {
          event: "APPROVE",
          commit_id: immutableInput.commitId,
          body: marker(immutableInput),
        },
      );
      const ack = receipt(p, immutableInput, row);
      active.reviewId = ack.reviewId;
      return { reviewId: ack.reviewId };
    },
    async readback(reviewId) {
      const p = policy();
      need(
        active?.reviewId === reviewId &&
          positive(reviewId) &&
          active.policyDigest === p.digest,
        "REVIEW_TRANSPORT_READBACK_SCOPE",
      );
      const input = active.input;
      const row = await call(
        p,
        route(p, input.number) + "/reviews/" + reviewId,
      );
      const result = receipt(p, input, row);
      need(result.reviewId === reviewId, "REVIEW_TRANSPORT_READBACK_ID");
      active = null;
      return result;
    },
  };
}
