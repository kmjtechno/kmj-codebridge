#pragma once
#ifdef _WIN32
#include <array>
#include <cstdint>
#include <span>

namespace kmj::supervisor {
// Bounded portable Ed25519 cryptographic primitive on Windows 10.
// A valid signature is NOT owner-key admission, not a trusted manifest,
// not an installed executable attestation, and cannot grant SCM authority.
bool verify_ed25519_strict(
    std::span<const std::uint8_t> message,
    std::span<const std::uint8_t, 64> signature,
    std::span<const std::uint8_t, 32> public_key) noexcept;
}  // namespace kmj::supervisor
#endif
