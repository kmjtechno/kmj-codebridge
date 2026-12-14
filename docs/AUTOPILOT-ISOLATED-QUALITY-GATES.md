# KMJ CodeBridge — Isolated autonomous quality gates

**Status:** opt-in development capability; no live Google VPS or Lenovo P720 agent was updated as part of this change.

## Problem solved

Running a configured QA gate directly from a repository requires its working directory to be clean. CloudOS's Google VPS checkout and CodeBridge's P720 checkout contain valuable uncommitted work by parallel agents. A safe quality worker previously rejected **all** such automated gate tasks as `GIT_HEAD_CHANGED_OR_WORKTREE_DIRTY`, even when the exact committed SHA could be independently validated.

## New behavior

Set `autopilotGateWorker.isolatedWorktree` to **true** in the **authorized local CodeBridge agent configuration**, only for an administrator-reviewed writable project already using an allowlisted quality gate:

```json
{
  "autopilotGateWorker": {
    "enabled": true,
    "gates": ["fast"],
    "isolatedWorktree": true
  }
}
```

This is a **project stanza**, not a complete device config, and editing a production agent config requires the normal owner-approved rollout.

On a task `auto-gate:fast:<exact-current-HEAD-SHA>` with the caller's existing **write + execute** permissions and a valid execution entitlement:

1. Check that the specific administrator-configured gate is allowlisted, the task's SHA exactly matches current repository HEAD, runner capacity is available and the worker is explicitly enabled.
2. Reuse CodeBridge's existing, separately stored `WorktreeLanes` manager to prepare **one detached, clean worktree** at that exact SHA. At most four isolated worktrees exist per project. A dirty pre-existing worktree is **never force-cleaned**.
3. Verify detached checkout SHA and cleanliness, then launch the fixed administrator-configured gate within that worktree, with the same job budget, timeout, concurrency, audit and lease protections.
4. Keep the original working tree, Claude changes, untracked files and all unrelated worktrees untouched. Do not auto-delete the isolated lane after the gate; artifacts or failures may need manual review.
5. A failed/non-zero gate remains a WAITING review item and cannot be advertised as PASS. New dependencies or an absent runner fail closed.

Default `isolatedWorktree:false` keeps previous behavior, refusing dirty checkouts. No new general-purpose shell, new tool grant, CI runner, network API, paid AI, model, product deployment, DNS change or production merge was introduced.

## Limits and next real acceptance

- Existing gate commands may assume dependencies available in the _original_ checkout. A newly detached worktree does **not** inherit its node_modules, Python venv, .env or generated artifacts. Add a **scoped trusted staging install and pinned dependency cache** only after independent review. Never silently symlink production secrets or credential stores into a lane.
- `git worktree add` is a filesystem mutation and repository Git metadata operation, restricted to explicit opt-in on an authorized development project. Repo-controlled checkout filters or Git config may execute as part of checkout; review source/repository trust first.
- Source branch/CI proof is not equivalent to the running agent having this revision. Verify the built runtime, active agent revision, offered MCP permissions and actual P720/Google VPS gate jobs after approved install.
- Before enabling unattended QA, check disk headroom. As of earlier Google VPS readings, approx. 12 GiB of free space remained, so avoid creating multiple heavy build worktrees or downloading full dependency trees.
- To test the feature: `node --test tests/autopilot-gate-worker.test.js`, `npm run check`, `npm test`, client/permission tests, then exact-head green CI on Windows and Linux. Finally run a harmless approved `fast` gate from the isolated lane while deliberately leaving the source checkout dirty, and verify the original file bytes remain unchanged.

**Performance objective (unmeasured):** remove manual cleaning/reconciliation of repositories from the approved QA critical path. This optimizes developer throughput and safety, **not** local model tokens/sec or customer HTTP throughput.

## Cached origin/main development lane (opt-in)

Use `worktree_lane_prepare_cached_main` when a Windows/Linux source checkout
contains another engineer's tracked or untracked edits and cannot fast-forward.
First confirm the intended latest `origin/main` full SHA independently via the
authorized GitHub connection. The agent compares it with its **existing local
`refs/remotes/origin/main`** and creates a detached, clean lane only on an exact
match, with a fixed Git argument vector and the existing four-lane quota.
No Git fetch, reset, checkout of shared source, force-clean, merge, token
propagation or production deployment is performed. Missing/stale local remote
tracking refs are a genuine `WORKTREE_GIT_FAILED` /
`WORKTREE_REMOTE_HEAD_MISMATCH` blocker requiring an separately authorized
fetch process. Checkout filters in the approved repository can still run.
This is a development-isolation capability, NOT an autonomous coding worker.

## Existing approved lane reuse when the bounded pool is full (source candidate, 14122026 IST)

The Elite developer pool has eight occupied private lanes and a dirty shared
checkout. Do not clean anyone's checkout, raise slot limits, or silently choose
another worker's lane. A separate **explicit protected owner opt-in** allows
one previously inspected, clean, same-project detached lane to be selected by
its ID for a non-modifying approved `fast_check` QA task:

```json
{
  "autopilotGateWorker": {
    "enabled": true,
    "gates": ["fast_check"],
    "isolatedWorktree": true,
    "existingLaneReuse": {
      "laneIds": ["one-pass-main-bd4b8fa5"],
      "gates": ["fast_check"]
    }
  }
}
```

This is a **project stanza only**, not a full agent config and not a
recommendation to enable that specific occupied lane without owner review.
The administrator must confirm that the lane and pinned command are
non-mutating and not concurrently assigned to another writer. There is no
automatic discovery or selection of reusable lanes. The ordinary task key
`auto-gate:fast_check:FULL_40_CHARACTER_SHA` retains the old source-root
checks; **only** the explicit key
`auto-gate:fast_check:FULL_40_CHARACTER_SHA:APPROVED_LANE_ID` uses reuse.

During the live task the worker checks signed execute entitlement,
administratively approved gate and lane IDs, WorktreeLanes exact repository
identity and read-only registry, pinned detached lane SHA and cleanliness.
No new worktree, Git checkout, fetch, reset, cleanup or slot limit increase
occurs. The root checkout may have independent dirty changes or a different
HEAD, but the selected lane must match the task SHA exactly. An unapproved,
missing, dirty or mismatched lane results in WAITING and not execution.
The worker rechecks the same lane after a successful job before crediting
PASS; concurrent lane changes are REVIEW_REQUIRED, not a false success.

**Additional required gate review (default deny):** The same project must
separately mark the exact non-modifying gate with
`autopilotExistingLaneSafe: true`. Example gate stanza (not a command
recommendation or owner consent):

```json
{
  "gates": {
    "fast_check": {
      "command": "/approved/pinned/prettier",
      "args": ["--check", "src"],
      "timeoutMs": 120000,
      "autopilotExistingLaneSafe": true
    }
  }
}
```

The gate and the lane must _both_ appear in the explicit existing-lane
allowlist, and `isolatedWorktree` must be true. Agent schema validation and
runtime dispatch separately reject missing/false attestations. Ordinary
`execute` rights and `autopilotCodingSafe` do not imply this permission.
A flag reflects administrator review of the **actual installed pinned
command, arguments and all dependencies**; it is not a technical proof that
a program cannot change a file. Never attest formatters in write mode,
package installers, test commands that mutate shared paths, or deploy scripts.

**Limit:** This is not an OS-level exclusive lock on another agent's lane.
Choose a lane only after verifying no parallel writer is using it; a
non-destructive command is an owner-maintained invariant, not guaranteed by
task syntax. Guarded source PR and CI are not live installation. Activation
requires signed reviewed runtime, owner-managed protected agent config,
service-safe restart and actual gate receipt. No paid inference, model
authorization, cloud source transfer or production deployment is granted.
