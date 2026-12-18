# KMJ-elite V1 Main Platform recovery-pin upgrade (source-only)

**State:** proposed security-sensitive owner-only upgrade. A protected PR merge
and independent review do not install anything. Never copy a pin into the live
dispatcher manually. Never run a deployment from this document.

## Independently reproduced cause

The installed `kmj-fast-release --action catalog` exposes V1, not V2. V1's
root-pinned Main Platform helper (commit `7d8cc8d9e5c5a3d94bcaad520674c1e596730470`)
has `PIN_RECOVERY=d3f977dbd68bd986e888c720c2bcc49e1c02e884878bfc4e4c0903f53bdf3212`.
For candidate `4df7a16509d1a5107fb23cd47d95b48a18bfebd1`,
`prepare-main-platform-local-recovery-exact.sh` has SHA-256
`03b5a744005e9c2bbe27052f355a122002bda3ad2d9ba7c67b52a37f1574d006`.
V1 downloads this file, checks the old pin and exits before staging. The V1
dispatcher intentionally maps the nonzero helper exit to
`PINNED_OPERATOR_REFUSED_OR_FAILED`. This is a source-predicted failure; the
root helper's exact private output has not been independently read.

The other three V1 helper pins at candidate `4df7a165` match.

## Scope of this source proposal

`elite_fast_release_v1_recovery_fixed.py` is a reviewed V1 variant whose
only policy change is using the newer, separately SHA-pinned owner helper
(`0e36c257575fc2d747fea12ae3418b8752d5637895c891811c04caedf1b8f129`).
The helper itself already carries the corrected recovery SHA pin and existing
backup/rollback checks. The existing V1 and signer stay untouched until an
independently reviewed root upgrade.

`owner_upgrade_v1_recovery_pin_20261218.py` requires:

- KMJ-elite root identity, independently reviewed CodeBridge merge at the exact
  **current protected main** SHA, and pinned downloaded source contents.
- Exact installed V1 dispatcher SHA-256
  `0075d5b2a14036f4225eb6326abbd103e9696dec7f377c1f7f2ac383d0f78b0f`
  and existing helper SHA-256
  `325b24d32ebcf01b42994276a7beb550ed72c69cb044f8ffab03db6f1e218cec`.
- Exact new dispatcher SHA-256
  `59ceb1ce258864f7ea2115af6867b283a8b22eff08af2b4f0d06bca785eefecd`.
- Root-owned trusted non-symlink directories/files, an idle existing production
  release lock, original-byte private backups and explicit owner approval.
- Helper-first, dispatcher-second atomic file replacements; the intermediate
  state is deliberately fail-closed. The previously created, verified 0600
  backups permit bounded recovery after interruption. Unknown partial states
  block for owner review. Fixed post-upgrade Supervisor-independent read-only
  Main Platform `inspect` must PASS.

It cannot write a protected release approval, migrate, deploy, change a live
pointer, sign, alter production data, or delete an old prepare journal. It
retains all other V1 policy and signer checks. If exact predecessors do not
match, **do not** downgrade, rewrite bytes, or use another version to bypass.

## Owner-controlled installation (AFTER protected independent review)

This requires a separate root operator action, never a chat-command fallback.
Use a private owner-reviewed file obtained from an immutable **merged**
CodeBridge commit, with its SHA-256 verified out-of-band against that reviewed
commit. Do not execute raw GitHub URLs or an unreviewed PR.

1. Run the downloaded `owner_upgrade_v1_recovery_pin_20261218.py` **without**
   `--apply`, passing `--reviewed-codebridge-sha` equal to the reviewed
   current protected CodeBridge main SHA. Require `V1_RECOVERY_PIN_PREFLIGHT=READY`.
2. If the inspected installation matches exact trusted predecessors, the
   owner can separately run with `--apply` and
   `--confirm-owner-reviewed-v1-recovery-pin-upgrade`. Require
   `V1_RECOVERY_PIN_UPGRADE=PASS_INSPECT_ONLY` and recheck the installed
   SHA-256 pair and read-only `kmj-fast-release --project main-platform
   --action inspect`.
3. **Do not** immediately replay a previously failed prepare or use this
   upgrade as a release approval. First reconcile the independent historic V2
   journal and protected admission under the currently installed owner policy,
   then recheck current main, staging-approved, latest exact-head CI,
   independent review, backups, real restore, public receipts and release
   lock. Only a separately approved, ready-to-activate release can cut over.

Important: previous `universal-prepare-724fd3dd...` journal ended in
`backup:STARTED`. This source-only V1 pin upgrade **does not** resolve that
historical V2 transaction and must not be used to bypass its signed
reconciliation authority. Two other historical journals reported
`PREPARED_NOT_ADMITTED`, which is not LIVE approval.

## Test and review requirements

Run `python3 -B -m unittest tests.test_owner_upgrade_v1_recovery_pin_20261218 -v`
and the existing V1 fast-release tests against the exact PR head. Require
independent security review, owner signer, all repository protected CI and
a separately verified owner root installation receipt. Preserve all previous
known-good files; no unreviewed fallback to legacy V1/V2 or direct helper.
