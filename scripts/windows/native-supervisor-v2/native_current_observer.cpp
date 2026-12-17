#include "native_current_observer.hpp"
#include "native_broker_context.hpp"
#include "native_update_directory_lock.hpp"
#include "native_current_health_gate.hpp"
#include "native_trusted_elite_key.hpp"
#include "native_process_identity.hpp"
#include "native_service_install.hpp"
#include <array>
#include <cstdint>

namespace kmj::supervisor {
Outcome inspect_native_signed_current() noexcept {
  if(!observe_native_broker_context())return Outcome::recovery_required;
  auto lock=NativeUpdateDirectoryLock::acquire();
  if(!lock)return Outcome::recovery_required;
  // A legacy READY row cannot attest a native pair. Read the fixed
  // protected journal under the actual exclusive directory lock, then
  // independently verify the retained signed pair and installed bytes.
  std::string journal_bytes;
  NativeJournalLedgerObservation ledger{};
  const bool protected_ready=lock->read_protected_ready_journal(
      journal_bytes,ledger);
  const bool no_pending=protected_ready && !journal_bytes.empty() &&
      ledger.state==NativeJournalState::ready &&
      ledger.canonical_state_transitions_verified &&
      ledger.records>0 && ledger.active_sequence>0 &&
      ledger.highest_accepted_sequence>=ledger.active_sequence &&
      !ledger.active_revision.empty() &&
      !ledger.active_native_pair_manifest_sha256.empty() &&
      ledger.candidate_sequence==0 && ledger.candidate_revision.empty();
  const bool verified=lock->observe_installed_active_pair(
      kTrustedEliteReleasePublicKey);
  // Before the SCM can announce RUNNING, the *same* native process is in
  // START_PENDING. Check it by both the exact SCM PID/path and the actual
  // LocalSystem + enabled per-service SID token; after startup use RUNNING.
  // Neither observation is gateway/owner-session health or release approval.
  const auto expected=fixed_native_service_image_path();
  const auto pending=observe_native_supervisor_scm_image(
      expected,NativeScmIdentityPurpose::own_start_pending);
  const auto running=observe_native_supervisor_scm_image(
      expected,NativeScmIdentityPurpose::running_only);
  const auto matches_self=[](NativeImageReadback identity) noexcept {
    return identity.state==NativeImageObservation::path_correlated_only &&
           identity.correlated_pid==GetCurrentProcessId() &&
           identity.creation_time!=0;
  };
  const bool process_identity=matches_self(pending) || matches_self(running);
  // No caller-provided boolean can clear an abandoned recovery fence.
  // Successful deletion of this exact held transaction lock is necessary,
  // along with a canonical READY history and independently signed pair.
  // An owner agent and the fixed gateway must STILL authenticate separately.
  const bool lock_released=lock->release();
  if(!lock_released)return Outcome::recovery_required;
  const NativeRecoveryFenceReadback fence{
      .exclusive_lock_acquired=true,
      .protected_ready_readback=protected_ready,
      .canonical_no_pending=no_pending,
      .active_signed_pair_verified=verified,
      .exclusive_lock_released=lock_released};
  const NativeCurrentAdmission admission{
      .protected_ready_journal=protected_ready && no_pending,
      .installed_signed_pair=verified,
      .installed_process_identity=process_identity,
      .authenticated_agent_runtime=false,
      .fixed_gateway_health=false,
      .recovery_fence_clear=native_recovery_fence_cleared(fence)};
  return native_current_is_live(admission)
      ? Outcome::current : Outcome::recovery_required;
}
} // namespace kmj::supervisor
