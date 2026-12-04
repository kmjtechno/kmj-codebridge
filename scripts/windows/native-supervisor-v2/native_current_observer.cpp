#include "native_current_observer.hpp"
#include "native_broker_context.hpp"
#include "native_update_directory_lock.hpp"
#include "native_current_health_gate.hpp"
#include "native_trusted_elite_key.hpp"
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
  // Signed file custody alone is NOT a running agent or a verified release.
  // Until the production adapter binds independent service process identity,
  // authenticated owner-session agent/gateway health and the recovery fence,
  // the native SCM host MUST fail closed instead of advertising RUNNING.
  // In particular do not infer health from a READY journal or a staged marker.
  const NativeCurrentAdmission admission{
      .protected_ready_journal=verified,
      .installed_signed_pair=verified,
      .installed_process_identity=false,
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
