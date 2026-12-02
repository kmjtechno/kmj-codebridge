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
};

// Requires an independently admitted protected install path. No caller
// controlled service name, process ID, executable launch or SCM mutation.
NativeImageReadback observe_native_supervisor_scm_image(
    std::wstring_view expected_image) noexcept;

// Pure syntactic gate. This is not a security assertion about parent ACL,
// reparse points, signed bytes or the actual installed binary.
bool valid_expected_native_image_path(std::wstring_view path) noexcept;
}  // namespace kmj::supervisor
#endif
