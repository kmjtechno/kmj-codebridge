# KMJ Elite Fast Release — one root CLI, reviewed adapters

> [!IMPORTANT]
> **Release routing and current evidence rules:** start at the
> [official KMJ Universal Release guide](RELEASE-START-HERE.md).
> This page describes one component/phase; its source, legacy examples or
> historical host observations do not by themselves establish a new LIVE
> signed release or override the installed owner-controlled V3 authority.

**Status:** Source only until independent GitHub security review, exact-head CI,
immutable SHA verification and explicit owner installation on **KMJ-elite**.
No root installation, signing, release, staging, migrations, activation or
production mutation is implied by source merge.

## Why a universal _interface_, not arbitrary root deployment

`kmj-fast-release` is one fixed command on KMJ-elite. It can operate only on
reviewed, hardcoded project adapters. It **does not** accept a shell command,
repository URL, filesystem path, executable, arbitrary project or branch.

| Project ID                            | Adapter V1                                     | Operations                                            |
| ------------------------------------- | ---------------------------------------------- | ----------------------------------------------------- |
| `main-platform`                       | Existing pinned owner release helper           | `inspect`, `prepare`, `release`, `post-activation`    |
| `codebridge`                          | Existing owner-pinned non-root signer          | `inspect`, `sign` (signs PR for review, **not** LIVE) |
| `cloudos`                             | Not reviewed                                   | Blocked; Google is only for CloudOS testing           |
| `omnidesk`, `calibration`, `cinecore` | No reviewed Windows signing/deployment adapter | Blocked                                               |

Each additional project requires a new reviewed adapter and an independently
approved target-specific release policy. This avoids letting one compromised
root dashboard execute arbitrary projects. The dispatcher does not deploy
Windows binaries directly or substitute unsigned artifacts for signed releases.

## One-time trusted installation — owner, root, on KMJ-elite

1. Review the exact CodeBridge merge SHA and the source of `scripts/production/elite_fast_release.py`,
   `scripts/production/elite_fast_release_install.py` and both regression test files.
2. Download the **installer at the reviewed immutable merge SHA**, verify its
   SHA-256 from that independently reviewed commit, then invoke `--inspect`
   using the same `--reviewed-codebridge-sha`. It downloads **only** the
   hardcoded CodeBridge dispatcher (SHA256 pinned inside the installer) and
   Main Platform owner helper at commit
   `7d8cc8d9e5c5a3d94bcaad520674c1e596730470` (SHA256
   `325b24d32ebcf01b42994276a7beb550ed72c69cb044f8ffab03db6f1e218cec`).
3. Run the verified installer a second time with `--apply --confirm-elite-root-reviewed-adapters-install` after review. It only
   creates exact root-owned protected files at:
   - `/usr/local/libexec/kmj-fast-release/elite_fast_release.py`
   - `/usr/local/libexec/kmj-fast-release/owner-release-main-platform.sh`
   - `/usr/local/libexec/kmj-fast-release/owner-release-main-platform-recovery-v2.sh`
   - `/usr/local/sbin/kmj-fast-release`

   Preexisting untrusted, symlinked, different content or writable paths
   **BLOCK**; no blind overwrite, generic download-execute, service start,
   key handling or configuration mutation.

4. Read the catalogue (no release changes):

   ```bash
   kmj-fast-release --action catalog
   kmj-fast-release --project main-platform --action inspect
   kmj-fast-release --project codebridge --action inspect
   ```

**Important:** This source does not grant an AI assistant arbitrary root
execution. An existing CodeBridge Supervisor cannot install it unless a new
reviewed, privileged fixed-operation capability is separately added and
approved. The owner performs the one-time root installation.

## Main Platform — v2 recovery preparation and separate approval

The November recovery pin is incompatible with the 15 December approved
candidate: the candidate recovery helper now validates storage member types,
restores the storage archive in private scratch, and compares critical
database row counts. Do not remove the old pin or reuse an older recovery
script for this candidate.

The v2 dispatcher retains the original root helper for already-live
post-activation migrations only. Its canonical `prepare` action uses the
separately pinned v2 recovery helper, requires exact current main CI and
matching main/staging-approved refs, checks persistent shared storage and
the live predecessor, verifies all four helper bytes before executing any,
then prepares only the candidate and local recovery witness. It never
writes an approval or claims independent rollback. The combined legacy
`release` action refuses; separate protected approval and activation remain
mandatory.

### Existing Elite installation upgrade (owner only)

After protected merge, full exact CI and **actual signed V3 rollout**, use
the installer from its real immutable current signed release directory.
The installer verifies the pinned signed archive and exact revision while
holding the V3 lock; do not run a downloaded upgrade script. Set
`REV` to the independently verified full signed revision, not a branch name.
Run first without apply:

```bash
SOURCE="$(readlink -f /opt/kmj-codebridge-stable/current)"
python3 -I -B "$SOURCE/scripts/production/elite_fast_release_install.py" \
  --reviewed-codebridge-sha "$REV" --upgrade
```

Only after `FAST_INSTALL=UPGRADE_PLAN_ONLY` and owner review, repeat with
`--apply --confirm-elite-root-reviewed-adapters-install`. Ensure no other
owner prepare operation is in progress. The exact known incumbent dispatcher
is backed up privately; its original helper and wrapper are preserved. The
new helper is installed and synchronized before the atomic dispatcher
replacement. Unknown incumbents or conflicting backup bytes fail closed.
This is an adapter migration, not a deployment or approval.

### Prepare candidate

```bash
kmj-fast-release --project main-platform --action prepare --sha "$SHA" --confirm OWNER_APPROVES_PINNED_FAST_RELEASE
```

`FAST_RELEASE=RECOVERY_PREPARED_NOT_APPROVED` means candidate/recovery
preparation only. Obtain actual protected staging, backup/restore and
rollback receipts through the separate reviewed Main Platform admission
contract before requesting any approval or activation. Do not transplant
an earlier approval or treat local recovery as rollback proof. Retain
uncertain partial candidates for owner reconciliation rather than deleting
or automatically retrying.

After a separately approved, independently verified activation, the
existing post-activation migration path still requires the exact live SHA:

```bash
kmj-fast-release --project main-platform --action post-activation --sha "$SHA" --confirm OWNER_APPROVES_PINNED_FAST_RELEASE
```

## CodeBridge — signed PR, never direct unsigned LIVE

The CodeBridge adapter checks a root-owned immutable signer wrapper and
root-owned Node 24, then drops to the dedicated non-root `kmjsigner` identity.
It first requires `--inspect` to report both
`ELITE_ONEHOST_SIGNER=READY_FOR_OWNER_SIGN` and
`SIGNED_DEPLOY_TIMER=ACTIVE`. If original Ed25519 key custody / protected
29-day owner policy is absent, the operator **fails closed**. It does not
read private key bytes, bypass protected reviews, or install signer artifacts.

```bash
SHA=<approved-40-character-CodeBridge-main-SHA>
kmj-fast-release --project codebridge --action sign --sha "$SHA" --confirm OWNER_APPROVES_PINNED_FAST_RELEASE
```

This creates a signed immutable PR **for independent review**, not a live
CodeBridge release. Only the preexisting root-owned signed auto-release timer
can eventually deploy reviewed signed artifacts and perform guarded rollback.
The existing signed agent-update timer is separate from gateway release.

## Read-only status (no approval needed)

```bash
kmj-fast-release --project main-platform --action status
kmj-fast-release --project codebridge --action status
```

Prints the fixed repository's `main` HEAD, the exact-head CI verdict for every
required workflow (`PASS`, `FAIL`, `PENDING`, `ABSENT`), and what is live:
Main Platform's `platform-<sha12>` pointer and whether it matches `main`; for
CodeBridge the version/sequence printed by the signed stable updater's last log
line (`UNKNOWN_NO_UPDATER_LINE` if none, never guessed). It never reads or
touches the signer, never needs `--confirm` or `--sha`, and changes nothing.
CodeBridge signing stays an owner step on the offline-key PC
(`scripts/RELEASE-CODEBRIDGE.cmd`); the elite `sign` adapter additionally needs
an owner-installed on-host signer and key custody, which this status action does
not require.

## Operator rules and evidence

- Run on **KMJ-elite as root** only. Other hosts/identities are rejected.
- A project is not automatically eligible because its source CI passed.
- If `FAST_RELEASE=BLOCKED:*`, stop. Never retry with modified SHA, URL,
  approval, protected GitHub settings, a new key, or another VPS to bypass.
- `MAIN_PLATFORM_ADAPTER_READY_READ_ONLY`, `SIGNED_PR_REVIEW_REQUIRED_NOT_LIVE`
  and CI success are not production release proof. Verify live pointer,
  nginx/PHP-FPM (or CodeBridge gateway/agent), origin HTTPS, migrations,
  signed sequence and independent rollback/recovery receipts.
- No `git reset/clean`, DNS cutover, offsite backup timer changes, private key
  export, accounts cleanup, or unrelated service mutation.

## Regression checks (local source only)

```bash
python3 -B -m unittest discover -s tests -p 'test_elite_fast_release*.py' -v
```

Each release of the protected dispatcher/installer itself requires a new
reviewed immutable source digest and root-owner pin. Neither file is
self-updating; no dynamic project/adaptor registration or unsafe plugins.
