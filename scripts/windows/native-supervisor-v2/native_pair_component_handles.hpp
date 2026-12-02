#pragma once
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include "native_signed_pair_verifier.hpp"

namespace kmj::supervisor {
// Read-only byte identity for ALL THREE components in one signed manifest.
// The exact manifest must have been admitted by NativeSignedPairVerifier.
// Neither that signature nor these bytes alone grants install permission.
struct NativePairOpenHandles {
  HANDLE runtime_archive = INVALID_HANDLE_VALUE;
  HANDLE supervisor_exe = INVALID_HANDLE_VALUE;
  HANDLE owner_control_exe = INVALID_HANDLE_VALUE;
};
enum class NativePairBytesObservation {
  bytes_match_only,
  digest_or_size_mismatch,
  custody_unavailable,
};

// No file paths, service names, process launches, privileged operations,
// writes or installer authority. Each handle must have been opened by the
// trusted owner-local caller with no write/delete sharing. This routine
// rejects aliases, hardlinks, reparse points, missing files and changes
// observed during the combined multi-component check, but it cannot infer
// the caller's original CreateFileW sharing flags or source-file DACL.
NativePairBytesObservation observe_native_pair_open_handles(
    const ParsedNativePairManifest& manifest,
    NativePairOpenHandles handles) noexcept;
}  // namespace kmj::supervisor
#endif
