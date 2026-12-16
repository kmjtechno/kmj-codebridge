import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { collectIndependentReviewSource } from "../src/independent-review-source.js";
import { runEnrolledIndependentReview } from "../src/independent-review-execution.js";

const NOW = 1790000000000;
const REPOSITORY = "kmjtechno/kmj-codebridge";
const ORIGIN = "https://api.github.com";
const REPO = "/repos/" + REPOSITORY;
const PR = REPO + "/pulls/1";
const supported =
  process.platform === "linux" &&
  typeof process.getuid === "function" &&
  process.getuid() > 0;

function fixture(t) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "review-integration-")),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repositoryPath = path.join(root, "repo");
  const journalDirectory = path.join(root, "journal");
  fs.mkdirSync(repositoryPath);
  fs.mkdirSync(journalDirectory, { mode: 0o700 });
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-C",
        repositoryPath,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    )
      .toString()
      .trim();
  git("init", "-q");
  fs.mkdirSync(path.join(repositoryPath, "docs"));
  const file = path.join(repositoryPath, "docs", "guide.md");
  fs.writeFileSync(file, "Original text.\n");
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  fs.writeFileSync(file, "Corrected text.\n");
  git("add", ".");
  git("commit", "-qm", "head");
  const head = git("rev-parse", "HEAD");
  const source = collectIndependentReviewSource({
    repositoryPath,
    head,
    base,
    changedFiles: 1,
    allowedPaths: ["docs/guide.md"],
    maxChangedFiles: 1,
    maxInputBytes: 4096,
  });
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const policy = {
    schema: "KMJ_OWNER_DOCS_REVIEW_POLICY_V1",
    policyId: "a".repeat(64),
    repositoryId: 42,
    repository: REPOSITORY,
    baseRef: "main",
    reviewerId: 7,
    reviewerLogin: "review-agent",
    executorId: "b".repeat(64),
    issuedAt: NOW - 1000,
    expiresAt: NOW + 60000,
    allowedPaths: ["docs/guide.md"],
    maxChangedFiles: 1,
    maxPatchBytes: 4096,
    zeroAdditionalCost: true,
    privateSourceCloudTransfer: false,
  };
  const raw = Buffer.from(JSON.stringify(policy));
  const enrollment = {
    raw,
    signature: sign(null, raw, privateKey),
    ownerPublicKey: publicKey,
    enabled: true,
    now: NOW,
  };
  const snapshot = {
    enrollment,
    observation: {
      pr: {
        repositoryId: 42,
        repository: REPOSITORY,
        number: 1,
        state: "open",
        draft: false,
        head,
        base,
        baseRef: "main",
        author: "developer",
        authorId: 8,
        executor: "coding-agent",
        changedFiles: 1,
      },
      evidence: {
        repository: REPOSITORY,
        number: 1,
        complete: true,
        head,
        base,
        mergeBase: source.mergeBase,
        immutableInputDigest: source.inputDigest,
        sourceObjectsVerified: true,
        confidentialRouteVerified: true,
        isolatedVerification: {
          passed: true,
          head,
          inputDigest: source.inputDigest,
        },
        observedAt: NOW,
        branchRulesVerified: true,
        noRequiredOwnerForFiles: true,
        authoringProvenanceComplete: true,
        authoringAccountIds: [8, 9],
      },
      identity: {
        accountId: 7,
        login: "review-agent",
        verified: true,
        enrolled: true,
        repository: REPOSITORY,
        reviewEligible: true,
      },
      execution: {
        executorId: policy.executorId,
        independentlyVerified: true,
        zeroAdditionalCostVerified: true,
        privateSourceCloudTransfer: false,
      },
    },
    reviewConflictsClear: true,
    ci: {
      complete: true,
      head,
      observedAt: NOW,
      required: [{ name: "verify", producerId: 10 }],
      runs: [
        {
          name: "verify",
          producerId: 10,
          head,
          status: "completed",
          conclusion: "success",
        },
      ],
    },
  };
  const user = { id: 7, login: "review-agent", type: "User" };
  const state = { executions: 0, posts: 0, reads: 0, mode: null };
  let review;
  const options = {
    repositoryPath,
    journalDirectory,
    enrollment: () => enrollment,
    credential: () => "fixture_" + "x".repeat(32),
    observe: async () => snapshot,
    execute: async (input) => {
      state.executions++;
      assert.equal(input.inputDigest, source.inputDigest);
      assert.equal(input.files[0].after, "Corrected text.\n");
      return {
        executorId: policy.executorId,
        inputDigest: source.inputDigest,
        authenticatedExecution: true,
        complete: true,
        truncated: state.mode === "truncated",
        zeroAdditionalCostVerified: true,
        privateSourceCloudTransfer: false,
        modelVersion: "synthetic-fixture",
        reviewedFiles: input.files.map((f) => ({
          path: f.path,
          oldBlob: f.oldBlob,
          newBlob: f.newBlob,
        })),
        findings: [],
        verdict: "NO_FINDINGS",
      };
    },
    request: async (url, options) => {
      assert.ok(url.startsWith(ORIGIN + "/"));
      const route = url.slice(ORIGIN.length);
      if (route === "/user") return Response.json(user);
      if (route === REPO)
        return Response.json({
          id: 42,
          full_name: REPOSITORY,
          default_branch: "main",
          archived: false,
          disabled: false,
          permissions: { push: true },
        });
      if (route === REPO + "/collaborators/review-agent/permission")
        return Response.json({ permission: "write", user });
      if (route === PR) {
        if (state.mode === "late-ci")
          snapshot.ci.runs[0].status = "in_progress";
        return Response.json({
          number: 1,
          state: "open",
          draft: false,
          user: { id: 8 },
          head: { sha: head },
          base: { sha: base, ref: "main", repo: { id: 42 } },
        });
      }
      if (route === PR + "/reviews" && options.method === "POST") {
        state.posts++;
        const files = fs.readdirSync(journalDirectory);
        assert.equal(files.filter((f) => f.endsWith(".intent")).length, 1);
        assert.equal(files.filter((f) => f.endsWith(".dispatch")).length, 1);
        const body = JSON.parse(options.body);
        review = {
          id: 12,
          user,
          commit_id: body.commit_id,
          state: "APPROVED",
          pull_request_url: ORIGIN + PR,
          body: body.body,
        };
        if (state.mode === "uncertain") throw Error("lost response");
        return Response.json(review);
      }
      if (route === PR + "/reviews/12") {
        state.reads++;
        return Response.json(review);
      }
      assert.fail("unexpected route");
    },
  };
  return { options, state, snapshot, journalDirectory };
}

test(
  "integrated worker observes pending CI without reserving then reviews once",
  { skip: !supported },
  async (t) => {
    const f = fixture(t);
    f.snapshot.ci.runs[0].status = "in_progress";
    const pending = await runEnrolledIndependentReview(f.options);
    assert.equal(pending.state, "REVIEW_CI_PENDING_OR_FAILED");
    assert.equal(f.state.executions, 1);
    assert.deepEqual(fs.readdirSync(f.journalDirectory), []);
    f.snapshot.ci.runs[0].status = "completed";
    const completed = await runEnrolledIndependentReview(f.options);
    assert.equal(completed.state, "REVIEW_EXACT_READBACK_RECORDED");
    assert.equal(completed.mergeAuthorized, false);
    assert.equal(f.state.posts, 1);
    assert.equal(f.state.reads, 1);
    assert.equal(fs.readdirSync(f.journalDirectory).length, 3);
    const repeat = await runEnrolledIndependentReview(f.options);
    assert.equal(repeat.state, "REVIEW_EXISTING_INTENT_RECONCILE");
    assert.equal(f.state.posts, 1);
  },
);

test(
  "late CI drift and missing isolated proof block before external POST",
  { skip: !supported },
  async (t) => {
    const f = fixture(t);
    f.snapshot.observation.evidence.isolatedVerification.passed = false;
    const missing = await runEnrolledIndependentReview(f.options);
    assert.equal(missing.state, "REVIEW_ADMISSION_OR_EXECUTION_BLOCKED");
    assert.equal(f.state.executions, 0);
    f.snapshot.observation.evidence.isolatedVerification.passed = true;
    f.state.mode = "truncated";
    const truncated = await runEnrolledIndependentReview(f.options);
    assert.equal(truncated.state, "REVIEW_ADMISSION_OR_EXECUTION_BLOCKED");
    f.state.mode = "late-ci";
    const late = await runEnrolledIndependentReview(f.options);
    assert.equal(late.state, "REVIEW_SUBMISSION_UNCERTAIN_RECONCILE");
    assert.equal(f.state.posts, 0);
    assert.equal(fs.readdirSync(f.journalDirectory).length, 1);
  },
);

test(
  "lost approval response is fenced across new worker instances",
  { skip: !supported },
  async (t) => {
    const f = fixture(t);
    f.state.mode = "uncertain";
    const first = await runEnrolledIndependentReview(f.options);
    assert.equal(first.state, "REVIEW_SUBMISSION_UNCERTAIN_RECONCILE");
    assert.equal(f.state.posts, 1);
    assert.equal(fs.readdirSync(f.journalDirectory).length, 2);
    f.state.mode = null;
    const repeat = await runEnrolledIndependentReview(f.options);
    assert.equal(repeat.state, "REVIEW_EXISTING_INTENT_RECONCILE");
    assert.equal(f.state.posts, 1);
  },
);
