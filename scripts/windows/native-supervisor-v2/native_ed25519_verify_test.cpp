#include "native_ed25519_verify.hpp"
#include <array>
#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <string_view>

using namespace kmj::supervisor;
namespace {
void require(bool value) {
  if (!value) throw std::runtime_error("ED25519_VECTOR_FAILED");
}
constexpr int hex_digit(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  return -1;
}
template <std::size_t N>
std::array<std::uint8_t, N> decode(std::string_view hex) {
  require(hex.size() == N * 2);
  std::array<std::uint8_t, N> bytes{};
  for (std::size_t i = 0; i < N; ++i) {
    const int hi = hex_digit(hex[2*i]);
    const int lo = hex_digit(hex[2*i+1]);
    require(hi >= 0 && lo >= 0);
    bytes[i] = static_cast<std::uint8_t>((hi << 4) | lo);
  }
  return bytes;
}
}  // namespace

int main() {
  try {
    // RFC 8032 section 7.1 Ed25519 Test 1: empty message.
    const auto pk1 = decode<32>(
        "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
    const auto sig1 = decode<64>(
        "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155"
        "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b");
    const std::array<std::uint8_t, 0> empty{};
    require(verify_ed25519_strict(empty, sig1, pk1));

    // RFC 8032 section 7.1 Ed25519 Test 2: one-byte message.
    const auto pk2 = decode<32>(
        "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c");
    const auto sig2 = decode<64>(
        "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da"
        "085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00");
    const std::array<std::uint8_t, 1> msg{0x72};
    require(verify_ed25519_strict(msg, sig2, pk2));
    auto corrupt = sig2;
    corrupt[0] ^= 0x80;
    require(!verify_ed25519_strict(msg, corrupt, pk2));
    auto wrong_key = pk2;
    wrong_key[0] ^= 0x01;
    require(!verify_ed25519_strict(msg, sig2, wrong_key));
    const std::array<std::uint8_t, 1> wrong_message{0x73};
    require(!verify_ed25519_strict(wrong_message, sig2, pk2));

    // RFC 8032 noncanonical scalar rejection: S >= curve group order.
    corrupt = sig2;
    for (std::size_t i = 32; i < 64; ++i) corrupt[i] = 0xff;
    require(!verify_ed25519_strict(msg, corrupt, pk2));
    // Reject noncanonical point encoding.
    corrupt = sig2;
    for (std::size_t i = 0; i < 32; ++i) corrupt[i] = 0xff;
    require(!verify_ed25519_strict(msg, corrupt, pk2));
    auto bad_key = pk2;
    for (auto& byte : bad_key) byte = 0xff;
    require(!verify_ed25519_strict(msg, sig2, bad_key));
    // Bound against oversized adversarial manifests.
    std::array<std::uint8_t, 16385> oversized{};
    require(!verify_ed25519_strict(oversized, sig2, pk2));
    std::cout << "NATIVE_ED25519_STRICT_RFC8032=PASS\n";
    return 0;
  } catch (...) {
    std::cerr << "NATIVE_ED25519_STRICT_RFC8032=FAIL\n";
    return 1;
  }
}
