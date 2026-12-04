#include "native_current_observer.hpp"
#include "native_broker_context.hpp"
#include "native_update_directory_lock.hpp"
#include "native_current_health_gate.hpp"
#include <array>
#include <cstdint>

namespace kmj::supervisor {
namespace {
// Public Ed25519 key from the existing owner-attested root public evidence.
// The native verifier independently requires its pinned SPKI SHA256, so
// changing these bytes cannot replace the release signing authority.
constexpr std::array<std::uint8_t,32> kOwnerPublicKey{
    0xe4,0xa6,0xe5,0xcc,0xa2,0xd8,0xbc,0x71,
    0x35,0x17,0x02,0x47,0x38,0x22,0x13,0xb6,
    0x7e,0x01,0x4c,0x78,0xf2,0xf1,0x00,0x03,
    0x48,0x62,0x94,0xff,0xd1,0xc7,0xfb,0xb1};
}
Outcome inspect_native_signed_current() noexcept {
  if(!observe_native_broker_context())return Outcome::recovery_required;
  auto lock=NativeUpdateDirectoryLock::acquire();
  if(!lock)return Outcome::recovery_required;
  // A legacy READY row cannot attest a native pair. Require signed retained
  // stage, exact accepted journal history, installed native bytes and ACL.
  const bool verified=lock->observe_installed_active_pair(kOwnerPublicKey);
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
