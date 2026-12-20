#include "native_maintenance_grant_intent_binding.hpp"
#include "native_maintenance_intent_review.hpp"
// CNG declares Windows SDK types (ULONG, NTSTATUS, etc.) in bcrypt.h.
// Import their definitions first on all supported Windows SDKs.
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <bcrypt.h>
#include <array>
#include <string>
#include <utility>
#include <vector>

namespace kmj::supervisor {
namespace {
struct Algorithm final {
  BCRYPT_ALG_HANDLE handle = nullptr;
  ~Algorithm() { if (handle) BCryptCloseAlgorithmProvider(handle, 0); }
};
struct Hash final {
  BCRYPT_HASH_HANDLE handle = nullptr;
  ~Hash() { if (handle) BCryptDestroyHash(handle); }
};
bool digest_grant(std::span<const std::uint8_t> bytes,
                  std::array<std::uint8_t,32>& output) {
  if (bytes.empty() || bytes.size() > 4096) return false;
  Algorithm algorithm{};
  if (!BCRYPT_SUCCESS(BCryptOpenAlgorithmProvider(
          &algorithm.handle, BCRYPT_SHA256_ALGORITHM, nullptr, 0)))
    return false;
  DWORD object_length = 0, hash_length = 0, returned = 0;
  if (!BCRYPT_SUCCESS(BCryptGetProperty(
          algorithm.handle, BCRYPT_OBJECT_LENGTH,
          reinterpret_cast<PUCHAR>(&object_length), sizeof(object_length),
          &returned, 0)) || object_length == 0 || object_length > 8192 ||
      !BCRYPT_SUCCESS(BCryptGetProperty(
          algorithm.handle, BCRYPT_HASH_LENGTH,
          reinterpret_cast<PUCHAR>(&hash_length), sizeof(hash_length),
          &returned, 0)) || hash_length != output.size())
    return false;
  std::vector<std::uint8_t> object(object_length);
  Hash hash{};
  if (!BCRYPT_SUCCESS(BCryptCreateHash(
          algorithm.handle, &hash.handle, object.data(), object_length,
          nullptr, 0, 0)) ||
      !BCRYPT_SUCCESS(BCryptHashData(
          hash.handle, const_cast<PUCHAR>(bytes.data()),
          static_cast<ULONG>(bytes.size()), 0)) ||
      !BCRYPT_SUCCESS(BCryptFinishHash(
          hash.handle, output.data(),
          static_cast<ULONG>(output.size()), 0)))
    return false;
  return true;
}
std::string lower_hex(std::span<const std::uint8_t> bytes) {
  static constexpr char digits[] = "0123456789abcdef";
  std::string result;
  result.reserve(bytes.size()*2);
  for (const auto byte : bytes) {
    result.push_back(digits[byte >> 4]);
    result.push_back(digits[byte & 0x0f]);
  }
  return result;
}
}  // namespace

std::string plan_native_maintenance_signed_intent_review(
    std::string_view ledger, std::span<const std::uint8_t> raw,
    const NativeMaintenanceGrant& expected) noexcept {
  try {
    NativeMaintenanceGrant parsed{};
    NativeMaintenanceIntentReview prior{};
    if (!parse_canonical_native_maintenance_grant(raw, parsed) ||
        !native_maintenance_grant_matches_expected(parsed, expected) ||
        !inspect_native_maintenance_intent_review(ledger, prior) ||
        prior.pending || prior.device != parsed.device ||
        prior.project != parsed.project ||
        prior.owner_sid != parsed.owner_sid ||
        prior.enrollment_id != parsed.enrollment_id ||
        parsed.issued_at < prior.created_at ||
        parsed.issued_at < prior.last_completed_at ||
        parsed.sequence <= prior.last_sequence)
      return {};
    std::array<std::uint8_t,32> grant_sha{};
    if (!digest_grant(raw, grant_sha)) return {};
    const std::string row =
        "{\"schema\":1,\"kind\":\"intent\",\"grantId\":\"" +
        parsed.grant_id + "\",\"grantSha256\":\"" +
        lower_hex(grant_sha) + "\",\"sequence\":" +
        std::to_string(parsed.sequence) + ",\"revision\":\"" +
        parsed.revision + "\",\"originalJournalSha256\":\"" +
        lower_hex(parsed.original_journal_sha256) +
        "\",\"stoppedServicePreimageSha256\":\"" +
        lower_hex(parsed.stopped_service_preimage_sha256) +
        "\",\"predecessorBackupSha256\":\"" +
        lower_hex(parsed.predecessor_backup_sha256) +
        "\",\"replacementPairSha256\":\"" +
        lower_hex(parsed.replacement_pair_sha256) +
        "\",\"installerSha256\":\"" +
        lower_hex(parsed.installer_sha256) + "\",\"issuedAt\":" +
        std::to_string(parsed.issued_at) + ",\"expiresAt\":" +
        std::to_string(parsed.expires_at) + "}\n";
    return classify_native_maintenance_append_review(ledger, row) ==
                   NativeMaintenanceAppendReview::intent_review_only
               ? row : std::string{};
  } catch (...) {
    return {};
  }
}

NativeMaintenanceSignedIntentBinding
verify_native_maintenance_signed_intent_binding(
    std::string_view ledger, std::span<const std::uint8_t> raw,
    std::span<const std::uint8_t,64> signature,
    std::span<const std::uint8_t,32> pinned_public_key, std::uint64_t now,
    const NativeMaintenanceGrant& expected,
    std::string_view proposed) noexcept {
  using Result=NativeMaintenanceSignedIntentBinding;
  try {
    // Do signature validation BEFORE returning any binding marker. Existing
    // signed-grant verifier pins Elite SPKI and independently supplied tuple.
    NativeMaintenanceGrant verified{};
    if (!verify_native_maintenance_grant(
            raw, signature, pinned_public_key, now, expected, verified))
      return Result::rejected;
    const std::string planned =
        plan_native_maintenance_signed_intent_review(ledger,raw,verified);
    if (planned.empty() || proposed != planned ||
        !native_maintenance_grant_matches_expected(verified,expected))
      return Result::rejected;
    return Result::signed_bytes_match_review_only;
  } catch (...) {
    return Result::rejected;
  }
}
}  // namespace kmj::supervisor
