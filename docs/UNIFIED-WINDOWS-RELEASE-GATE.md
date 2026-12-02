# Unified P520 + Elite Windows release admission (fail-closed)

**One release target.** This file is an engineering acceptance contract, not a live release receipt or evidence of an installed native V2 service.

## Source of truth

- Starting `main`: `ab4c5a6fc07f5b6358e677b5d6052e79488b8577` (#1428, busy-job-safe Windows legacy recovery).
- Latest discovered signed stable manifest: sequence 59, revision `cd9530c2c3e46d8b429a1f3e818c335014d69003`. A signed runtime feed is **not** an installed dual-component native update.
- #1417's `windows-update-recovery-transaction.js` is already on main. #1415's journal+test blobs are on main while its other files conflict with more recent code; do not overwrite them with stale PR versions.
- #1421's older P520-only script is superseded for busy-job safety by #1428's universal script. It is compatibility recovery, not SCM V2.
- #1410's reviewed manual/automatic update contract is included on this integration branch as source documentation. It states that the Windows native activation adapter is not yet installed.

## One-release admission checklist

The following are **requirements**, not claims of completion:

1. **Source integrity**: one exact candidate HEAD, independent review, full exact-head Windows and Ubuntu CI, no unreviewed git reset/clean or partial main cutover.
2. **Signed pair**: Elite signs both immutable native Supervisor and runtime artifacts with pinned key, sequence, SHA-256, size and manifest; Windows only verifies, never signs.
3. **Native service**: real Windows 10 x64 SCM executable + fixed owner-only control installed with trustworthy ACL, process identity verified against the active image, startup/restart proof.
4. **Transaction**: automatic tick and owner manual update share one exclusive lock, trusted feed, protected journal, closed admission, idle job drain, PENDING recovery, anti-replay and exact rollback. Never restart an active calibration job.
5. **Independent health**: authenticated gateway observes P520 CodeBridge and Calibration Studio agents, Studio Supervisor, exact running Supervisor/runtime images and durable rollback; CineCore/OmniDesk unaffected.
6. **Workers**: gate, isolated repair, GitHub CI watcher, draft, and coding workers are configured, started and have honest output receipts. A queued mission or started loop is not successful autonomous engineering.
7. **Entitlement/AI**: legitimate owner plan and bounded resource-aware concurrency; strict verified-free cloud ModelFabric with private-source consent, quota and cooldown. No paid or local LLM fallback.
8. **Final activation**: one owner-authorized Elite signing/release and single P520 guarded activation, rollback proof, health and SHA-bound release receipt. No unsigned script or manually forced updater.

## Observed blockers at creation

- P520 Windows supervisor status: `activeProcessRuntime.verified=false`, `state=unknown`; update support `false`, reason `WINDOWS_UPDATE_NOT_IMPLEMENTED`; restart `false`.
- Calibration Studio Supervisor RPC: `SUPERVISOR_UNAVAILABLE`.
- P520 five worker loops: none started; Elite repair and CI watcher started but not proof of successful operation.
- Windows native activation adapter/SCM installation, signed dual-component candidate and physical P520 acceptance: **not verified**.

**Release decision:** BLOCKED until every relevant item above has an independently verified, SHA-bound receipt. No partial deployment on this branch. Actual release must use the existing owner-authorized Elite signing path; there is no agent-selected signer, arbitrary root shell, or CI bypass.

CodeBridge mission: `a39a276e-7ded-4ec2-a371-49f6a2fd5c23`. Security: zero additional cost, Elite-only signing, no unchecked permission grants, no PC reboot required for development.
