# Isolated worktree lanes for KMJ HyperSpeed

Three native, project/device-scoped operations:

- `worktree_lane_status({device,project})` reads the bounded private worktree inventory (4 by default).
- `worktree_lane_prepare({device,project,laneId,expectedHead,approveLocalGitCheckout:true})` creates a real detached checkout at the exact authorized repository HEAD inside private agent state. No arbitrary shell, downloads or remote hosts.
- `worktree_lane_cleanup({device,project,laneId,confirmLaneId,expectedHead})` removes a matching clean, unchanged disposable checkout; changed files or new commits block deletion. Never uses `--force`.

Each operation preserves the existing source worktree, permission/license checks and audit classification (create: GIT_WRITE; cleanup: DESTRUCTIVE). Checkout may invoke trusted repository filters and requires execute entitlement and deliberate operator approval. The default limit is four worktrees per project to bound disk usage. New worktrees **do not create extra licensed concurrent workers**.

The new paths are not automatically granted to a connected AI chat as projects. An owner must explicitly authorize each isolated checkout in the agent's project configuration before file edits, quality gates or autonomous workers can run there. Git worktrees can share repository object metadata, but independent working files avoid direct cross-chat edits. This is actual isolation infrastructure, not a working 24x7 swarm or AI model scheduler.

Next milestones: scoped worktree project grants, policy-bound command profiles, ModelFabric free quota ledger, durable AI worker checkpoints and exact-head gate orchestration. No external paid CI is necessary to run local checks; deployment to running devices remains separate.

## Exact-head Main Platform UI dependency bootstrap (opt-in)

When `main_platform_ui_ci/check` or `build` fails with `vp: not found`, the UI app’s npm lockfile is at `apps/platform/package-lock.json`, not the repository root. Installation is **not** implicit in quality gates. From an authorized, writable `kmj-elite-main-platform / kmj-main-platform` connection, call the existing `run_project_command` operation with `command="main_platform_ui_deps"`, `variant="ci"`, and a unique `requestKey`. Only after its terminal job result is `succeeded`, retry the fixed `main_platform_ui_ci` profile variants `check`, `types` and `build`.

The explicit bootstrap uses the same existing SHA-derived `mainplatform_ci_<12-character HEAD>` private detached Git worktree; it **never** installs into the production/shared checkout. It checks the real committed app package and lockfile for exact `vite-plus@0.3.0`, rejects symlinks and changed worktrees, rechecks the HEAD and lock before executing the queued job, and runs fixed argv `npm --prefix apps/platform ci --ignore-scripts --no-audit --no-fund --prefer-offline`, bounded to 180 seconds. This may download ordinary npm packages when cache is empty; it neither buys services nor invokes npm lifecycle scripts. It is not an arbitrary installer, generic shell, extra concurrent worker, production deploy, or automatic fix for missing PHP `vendor/`.

For an already registered Main Platform lane, both `main_platform_ui_deps` and `main_platform_php_deps` accept the **pair** `laneId` and `expectedHead`. This lets a reviewed cached-main lane receive dependencies without using a stale shared checkout. An unknown lane, mismatched SHA, dirty lane or incomplete pair is rejected, and exact identity and lockfile checks repeat before execution. No new checkout, ref, path or environment is caller-controlled. Without the pair, the original current-HEAD behavior remains.

Installing dependencies is a deliberate requested action; callers should first confirm the package-lock remains trusted and the correct authorized project is selected. Its result is a job receipt, **not** proof that app checks passed. Run checks separately at the same exact checkout HEAD and report their actual results. `WorktreeLanes` defaults to four private lanes per project and never force-cleans dirty or changed lanes.

## Large untracked directories and safe dirty status

The private-lane status and read-only doctor check Git's normal untracked
summary instead of enumerating every child file. Even a single untracked
file or directory keeps the lane **dirty** and blocks cleanup; summarizing
children prevents a large generated tree from exhausting the bounded Git
output buffer. Only the fixed `.kmj-codebridge-build` command-output folder
is excluded as before. The scan does not delete, prune, reset, or change
owner files. Corrupt Git links or registrations still fail closed and require
`worktree_lane_diagnose` on an updated authorized agent. A source-level fix
is not evidence that a stale P520 agent has recovered.

## Dedicated ELITE development capacity (explicit owner opt-in)

The protected agent config may set `"eliteDevExtraWorktrees": true` only
for device `kmj-codebridge-elite` with exactly one writable project,
`kmj-codebridge`. The limit becomes eight in that existing private lane
directory. No other device or project can enroll this option. The tool
dispatcher and all three isolated workers share the same bounded limit.

This preserves the four older worktrees and their ignored/untracked data,
without moving or deleting anything. It is a bounded capacity extension,
not automatic archival, a license upgrade or a new execution slot.
All existing exact-head, dirty-checkout, execute-entitlement and cleanup
guards remain in force. When the eight lanes fill, an owner-approved,
lossless retirement or archival workflow is still necessary.

After the reviewed signed runtime is active, use the protected owner
configuration workflow to opt in, validate the candidate with the active
runtime schema and perform a job-drained activation. Verify the new
limit and independently observed job receipts before claiming readiness.
Do not disable the option while more than four lanes remain; an old
runtime or lower limit refuses over-limit operations rather than deleting
any worktree. This source change does not change a live configuration.

## Dedicated ELITE Main Platform QA capacity (explicit owner opt-in)

The separate protected configuration option
`"eliteMainPlatformExtraWorktrees": true` is restricted to device
`kmj-elite-main-platform` with exactly one writable project,
`kmj-main-platform`. Default capacity remains four. Opt-in allows eight
registered private lanes, using the existing shared hard cap, preserving
all existing ignored and untracked content. It does not grant execution,
increase worker concurrency, alter the shared checkout, or authorize
staging/production activation. The two dedicated options cannot be combined.
The same protected owner configuration, exact signed-runtime validation,
disk-capacity check, job-drained activation and independent receipt
verification apply. Do not opt in when available disk space is insufficient.
