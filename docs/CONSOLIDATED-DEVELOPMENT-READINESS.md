# Consolidated development readiness and rollout acceptance

This checklist tracks the remaining activation work after signed sequence 51.
An online MCP connection is not full development readiness. The extended
`connection_doctor` reads the authorized agent's actual command catalog,
execution capacity, worker handles and browser runtime, and separates missing
configuration from missing execution evidence.

## One release, independent activation evidence

Use a single reviewed release candidate; do not merge already consolidated PRs
again. Compare each device's reported runtime revision with the independently
verified signed release manifest. A release marker is not a signed manifest
verification. Record the device, project, runtime SHA, sequence, job receipt
and current gate. Keep the prior known-good release and existing enrollment.

| Gap                | Required activation and acceptance                                                                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Elite agent drift  | Verify the root-owned fixed updater, current signed manifest and live process. Reconcile all Elite agents with the approved runtime.                                        |
| Windows Supervisor | Use the approved native service/task enrollment, correlate actual process identity, prove restart and reboot recovery; never install duplicate agents.                      |
| Windows updates    | Wire and prove the signed update transaction with protected journal, idle/drained admission, monotonic sequence, health readback and rollback.                              |
| PowerShell         | Admit fixed PowerShell 7 version profile and reviewed SHA-pinned project scripts in the private agent config. Prove a real exact-head script job, not only a version check. |
| IDE tasks          | Check scoped read/write/execute grants and live catalog. Run exact-head isolated build/test and preserve the shared dirty checkout.                                         |
| Desktop            | Enable approved window inspection and local-only capture. Input automation requires separate explicit target and consent; inspect/capture alone is not desktop control.     |
| Packaging          | Enable the exact-head Studio package profile and verify its ten-suite acceptance, fresh artifact hashes and isolated install/uninstall. Candidate is not signed production. |
| Parallel jobs      | Use the actual signed entitlement and resource limits. Prove two independent jobs without sharing a build tree or interrupting hardware.                                    |
| Coding             | Enable only the approved strict-free cloud route and verify one lease-bound patch, independent gate and durable recovery. A running loop is not successful coding.          |
| Browser QA         | Use scoped ephemeral profiles; authenticated QA needs explicit scoped consent and real acceptance evidence. No cookie export.                                               |
| GitHub             | Verify exact repository read and native write proof; require independent review and exact-head CI before merge.                                                             |
| Release            | Continue the separately reviewed single-approval signed release workflow with immutable source, health and rollback.                                                        |

## P520 Studio profile admission

The existing owner-only
`scripts/windows/ENABLE-CALIBRATION-STUDIO-DEVELOPMENT.ps1`
supports `-EnablePython`, `-EnableHardware`, `-EnablePowerShell7`,
`-EnablePackaging`, `-EnableDesktopUI`, `-EnableDesktopCapture` and
`-EnableSupervisor`. Run its dry-run first under the enrolled Windows identity
with the independently verified compatible runtime. It requires a clean Git
runtime and will reject a signed archive lacking that proof. Do not synthesize
Git metadata, weaken the profile comparison or overwrite protected enrollment.
Signed archive admission needs an independently trusted verifier covering the
runtime and helpers, not a caller-provided self-attestation. Preserve all
existing profiles, state, jobs and calibration evidence.

After guarded admission and idle reconnect, verify the actual catalog:
`studio_pwsh7/version`, `calibration_studio_qt_qa/full`,
`calibration_studio_package/candidate`, `studio_desktop_ui/release`,
`studio_desktop_capture/release` and `studio_hardware/scan`. Physical tests
require an idle rig and explicit consent. The separate pinned PowerShell script
profiles still need administrator-approved script digests. Do not request an
unrestricted administrator terminal.

The new readiness report is read-only. It cannot grant permissions, restart a
service, verify the latest signed manifest, activate a worker, or certify an
actual task. Failed child reads remain unknown; full readiness must be proven
by independent execution receipts. This is deliberately not a production
release or a claim that all activation gaps have been resolved.
