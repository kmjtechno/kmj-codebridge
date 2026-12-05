#pragma once
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <array>
#include <cstdint>

namespace kmj::supervisor {
// Only digest and file-instance equality; NOT a signature, release trust,
// owner entitlement, signed install authority or activation permission.
enum class NativeComponentDigestResult {
  bytes_match_only,
  digest_mismatch,
  custody_unavailable,
};

// The caller must already own a protected, synchronous, non-reparse file
// handle opened without FILE_SHARE_WRITE or FILE_SHARE_DELETE. This function
// never opens a caller-selected path, registers SCM or invokes a process.
// Hash equality alone is not proof of Elite-signed release provenance.
NativeComponentDigestResult verify_native_component_sha256(
    HANDLE file,
    const std::array<std::uint8_t, 32>& expected_digest,
    std::uint64_t expected_bytes,
    std::uint64_t max_bytes) noexcept;
}  // namespace kmj::supervisor
#endif
