#pragma once
#ifdef _WIN32
#include <array>
#include <cstdint>
#include <span>
#include <string>

namespace kmj::supervisor {
struct NativePairComponent {
  std::array<std::uint8_t, 32> sha256{};
  std::uint64_t bytes = 0;
};
struct ParsedNativePairManifest {
  std::uint64_t sequence = 0;
  std::string revision;
  NativePairComponent runtime_archive;
  NativePairComponent supervisor_exe;
  NativePairComponent owner_control_exe;
};

// Parse exactly the canonical JSON.stringify manifest emitted by the
// existing Elite publisher. Parse success does NOT prove a signature.
bool parse_canonical_native_pair(
    std::span<const std::uint8_t> raw,
    ParsedNativePairManifest& output) noexcept;

class NativeSignedPairVerifier final {
 public:
  // Fixed, review-pinned SPKI fingerprint from the existing JavaScript
  // native-pair verifier. Caller-supplied public keys cannot substitute.
  // A valid signature only proves a native-pair manifest: WITHOUT protected
  // monotonic journal, installed bytes, owner TokenUser and a locked native
  // transaction this method must NEVER mint TrustedNativeInstallAuthority.
  static bool verify(
      std::span<const std::uint8_t> raw,
      std::span<const std::uint8_t, 64> detached_signature,
      std::span<const std::uint8_t, 32> public_key,
      ParsedNativePairManifest& output) noexcept;
};
}  // namespace kmj::supervisor
#endif
