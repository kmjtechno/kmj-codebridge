#pragma once
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <array>
#include <cstddef>
#include <cstdint>

namespace kmj::supervisor {
// Read-only, fixed-root presence and CANONICAL BYTE custody only.
// Not a protected write, signed-grant consumption, exclusive recovery fence,
// owner admission, installed runtime identity, SCM operation or rollback proof.
enum class NativeMaintenanceFileCustody {
  canonical_protected_bytes_only,
  absent_read_only,
  unavailable_or_untrusted
};
struct NativeMaintenanceFileObservation {
  std::array<std::uint8_t, 32> sha256{};
  std::uint64_t bytes = 0;
  std::size_t rows = 0;
  std::uint64_t last_sequence = 0;
  bool pending = false;
};

// Pure metadata guard for unit tests and the actual held file observation.
// No caller root/file selection is exposed by the production entrypoint.
constexpr bool valid_native_maintenance_file_metadata(
    const BY_HANDLE_FILE_INFORMATION& info) noexcept {
  const auto bytes = (static_cast<std::uint64_t>(info.nFileSizeHigh) << 32) |
                     info.nFileSizeLow;
  return info.nNumberOfLinks == 1 && bytes > 0 &&
         bytes <= 1024ull * 1024 &&
         (info.dwFileAttributes &
          (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) == 0;
}

// Opens only the existing %ProgramFiles%\KMJ-CodeBridge-SignedUpdate\
// maintenance-intent.jsonl under the reviewed fixed-root ACL policy.
// No creation, recovery, mutation, response containing raw grant bytes,
// filesystem delete/share-write, or authority elevation occurs.
NativeMaintenanceFileCustody observe_native_maintenance_intent_file_custody(
    NativeMaintenanceFileObservation& output) noexcept;
}  // namespace kmj::supervisor
#endif
