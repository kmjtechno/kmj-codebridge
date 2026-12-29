# Status freshness and GitHub milestone sync

The repository is the durable development record; the live authorized runtime
is the authority for installed state. Neither a prior AI conversation nor an
old status file establishes current state.

## Start or resume

1. Open the authorized device/project and existing lane using CodeBridge. Read
   `chat_workspace_open` and the revisioned checkpoint. Read
   [Delivery status](STATUS.md) and [Capability Matrix](CAPABILITY-MATRIX.md)
   at the **actual GitHub main SHA**, not a cached file or another chat.
2. Independently query `github_commits` (main), `git_status` (Elite) and
   recent relevant PRs; for deployment work also query fixed Supervisor
   release history and connected runtime revision. Record the observation time
   in IST, full commit SHA, and exact CI head when applicable.
3. Compare these identities. A source checkout may be ahead, behind, dirty,
   or diverged. Never force-push, reset, clean, overwrite worktrees, or copy
   unpublished secrets. If necessary, use the reviewed pinned-main refresh
   route for the origin ref only; isolate new work.
4. Reconcile scoped mission/tasks against evidence; reuse valid PASS results
   for the same immutable revision, scope and evidence boundary. Reverify
   changed inputs or live facts. Do not publish a scoped task percentage as
   whole-product completion.

## At each material development milestone

- Where source work exists, commit only reviewed, scoped changes and push a
  feature branch/PR. Verify exact head and mandatory CI/review before merging.
  Never sync the whole host filesystem or uncommitted owner changes.
- In the same change or a follow-up documentation-only PR, update the two
  status documents with an observed source baseline, live runtime identity,
  new capabilities, evidence type and remaining blockers. Record source-only
  changes as source-only, not deployed. A documentation-only commit need not
  trigger another recursive status commit solely because it changed HEAD.
- Record implementation/test/CI/staging/signed/published/live/rollback
  separately. An advertised catalog, free-model registry entry, or planned
  worker does not establish actual availability, authorization or cost.
- Save a bounded `compact_session_save` checkpoint with expected revision,
  exact next action, PR/commit references and outstanding gates; re-read on CAS
  rejection instead of replacing another chat's handoff.
- Publish only sanitized public-safe summaries. No credentials, signing
  material, private logs, raw receipts, private filesystem locations, customer
  data, or account-scoped identifiers. Keep full restricted evidence in its
  authorized store.

This is an engineering workflow, not an installed sync daemon, automatic
merge permission, or authorization to spend, restart, deploy, sign or bypass
review. Preserve zero-additional-cost, verified-free cloud, Elite-only
production and all existing owner controls. See [Release start here](RELEASE-START-HERE.md).
