#pragma once
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <string_view>

namespace kmj::supervisor {
// A read-only SCM/OS process path observation, NOT a signed native pair
// receipt. In particular path_correlated does not establish the executing
// binary's immutable file ID, publisher signature, update/rollback health or
// permission to perform an installation.
enum class NativeImageObservation {
  invalid_expected_path,
  unavailable,
  not_running,
  process_unavailable,
  path_mismatch,
  path_correlated_only,
};
struct NativeImageReadback {
  NativeImageObservation state = NativeImageObservation::unavailable;
  DWORD correlated_pid = 0;
  ULONGLONG creation_time = 0;
};

// SCM runs this native broker as LocalSystem with the independently
// configured per-service SID in TokenGroups, not as an NT SERVICE TokenUser.
// This predicate is necessary but never sufficient for signed LIVE health.
constexpr bool native_local_system_service_token_gate(
    bool local_system_user, bool exact_service_group_enabled,
    bool session_zero, bool live_process) noexcept {
  return local_system_user && exact_service_group_enabled &&
         session_zero && live_process;
}

// Startup is not RUNNING. A service must attest its own process identity
// while SCM reports START_PENDING, before it can report RUNNING. This
// exception is for the fixed native broker's own process ONLY and cannot
// authorize owner-control updates or independent LIVE health.
enum class NativeScmIdentityPurpose { running_only, own_start_pending };

constexpr bool native_scm_identity_state_gate(
    DWORD state, DWORD reported_pid, DWORD self_pid,
    NativeScmIdentityPurpose purpose) noexcept {
  if (reported_pid <= 4) return false;
  if (purpose == NativeScmIdentityPurpose::running_only)
    return state == SERVICE_RUNNING;
  if (purpose == NativeScmIdentityPurpose::own_start_pending)
    return state == SERVICE_START_PENDING && self_pid > 4 &&
           reported_pid == self_pid;
  return false;  // Unknown purposes never relax the RUNNING-only gate.
}

// Read-only prerequisite for sending the fixed owner SCM manual-update
// control. An SCM RUNNING state alone is not an image identity proof.
// This pure gate cannot attest release signatures, immutable image bytes,
// the owner account or rollback; the service must enforce those independently.
constexpr bool native_scm_update_path_gate(
    DWORD scm_state, DWORD scm_pid, NativeImageReadback observation) noexcept {
  return scm_state == SERVICE_RUNNING && scm_pid > 4 &&
         observation.state == NativeImageObservation::path_correlated_only &&
         observation.correlated_pid == scm_pid &&
         observation.creation_time != 0;
}

// Detect PID reuse between independent SCM readbacks. Both observations
// must identify the same live process instance, not merely the same path.
constexpr bool same_native_scm_instance(
    NativeImageReadback first, NativeImageReadback second) noexcept {
  return first.state==NativeImageObservation::path_correlated_only &&
      second.state==NativeImageObservation::path_correlated_only &&
      first.correlated_pid>4 && first.correlated_pid==second.correlated_pid &&
      first.creation_time!=0 && first.creation_time==second.creation_time;
}

// Requires an independently admitted protected install path. No caller
// controlled service name, process ID, executable launch or SCM mutation.
NativeImageReadback observe_native_supervisor_scm_image(
    std::wstring_view expected_image,
    NativeScmIdentityPurpose purpose =
        NativeScmIdentityPurpose::running_only) noexcept;

// Pure syntactic gate. This is not a security assertion about parent ACL,
// reparse points, signed bytes or the actual installed binary.
bool valid_expected_native_image_path(std::wstring_view path) noexcept;
}  // namespace kmj::supervisor
#endif
