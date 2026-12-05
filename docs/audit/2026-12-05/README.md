# Audit wave 1 — 2026-12-05

Baseline main: `5a42df73b03aabac32dc943053d8e36af7dd1ea2`. This snapshot is immutable; the next wave should diff blob SHAs against the accepted main revision rather than label changed files reviewed.

- `file-coverage.tsv`: 1752 Git blobs, all exact baseline paths and blob identities. 28 focused source/test/document inspections, 1 lockfile metadata inspection, 1723 pending. Focused inspection is not exhaustive line-by-line audit or approval.
- `open-records.tsv`: 151 distinct open records (70 issues and 81 PRs), paginated to an empty page. Candidate roadmap scope is title triage only, not review, assignment, closure or approval.
- Lockfile ca7390bc1d3d1c031dbf47560d3694437b162149: 95 package entries excluding root, 94 not marked dev, all 95 declare integrity and licenses (MIT 85, ISC 7, BSD-3-Clause 2, BSD-2-Clause 1). Metadata only; neither transitive advisory clearance nor complete license compliance. GitHub security-alert endpoints unavailable to the connected reader; actual advisory access and SBOM review remain open.

## Verified changes and findings

**CB-A13 — P1 bounded OAuth introspection cache.** Baseline src/user-access.js stores successful token-hash membership observations indefinitely in an unbounded Map. Token refresh churn grows retained state. Candidate 6964cf1a limits to 256 LRU entries, prunes expired observations and uses a monotonic clock without renewing authorization age on hits. Five isolated Node v22.16.0 tests passed; exact Git blob verification before execution: src/user-access.js b1309d39b1b4c7f72ed76ff5bbd979cc8a8246f8; tests/user-access.test.js 8d5de26053659698ada40569ca3c70ce44d76372; http.js aecbf0a08a401d3f7e36e2c9302014f91b7a6624; errors.js fd2e759df2bf8862483d60857794f5688bd37c75. Hosted full CI, independent approval and installed acceptance remain pending. No real credential or external network was used.

**CB-A14 — P0 stale-agent-lock custody race.** Exact baseline src/agent-lock.js blob 08a402b973eedd22e1a943dca863f50a7171f97e. A synthetic Node v22 fixture deterministically interleaved another owner acquiring the lock after stale proof but before deletion. It reproduced removal of the replacement owner and acquisition by the second caller (diagnostic 1/1, NOT a fix). Production was not touched. The ordinary tests prove sequential stale recovery and release of an already replaced owner, not atomic ownership under competing recovery. Require cross-process serialized custody or fail-closed owner-approved recovery with identity-bound removal, simultaneous startup/recovery tests on Windows and Linux, crash and release races. Do not simply recheck then unlink; this remains a race.

## Current integration

- A03/A04: PR 1515 approved and exact-head CI passed; merged 5a42df73.
- PR 1514 head ec6123b7: new merged-regression-suite head; do not reuse previous review. Check current exact CI.
- PR 1516 head 0bd45f41: first bounded transport recovery, not generic persistent result recovery.
- Elite: 4/4 worktree slots preserved; coding not configured. P520: authenticated read-only supervisor RPC succeeds, signed V2 activation and coding unverified.
- Keep mission 34e9a2d4-c606-43bf-8e45-4a2aa44944ae, reuse existing coverage task. No extra roadmap mission for an evidence-only wave.
