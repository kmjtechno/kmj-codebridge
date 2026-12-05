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
  // A legacy READY row cannot attest a native pair. Require signed retained
  // stage, exact accepted journal history, installed native bytes and ACL.
  const bool verified=lock->observe_installed_active_pair(kTrustedEliteReleasePublicKey);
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
  // Signed files and a validated SCM PID still do NOT prove the actual owner
  // agent is connected, nor that gateway revision/health and recovery fence
  // are authentic. Those independent gates remain CLOSED until wired.
  const NativeCurrentAdmission admission{
      .protected_ready_journal=verified,
      .installed_signed_pair=verified,
      .installed_process_identity=process_identity,
      .authenticated_agent_runtime=false,
      .fixed_gateway_health=false,
      .recovery_fence_clear=false};
  // Read-only failure before any mutation cannot strand first-time owner
  // installation. Refuse CURRENT if even the original lock cannot close.
  if(!lock->release())return Outcome::recovery_required;
  return native_current_is_live(admission)
      ? Outcome::current : Outcome::recovery_required;
}
} // namespace kmj::supervisor
