# KMJ Engineering Observer — Zero-cost, read-only skill improvement proposals

## Upstream research and attribution

This design is independently implemented for KMJ CodeBridge after reviewing
[Eoghan Henn / rebelytics, Task Observer (“One Skill to Rule Them All”)](https://github.com/rebelytics/one-skill-to-rule-them-all),
v3.7.0, pinned source commit `3463c7c9cd2a2c2745af09c742100ad0b1465a68`.
Upstream is **CC BY 4.0**, not Apache or MIT; attribution matters for
derivative copied materials. No upstream scripts, text blocks, assets or
binaries are bundled in this implementation. The _methodology_ inspires
event logging, recurring-friction review, fail-closed structural guards,
and staged human approval.

## Implemented on this source branch

`src/engineering-observer.js` analyzes at most 32 structured signals in
one memory-only, deterministic pass. It neither reads raw agent logs nor
stores user prompts, credentials, incidents or other project data.

An optional `observations` array on the existing read-only MCP
`skill_recommendations` tool enables the analysis on upgraded agents.
Without this argument, the existing tool's response is unchanged.

Each event has exactly these seven fields:

```json
{
  "eventId": "evt-00000001",
  "project": "kmj-codebridge",
  "sessionId": "chat-00000001",
  "skill": "debugging",
  "kind": "ci_failure",
  "causeCode": "CI_RUNNER_PRESTART",
  "evidence": "REPRODUCED"
}
```

- The tool's already-authorized `device` and `project` gate remains
  authoritative. Embedded event project mismatches fail the entire review.
- `skill` is an existing, known pack; `kind` and `evidence` are
  allowlisted; `causeCode` is bounded machine-safe taxonomy, **not** a
  log excerpt. Extra fields and raw user text fail closed.
- Same event ID and identical payload is an idempotent retry; same ID
  with changed content is a conflict. Recurrence is counted only from
  distinct session IDs with **caller-asserted** evidence.
- At least two distinct sessions with asserted evidence recommend
  `STRUCTURAL_GUARD_REVIEW`; otherwise `EVIDENCE_COLLECTION`. A guard is
  **not written, staged or installed** by this module. Suggestions always
  require actual source review, negative regression tests, exact-head CI
  and a rollback plan.
- Caller assertions do not attest CI, session identity, user approval or
  production safety: `externalEvidenceVerified:false` is mandatory.
- The tool does not route AI models, add GitHub Actions capacity, update
  autonomous workers, change P720 Windows agents, migrate PostgreSQL,
  write any file, send data to an API, or activate any skill.

## Structured skill design and cross-skill review candidates

Reconciles the review-only proposal scope of PR #624 with the current
CodeBridge observer. The existing authorized MCP `skill_recommendations`
response with explicit `observations` includes:

- `newSkillCandidates`: two independently identified sessions with
  caller-asserted evidence of the **actual skill gap** are required for
  `NEW_SKILL_DESIGN_REVIEW`. Non-gap CI/correction signals cannot promote an
  unverified gap merely because their cause code matches.
- `crossCuttingCandidates`: at least two existing skills and two distinct
  sessions with caller-asserted evidence are required for
  `CROSS_SKILL_REVIEW`. A matching cause code does not establish root cause.

Both lists are bounded, deterministically sorted, project-scoped, and
`PROPOSED_NOT_INSTALLED`. They contain no raw prompts or generated
executable rules. Caller-supplied evidence is never external attestation.
Durable storage, actual independent review, signed install and measured
effectiveness remain separate future gates. No network, AI, paid or local
inference is performed here; no UI, new connector or automatic skill
installation is introduced.

## Reliable integration path

1. Preserve CodeBridge authoritative task/CI/agent evidence and current
   skill catalog. Parse only explicit bounded signals into the observer;
   never let a log, PR body, remote webpage or AI-generated text become
   executable instructions.
2. After independent verification, persist redacted events through a
   separately authorized and project-scoped durable store. The pending
   Main Platform PostgreSQL Knowledge Memory PR #443 is **NOT** treated as
   merged, deployed or production-ready. No dependency on that PR here.
3. Plan a review-only Mission Control page with candidate diffs, baselines,
   historical failure counts and per-skill scope; never auto-install skills.
4. Stage signed/hashed skill candidates in isolated branches with validation
   and exact-head Linux + Windows CI; require owner approval before
   enabling. Do not permit one observer to self-approve its own revisions.
5. Benchmark before/after time-to-first-useful-tool, mean/p95 overhead and
   recurrence reduction on equal tasks. No unmeasured "hyperspeed" claim.

## Validation and licensing

Local focused tests:

```sh
node --test tests/engineering-observer.test.js tests/skill-tool.test.js
```

Required project checks: `npm run check`, `npm test`, packaging,
secret scan, Windows/Linux exact-head CI. No additional paid services,
servers, models, credentials or GitHub runners.

This document names upstream to credit the original CC BY 4.0 project.
The KMJ-specific implementation is not claimed to be officially affiliated
with that project, nor to include the original observer's full feature set.
