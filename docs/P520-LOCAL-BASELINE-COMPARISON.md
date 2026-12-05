# P520 local baseline comparison — 2026-12-05

## Exact comparison

The original PR base `331508227b73ef60b5653f3f61df690c724f325b`
was checked out in a separate managed worktree, with locked dependencies and
the same Node 26.13.0 / Windows owner context. The existing dirty P520 checkout
was not checked out, reset, cleaned or edited.

| Run                                                    | Tests | Passed | Failed | Skipped | Exit |
| ------------------------------------------------------ | ----: | -----: | -----: | ------: | ---: |
| Original base `33150822`                               | 3,722 |  3,197 |    126 |     399 |    1 |
| PR head `cd33a278`, previously recorded exact-head run | 3,732 |  3,207 |    126 |     399 |    1 |

Comparison keys are the repository-relative test filename plus exact test name,
excluding location line numbers, root path aliases and durations. **All 126
failed identities match. Candidate-only: 0. Baseline-only: 0.** The ten tests
added in `cd33a278` pass. This proves those 126 failed cases reproduce on the
original base; it does not prove every underlying failure cause is understood.

Private local artifacts in the feature worktree:
`.superpowers/p520-baseline/baseline-33150822.log` and
`baseline-vs-cd33a278.json`. The comparison JSON retains every failed identity.
The earlier exact-head log and failed-name inventory remain preserved.
No test was skipped, disabled or rewritten to obtain this match.

## Independently identified portability defect and fix

Windows-managed worktree paths under `C:\Users\…\.codex\worktrees` resolve
to a different physical drive/path. Node ESM canonicalizes `import.meta.url`;
`process.argv[1]` retains the invocation alias. Lexical entrypoint comparisons
therefore silently skip CLI execution, producing exit 0 and no rejection marker.

Five real disposable-alias regressions reproduced that defect before the fix.
The shared `isMainModule` helper compares canonical paths for invocation
detection only. It rejects query/fragment imports, different/missing files and
non-file URLs. It is not release provenance, trusted-path admission or an
authorization check. Existing CLI argument, scope, authentication, signature
and CI validation bodies are unchanged.

Scoped alias-aware callsites:

- `verify-stable-release.mjs`
- `latest-public-signed-release.mjs`
- `windows/connect-homeoffice-calibration.mjs`
- `scan-secrets.js` (same entrypoint-only fix; detection rules unchanged)

Tests prove direct alias invocation still rejects malformed/unapproved input,
while importing each module remains inert. Thirteen new regressions pass on the
local Windows host; the initial eleven also passed in an independent reviewer run.
The scanner addition rejects a synthetic planted credential without echoing it.
Two test cases use explicit canonical invocation of the unchanged standalone
signing verifiers, rather than claiming their direct alias handling was fixed.
The focused existing
release/reconnect tests pass; the separately run Bash syntax case still fails
because the installed WSL launcher has no `/bin/bash`. Do not label that PASS.

Production signing entrypoints/configuration, native launch, enrollment and
live tasks were not changed. Other lexical CLI guards remain outside this
scoped fix and are not silently treated as verified.

The dedicated signing QA correctly rejected an intermediate change to
`release-ci-gate.mjs` because its original bytes are hash-pinned by an existing
installer. That change and the analogous `verify-signed-owner-release.mjs`
entrypoint change were restored to their exact `cd33a278` bytes. No signing
installer pin, dependency inventory, signing configuration or required check was
changed. For these two standalone verifiers, use an explicitly canonical file
path in local QA. Their relative/aliased invocation limitation remains recorded;
the existing full-suite tests are not skipped or rewritten to hide it.

Correction to the earlier local evidence: the old credential-scan exit 0 could
be a no-op under the managed path alias. It was not sufficient execution proof.
After the scanner entrypoint fix, the actual CLI prints that it examined 1,752
tracked files and found no credentials. The earlier hosted CI scanner remains
separate evidence; it ran from an ordinary hosted checkout. No detector or
private-file rule was removed to obtain the new local result.

## Other reproduced local failure classes

- Python-backed tests encounter the WindowsApps `python3.exe` alias and report
  “Python was not found”; an installed `python.exe` is a different command.
  No global PATH or alias setting was changed.
- WSL's `bash.exe` exists, but its `/bin/bash` interpreter is unavailable.
- Several symlink fixture creations fail for this owner context. No privilege,
  Developer Mode or ACL was enabled to force them through.
- The existing native directory-lock fixture fails at creation of its disposable
  Administrators-owned directory with `WIN32_1307`.
- Physical P520 task/binding/offsite prerequisites are absent or mismatched.
  Those tests are not workstation recovery receipts.
- Remaining individual causes are retained in the logs and must not be assumed
  repaired simply because hosted CI passes.

The updated full-suite result and exact new-head hosted CI are recorded in
PR #1505 after completion. A reduced failure count is not complete local
acceptance, and source CI does not restore the installed P520 runtime.

## Read-only worktree failure investigation

The enrolled project checkout's Git HEAD is `39afaf5e…`; the regular agent runs
`4f0a96ce…`. Those are different evidence scopes.

Read-only Git registry and filesystem inspection found:

- Three registered `node-m1-main*` lanes have hidden ordinary `.git` link files
  and readable exact HEADs. Hidden attributes are not missing Git metadata.
- `node-m1-receipt` is an unregistered sibling directory without Git metadata.
  A read-only `git rev-parse` there returns “not a git repository”.
- The installed older scanner enumerates every sibling as a lane and turns that
  failure into `WORKTREE_GIT_FAILED`. Its source lacks the current read-only
  fallback. Newer fallback code already exists in main; it is not installed
  merely because the feature checkout contains it.

Nothing was pruned, removed, renamed or relinked. The receipt directory and
dirty checkout remain intact. No new worktree repair authority is inferred.

See [qualified operator review plan](P520-OPERATOR-REVIEW-PLAN.md) for the
read-only legacy prerequisite evidence, exact HOLD conditions and required
restore-only custody review.
