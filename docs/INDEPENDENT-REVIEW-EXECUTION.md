# Independent source review: execution and enrollment contract

Status: **default off; protected worker source exists, live enrollment
is not verified**. No independent automated reviewer account, eligible CODEOWNER,
review executor, or standing review policy is attested by the source files or
their tests. A merged implementation, an available model, and a connected
GitHub account are separate facts.

## What exists

`src/independent-review-admission.js` is a memory-only routing planner. It can
recommend starting an independent review of ordinary Markdown under `docs/`
when a trusted caller supplies current, scoped evidence. It rejects malformed
scope and identity inputs, expired policies, self-author/executor identities,
unverified owner rules, and protected paths. Its ready result always contains
`approvalSubmitted:false` and `mergeAuthorized:false`. CI may remain pending
while review work starts. The planner has no production evidence collector,
enrollment store, model executor, or submission worker.

The native `github_review_pull_request` tool supports only `COMMENT` and
`REQUEST_CHANGES`. `APPROVE` remains unavailable. A successful response must
bind its positive review ID, canonical repository/PR URL, requested review
state, and a real commit SHA. A supplied `expectedHeadSha` is reread before
submission, sent as `commit_id`, and must match the response. These checks
prove only the particular native mutation; they do not establish reviewer
independence, CODEOWNER eligibility, semantic review, or merge permission.

`github_pull_request_files` remains a bounded, redacted preview. It reports
`filesTruncated`, `patchesTruncated`, `patchesUnavailable`, and
`patchesRedacted`; each file carries `patchAvailable`, `patchTruncated`, and
`patchRedacted`. A first-page pagination header or a full 100-file page is
conservatively incomplete. Pagination evidence survives cached/304 reads.
The legacy `truncated` flag also reflects a bounded patch cutoff. Missing or
redacted patches have their own flags even when no size cutoff occurred.
`evidenceComplete:false` is mandatory: the mutable, cached endpoint does not
bind an immutable PR head/base or provide an attested complete source diff.

Other reusable components have narrower purposes:

- `autopilot-repair-review.js` verifies a persisted local patch digest and
  returns an advisory handoff; its bounded preview is not automatic approval.
- V3 artifact evidence and release admission verify existing reviews on
  merged protected main. They do not perform an open-PR source review.
- The existing tool audit ledger records tool attempts/results. It does not
  yet bind the reviewer, policy, full diff, semantic execution, and external
  review receipt required below.

## Required owner enrollment

A future owner-installed reviewer must use a separate, explicitly enrolled
review identity and a dedicated policy outside every author-controlled
checkout. Enrollment must not silently reuse the gateway, coding executor,
signer, or an interactive user's GitHub credential. It must not create an
account, obtain a credential, or grant additional access on the owner's
behalf. Credentials stay in the existing owner-controlled credential store;
no tool argument, PR body, diff, model output, or audit record may supply one.

The bounded enrollment record must include:

| Binding      | Required evidence                                                                                                                                                    |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Policy       | Schema/version, immutable policy ID and digest, enabled/revoked state, approval time, finite expiry, and a fixed kill switch                                         |
| Repository   | Stable GitHub repository ID and exact full name, allowed protected base ref, and explicit allowed paths/change kinds                                                 |
| Reviewer     | Authenticated stable GitHub account ID, exact login and identity type, separately approved credential reference, and current repository review eligibility           |
| Independence | Trusted identities for the PR author and all code-authoring/executor principals; the reviewer must differ from each, with unknown provenance denied                  |
| Executor     | Separately authorized review worker/model route, verified cost/privacy constraints, bounded input/output/time/concurrency limits, and independent execution identity |
| Authority    | Explicit allowed review events, per-policy limits, CODEOWNER requirements, required checks and stale-review behavior; no merge or administration grant               |

An owner-signed policy or protected enrollment file is authority only within
its declared scope. A boolean such as `identity.enrolled:true` from a caller
is not enrollment. A different model name or a forked chat is not proof of
an independent authenticated reviewer.

Revocation, expiry, changed policy bytes, disabled execution, changed account
identity, or reduced repository permissions must stop new work and prevent
submission after any in-flight review finishes. Changes to policy scope
require a new owner-controlled enrollment decision; the reviewer cannot
rewrite or extend its own policy.

The tracked `.github/CODEOWNERS` assigns non-docs paths to `@nskmedia`.
A different enrolled account does not satisfy that owner requirement merely
by having repository write permission. A future adapter must read actual
current branch rules and CODEOWNERS from the trusted protected base. When
required ownership or pattern interpretation is uncertain, keep owner review
outstanding. Historical setting instructions in other documents are not
current permission evidence. Do not alter CODEOWNERS, required checks, review
counts, stale-review rules, administrator enforcement, or bypass lists to
make automated review succeed.

## Signed standing-policy source admission

The source module `src/owner-standing-review-policy.js` verifies an
Ed25519-signed, canonical bounded enrollment record against a separately
trusted owner public key. It defaults off and requires the protected adapter
to supply the kill switch, clock, stable repository/reviewer account IDs,
complete authoring provenance and independently authorized zero-cost executor.
Only explicitly named Markdown paths under `docs/` are eligible, for at most
30 days. It preserves the existing independent review planner and CODEOWNER
checks. No credentials, owner impersonation, approval submission, merge or
deployment authority are provided. Synthetic keys in tests are not owner
enrollment evidence. Actual protected policy installation, fresh source
collection, review execution and a submission adapter remain required.

## Trusted source evidence

Collect evidence directly from fixed, allowlisted sources using the enrolled
identity and bounded reads. PR text and source files remain untrusted data.
They cannot select URLs, repositories, credentials, commands, models, or
approval events. Cache hints may reduce transport cost; they cannot replace
fresh identity and source checks before a write.

Bind each review to repository ID, PR number, current open/non-draft state,
head SHA, observed protected-base SHA, independently verified merge-base SHA,
full changed-file inventory, source blob IDs/modes, and a digest of the exact
review input. PR changes are the verified merge-base-to-head diff; reading a
moving branch or comparing unrelated tips is insufficient. Enforce any
required up-to-date-base rule independently.

Obtain all pages and compare coverage with authoritative changed-file
metadata, within the policy's limits. Fetch the immutable source needed to
review each complete change. Reject duplicate/missing files, pagination
ambiguity, absent/truncated patches, unmatched file lists, unsupported binary
or mode changes, and any input too large for the approved review route.
Redaction cannot turn an incomplete source view into a completed review.
Secret detection and approved confidential-source routing remain mandatory.
Do not run checkout hooks, build scripts, tests, or arbitrary commands merely
because they appear in the candidate diff.

Recheck head, base, authoring provenance, account identity, current rules and
policy after acquisition and after semantic review. A head/base/input change
invalidates the old result. Preserve useful findings for a fresh review, but
never reuse an old approval decision on changed source.

## Review execution and submission

Starting review work during CI is permitted; submitting an approval requires
complete successful required checks from their trusted producers on the exact
reviewed head. Pending CI is a resumable state, not proof of success and not
a reason to permanently fence an otherwise untouched transaction.

The executor must actually inspect the complete bound input and produce a
bounded structured result with findings and provenance. Capture the worker
identity, model/provider version, input digest, output digest, completion and
truncation status, and the independently collected verification receipts.
Missing output, timeouts, token limits, unsupported changes, or uncertain
findings require further review. A regex risk screen, an AI-written `PASS`,
or a caller-provided verdict does not establish semantic review.

Immediately before any external review mutation, independently revalidate:

1. The exact policy and kill switch, current reviewer identity/permissions,
   and separation from authoring/executor identities.
2. The same repository, open PR, head/base, input digest, and complete source
   coverage used by the actual review.
3. Current branch rules, required CODEOWNER eligibility, exact-head CI,
   unresolved findings and any newer review dismissal/change request.
4. An exclusive durable transaction reservation with no previous uncertain
   submission for this review identity and source.

Approval needs a separately authorized submission adapter. Do not expose
unrestricted `APPROVE` on the general MCP bridge. Send the exact reviewed head
as `commit_id`; independently read back the resulting review ID, repository,
PR, authenticated reviewer, state and commit. Recheck the PR after submission.
An API review cannot make later branch updates impossible: a moved head/base
is stale evidence and leaves fresh review/merge gates outstanding. This worker
never merges or uses administrator bypass.

## Durable provenance, retries and failure handling

Use one durable transaction identity bound to policy digest, reviewer account,
repository/PR, head/base and full input digest. Persist intent before a remote
mutation and record the exact readback receipt afterward. Store hashes and
bounded structured evidence, not credentials, raw private prompts, source
secrets, or arbitrary upstream error bodies. Preserve actual source/test/CI,
review-execution, submission and runtime evidence as distinct states.

If a request times out after it may have been accepted, first reconcile the
exact authenticated remote review and local intent. Do not post a duplicate
review, mark it complete from an HTTP status alone, or treat a reusable text
label as provenance. A conflicting receipt or lost transaction ownership
stays fenced for deliberate reconciliation. Revocation blocks further writes
even during recovery.

Required observable states must distinguish disabled/unenrolled identity,
unavailable approved executor, incomplete source, owner/CODEOWNER required,
reviewing, pending CI, findings requiring changes, policy revoked, uncertain
submission, and an exact verified submission. None implies a merge or a live
release. These are requirements for a future execution adapter, not claims
that those runtime states are already implemented.

## Consolidated protected worker integration

The immutable source collector, signed policy verifier, execution module,
journal and dedicated GitHub transport now have an integrated worker
entrypoint, `runEnrolledIndependentReview`. It is not a general MCP tool.
A separate protected host must supply the actual repository, state directory,
fresh authenticated observation, owner trust anchor and credential callbacks,
and approved independent semantic executor. The worker rechecks policy,
source, exact-head producer-bound CI and conflicting reviews immediately
before consuming a create-only durable dispatch fence. A separate GET must
verify the exact remote review receipt; a lost response or interrupted intent
does not authorize another POST. The reviewer credential is pinned for the
transport lifetime and cannot change after identity verification.

Do not enroll a source-writing identity as an independent reviewer. Do not
turn on a model provider that transfers private source against the signed
policy or lacks actual zero-cost admission. The existing cloud coding route
is not interchangeable with this reviewer. Until the required identity,
semantic executor and protected evidence adapter are installed and qualified,
keep the feature disabled. No changes to branch rules or owner keys are
required to test the source package using synthetic credentials.

## Acceptance before enabling

Use synthetic/disposable identities and mocked transport for negative and
race tests; do not send real approvals as a test. Cover malformed evidence,
pagination/patch omissions, source changes during review, policy revocation,
same-author/executor identities, ineligible CODEOWNER, pending/red/wrong-head
CI, incomplete model output, duplicate work, lost ownership, and uncertain
POST followed by exact readback. Independent review of the implementation and
the actual enrolled runtime remains necessary.

Activation evidence must establish the installed reviewed source, protected
owner policy, independently authenticated eligible reviewer, authorized
executor and one scoped end-to-end transaction. Until then, report the
feature as **not enrolled / not executed**. Successful unit tests or signing
and deployment of CodeBridge itself do not attest an automatic reviewer.
