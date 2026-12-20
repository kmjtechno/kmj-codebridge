#pragma once
#include "supervisor_core.hpp"

namespace kmj::supervisor {

// Internal orchestration contract. Implementations must use fixed local
// endpoints, verified owner admission, held signed artifacts and the real
// protected journal. This interface is NOT an authorization primitive.
enum class NativePreflight { verified_current, admitted_candidate, busy, blocked };
enum class NativeDrain { drained, busy_unchanged, uncertain };
enum class NativeReservation { durable_pending, rejected, uncertain };
enum class NativeActivation { verified_candidate, failed_reconcilable, uncertain };
enum class NativeTerminal { activated, rolled_back };
enum class NativeNoMutation { current_verified, preflight_busy, drain_busy_unchanged };

class NativeTransactionBackend {
 public:
  virtual ~NativeTransactionBackend() = default;
  // Acquire and keep one exclusive protected transaction fence. Current
  // means the signed installed pair AND authenticated running health match.
  virtual NativePreflight inspect_under_lock() = 0;
  // A no-mutation return is not permission to release the protected fence.
  // Independently re-read the original protected journal and active signed
  // process identity while the same fence is held. For a busy deferral, also
  // prove that admission remained open and the original job state unchanged.
  // A false/ambiguous result retains the fence, never reserves or restarts.
  virtual bool verify_no_mutation_before_release(NativeNoMutation reason) = 0;
  // Close admission and drain without interrupting an active owner job.
  // busy_unchanged means the gate was never closed and nothing changed.
  virtual NativeDrain close_admission_and_drain() = 0;
  // Exact held signed candidate and owner scope; compare READY preimage
  // and reserve the monotonic sequence durably before any activation.
  virtual NativeReservation reserve_exact_candidate() = 0;
  // Includes fixed-path installation and authenticated process identity.
  // A reconcilable failure requires independently known host state, the exact
  // held PENDING reservation, and a verified, restorable predecessor. Unknown
  // process, journal or installation state is uncertain, not rollback authority.
  virtual NativeActivation activate_and_verify_candidate() = 0;
  virtual bool restore_and_verify_predecessor() = 0;
  // Recheck exact active identity, then append/read back one terminal row.
  virtual bool finalize_activated() = 0;
  virtual bool finalize_rolled_back() = 0;
  // After the terminal journal write, obtain a NEW independently authenticated
  // observation of the expected signed active pair/process and the exact
  // durable terminal. Admission must still be closed, with zero running and
  // queued jobs, under the same protected fence. Cached pre-terminal health
  // or a successful journal write alone is never enough to reopen admission.
  virtual bool verify_terminal_closed_state(NativeTerminal expected) = 0;
  // Release only the exact held transaction lock, no stale-lock removal.
  virtual bool release_completed_fence() = 0;
  // Reopen and re-observe the job gate only for independently verified
  // active identity while still holding the transaction lock. On failure
  // the backend must re-fence admission; no new transaction can intervene.
  virtual bool reopen_verified_admission() = 0;
  // Idempotent, noexcept; leave ambiguity fenced, never delete evidence.
  virtual void retain_recovery_fence() noexcept = 0;
};

// Do not bind the SCM host to a mock backend. Production requires an audited
// OS adapter implementing every obligation, not just successful CTest.
inline Outcome run_native_transaction(NativeTransactionBackend& backend) noexcept {
  const auto fail = [&]() noexcept {
    backend.retain_recovery_fence();
    return Outcome::recovery_required;
  };
  try {
    const auto preflight = backend.inspect_under_lock();
    switch (preflight) {
      case NativePreflight::verified_current:
        if (!backend.verify_no_mutation_before_release(
                NativeNoMutation::current_verified)) return fail();
        return backend.release_completed_fence() ? Outcome::current : fail();
      case NativePreflight::busy:
        if (!backend.verify_no_mutation_before_release(
                NativeNoMutation::preflight_busy)) return fail();
        return backend.release_completed_fence() ? Outcome::deferred : fail();
      case NativePreflight::admitted_candidate:
        break;
      default:
        return fail();
    }
    const auto drain = backend.close_admission_and_drain();
    if (drain == NativeDrain::busy_unchanged) {
      if (!backend.verify_no_mutation_before_release(
              NativeNoMutation::drain_busy_unchanged)) return fail();
      return backend.release_completed_fence() ? Outcome::deferred : fail();
    }
    if (drain != NativeDrain::drained) return fail();
    if (backend.reserve_exact_candidate() != NativeReservation::durable_pending)
      return fail();

    const auto activation = backend.activate_and_verify_candidate();
    if (activation == NativeActivation::verified_candidate) {
      // An ambiguous terminal write is not a license to roll back or retry.
      if (!backend.finalize_activated()) return fail();
      if (!backend.verify_terminal_closed_state(NativeTerminal::activated)) return fail();
      if (!backend.reopen_verified_admission()) return fail();
      if (!backend.release_completed_fence()) return fail();
      return Outcome::activated;
    }
    // Do not attempt to restore over unknown host or journal state. This
    // includes an unrecognized result from a defective future backend.
    if (activation != NativeActivation::failed_reconcilable) return fail();
    if (!backend.restore_and_verify_predecessor()) return fail();
    if (!backend.finalize_rolled_back()) return fail();
    if (!backend.verify_terminal_closed_state(NativeTerminal::rolled_back)) return fail();
    if (!backend.reopen_verified_admission()) return fail();
    if (!backend.release_completed_fence()) return fail();
    // The predecessor is healthy, but the consumed sequence is ROLLED_BACK.
    // A separate protected recovery must reconcile before further updates.
    return Outcome::recovery_required;
  } catch (...) {
    return fail();
  }
}
} // namespace kmj::supervisor
