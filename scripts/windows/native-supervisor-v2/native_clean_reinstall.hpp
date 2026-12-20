#pragma once

namespace kmj::supervisor {
// Internal orchestration only. Not an SCM command, grant verifier or authority.
// A real backend must implement the fixed native removal/reinstall transaction
// under a protected fence. Never bind a fixture backend to the SCM host.
enum class CleanReinstallAdmission {
  exact_dormant_replacement, busy_unchanged, blocked_unchanged, uncertain
};
enum class CleanReinstallStep {
  verified, failed_reconcilable, uncertain
};
enum class CleanReinstallOutcome {
  dormant_reinstalled, dormant_predecessor_restored, deferred, blocked,
  recovery_required
};
enum class NativeDormantTerminal { reinstalled, restored };

class NativeCleanReinstallBackend {
 public:
  virtual ~NativeCleanReinstallBackend() = default;
  // Under one exclusive protected fence: exact enrolled owner, fresh dedicated
  // signed teardown grant, stopped fixed SCM service, zero active jobs, exact
  // signed replacement pair, existing READY ledger and unchanged agent scope.
  // Replacement must preserve the current release and anti-rollback high water.
  virtual CleanReinstallAdmission admit_exact_dormant_replacement() = 0;
  // Independently verify protected backup of predecessor images and SCM config,
  // plus complete offline dependency media. Never export enrollment secrets.
  virtual bool backup_and_verify_predecessor() = 0;
  // Durable separate maintenance intent, bound to the actual ledger digest,
  // single-use owner authorization, exact backup and replacement identities.
  // The normal update journal is immutable throughout this transaction.
  virtual bool consume_grant_and_record_intent() = 0;
  virtual bool verify_original_ledger_unchanged() = 0;
  // Read-only, independently refreshed under the SAME held recovery fence.
  // A busy/blocked return cannot be trusted solely from its initial admission:
  // require exact signed original dormant service identity, stopped state,
  // fixed DACL and matching owner/enrollment, original protected custody,
  // unchanged no-mutation state and the SAME busy/blocked reason. A busy
  // result may have active jobs; do NOT require zero jobs or convert busy to
  // blocked merely to release a fence. A stale, uncertain or newly available
  // state must retain the fence for deliberate reconciliation. This is a
  // contract, not a Windows SCM implementation or a release authority.
  virtual bool verify_unchanged_deferral_fenced(
      CleanReinstallAdmission expected) = 0;
  // Remove only fixed dormant V2 service and its two independently identified
  // images. A DeleteService request or pending deletion is NOT verified absence.
  // A reconcilable failure means the held backup is still usable and the exact
  // host state is independently known. All other failures are uncertain.
  virtual CleanReinstallStep remove_fixed_dormant_installation() = 0;
  // Create-only replacement of the same signed pair, without resetting the
  // update journal or starting SCM. No old agent, project or signer mutation.
  virtual CleanReinstallStep reinstall_exact_dormant_pair() = 0;
  virtual CleanReinstallStep verify_reinstalled_dormant_pair() = 0;
  // Restore only the independently verified predecessor from held backup and
  // read back exact service configuration, DACL, signed images and STOPPED.
  virtual bool restore_and_verify_dormant_predecessor() = 0;
  // Terminal receipt must be durable and bound to the consumed intent.
  // Dormant verification is never an activation or authenticated health claim.
  virtual bool finalize_reinstalled() = 0;
  virtual bool finalize_restored() = 0;
  // Terminal persistence is NOT proof of live dormant SCM/image custody.
  // After the durable terminal write and unchanged original journal readback,
  // independently re-open/read the exact terminal, authenticated original or
  // signed replacement pair, stopped fixed SCM service and its DACL, and
  // admission still closed with zero active/queued jobs. The same recovery
  // fence and protected held state must remain pinned until this passes.
  // A cached pre-terminal observation or altered final status must fail.
  virtual bool verify_terminal_dormant_closed_state(
      NativeDormantTerminal expected) = 0;
  virtual bool release_completed_fence() = 0;
  // Idempotent, no throw: preserve all evidence and prevent a blind retry.
  virtual void retain_recovery_fence() noexcept = 0;
};

inline CleanReinstallOutcome run_native_clean_reinstall(
    NativeCleanReinstallBackend& backend) noexcept {
  using A = CleanReinstallAdmission;
  using S = CleanReinstallStep;
  using O = CleanReinstallOutcome;
  const auto fail = [&]() noexcept {
    backend.retain_recovery_fence();
    return O::recovery_required;
  };
  try {
    const auto admission = backend.admit_exact_dormant_replacement();
    if (admission == A::busy_unchanged || admission == A::blocked_unchanged) {
      // Never clear the exclusive fence from only a cached admission result:
      // compare the protected journal, separately refresh the exact signed
      // dormant SCM/owner and SAME deferral reason, then compare the journal
      // AGAIN under the same fence before releasing it. Failure/exception
      // retains the fence, even when no installer write was attempted.
      if (!backend.verify_original_ledger_unchanged()) return fail();
      if (!backend.verify_unchanged_deferral_fenced(admission)) return fail();
      if (!backend.verify_original_ledger_unchanged()) return fail();
      if (!backend.release_completed_fence()) return fail();
      return admission == A::busy_unchanged ? O::deferred : O::blocked;
    }
    if (admission != A::exact_dormant_replacement) return fail();
    if (!backend.backup_and_verify_predecessor()) return fail();
    if (!backend.verify_original_ledger_unchanged()) return fail();
    if (!backend.consume_grant_and_record_intent()) return fail();
    if (!backend.verify_original_ledger_unchanged()) return fail();

    const auto restore = [&]() {
      if (!backend.restore_and_verify_dormant_predecessor()) return fail();
      if (!backend.verify_original_ledger_unchanged()) return fail();
      if (!backend.finalize_restored()) return fail();
      // A durable receipt is not proof that its writer preserved the ledger.
      // Recheck while the fence is still held; never release on ambiguity.
      if (!backend.verify_original_ledger_unchanged()) return fail();
      if (!backend.verify_terminal_dormant_closed_state(
              NativeDormantTerminal::restored)) return fail();
      if (!backend.release_completed_fence()) return fail();
      return O::dormant_predecessor_restored;
    };
    const auto removed = backend.remove_fixed_dormant_installation();
    if (!backend.verify_original_ledger_unchanged()) return fail();
    if (removed == S::failed_reconcilable) return restore();
    if (removed != S::verified) return fail();

    const auto installed = backend.reinstall_exact_dormant_pair();
    if (!backend.verify_original_ledger_unchanged()) return fail();
    if (installed == S::failed_reconcilable) return restore();
    if (installed != S::verified) return fail();

    const auto observed = backend.verify_reinstalled_dormant_pair();
    if (!backend.verify_original_ledger_unchanged()) return fail();
    if (observed == S::failed_reconcilable) return restore();
    if (observed != S::verified) return fail();
    // Never undo or repeat an ambiguous terminal write. A retained fence is
    // the only safe outcome if the receipt or fence release cannot be proven.
    if (!backend.finalize_reinstalled()) return fail();
    if (!backend.verify_original_ledger_unchanged()) return fail();
    if (!backend.verify_terminal_dormant_closed_state(
            NativeDormantTerminal::reinstalled)) return fail();
    if (!backend.release_completed_fence()) return fail();
    return O::dormant_reinstalled;
  } catch (...) {
    return fail();
  }
}
}  // namespace kmj::supervisor
