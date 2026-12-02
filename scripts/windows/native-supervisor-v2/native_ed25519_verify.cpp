#include "native_ed25519_verify.hpp"
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <bcrypt.h>
#include <algorithm>
#include <array>
#include <cstring>
#include <vector>
extern "C" {
#include "third_party/tweetnacl.h"
}

// Upstream TweetNaCl contains key-generation functions, though this project
// calls ONLY crypto_sign_open. Provide a fail-closed system CSPRNG so those
// symbols can never resolve to a weak or deterministic placeholder.
extern "C" void randombytes(unsigned char* bytes, unsigned long long length) {
  while (length) {
    const auto chunk = static_cast<ULONG>(
        std::min<unsigned long long>(length, 65536));
    if (!bytes || !BCRYPT_SUCCESS(BCryptGenRandom(
        nullptr, bytes, chunk, BCRYPT_USE_SYSTEM_PREFERRED_RNG)))
      TerminateProcess(GetCurrentProcess(), ERROR_GEN_FAILURE);
    bytes += chunk;
    length -= chunk;
  }
}

namespace kmj::supervisor {
namespace {
constexpr std::array<std::uint8_t, 32> kScalarOrder = {
    0xed,0xd3,0xf5,0x5c,0x1a,0x63,0x12,0x58,
    0xd6,0x9c,0xf7,0xa2,0xde,0xf9,0xde,0x14,
    0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,
    0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x10};
bool canonical_scalar(std::span<const std::uint8_t, 32> s) noexcept {
  // Ed25519 requires S < L (RFC 8032); original TweetNaCl's crypto_sign_open
  // alone does not reject every malleable S >= L.
  for (int i = 31; i >= 0; --i) {
    const auto index = static_cast<std::size_t>(i);
    if (s[index] < kScalarOrder[index]) return true;
    if (s[index] > kScalarOrder[index]) return false;
  }
  return false;
}
bool canonical_point(std::span<const std::uint8_t, 32> point) noexcept {
  // Compressed y-coordinate must be < p=2^255-19. Sign bit is not y.
  constexpr std::array<std::uint8_t, 32> p{
      0xed,0xff,0xff,0xff,0xff,0xff,0xff,0xff,
      0xff,0xff,0xff,0xff,0xff,0xff,0xff,0xff,
      0xff,0xff,0xff,0xff,0xff,0xff,0xff,0xff,
      0xff,0xff,0xff,0xff,0xff,0xff,0xff,0x7f};
  for (int i = 31; i >= 0; --i) {
    const auto idx = static_cast<std::size_t>(i);
    const auto value = static_cast<std::uint8_t>(
        idx == 31 ? (point[idx] & 0x7fu) : point[idx]);
    if (value < p[idx]) return true;
    if (value > p[idx]) return false;
  }
  return false;
}
}  // namespace

bool verify_ed25519_strict(
    std::span<const std::uint8_t> message,
    std::span<const std::uint8_t, 64> signature,
    std::span<const std::uint8_t, 32> public_key) noexcept {
  try {
    // Matches the canonical native-pair manifest byte cap; no unbounded
    // allocations or caller-chosen cryptographic algorithm.
    if (message.size() > 16384 ||
        !canonical_scalar(signature.subspan<32,32>()) ||
        !canonical_point(signature.subspan<0,32>()) ||
        !canonical_point(public_key))
      return false;
    std::vector<unsigned char> signed_message(64 + message.size());
    std::memcpy(signed_message.data(), signature.data(), 64);
    if (!message.empty())
      std::memcpy(signed_message.data() + 64, message.data(),
                  message.size());
    std::vector<unsigned char> opened(signed_message.size());
    unsigned long long output_size = 0;
    if (crypto_sign_open(
            opened.data(), &output_size,
            signed_message.data(),
            static_cast<unsigned long long>(signed_message.size()),
            public_key.data()) != 0 ||
        output_size != message.size())
      return false;
    unsigned int difference = 0;
    for (std::size_t i = 0; i < message.size(); ++i)
      difference |= static_cast<unsigned int>(opened[i] ^ message[i]);
    return difference == 0;
  } catch (...) {
    return false;
  }
}
}  // namespace kmj::supervisor
