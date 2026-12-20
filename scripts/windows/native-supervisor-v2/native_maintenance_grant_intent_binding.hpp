#pragma once
#ifdef _WIN32
#include <array>
#include <cstdint>
#include <span>
#include <string>
#include <string_view>
#include "native_signed_pair_verifier.hpp"

namespace kmj::supervisor {
// Cryptographic-to-canonical-intent consistency only; this neither opens a
// protected ledger nor issues/consumes a grant or authorizes an SCM action.
// The expected grant MUST be independently assembled from original protected
// journal, owner, STOPPED fixed SCM service, backup and signed installer.
enum class NativeMaintenanceSignedIntentBinding {
  rejected,
  signed_bytes_match_review_only
};

// Builds only an UNTRUSTED in-memory review row from canonical grant bytes.
// No signature, installed process, held path, exclusive fence or mutation.
// Empty means that the grant, original canonical ledger or identity/sequence
// cannot produce exactly one safely bounded next maintenance-intent row.
std::string plan_native_maintenance_signed_intent_review(
    std::string_view existing_canonical_ledger,
    std::span<const std::uint8_t> canonical_grant,
    const NativeMaintenanceGrant& independently_expected) noexcept;

// A valid signature + exact intended row is not yet an executable capability.
// An actual protected writer MUST independently recheck the same signed grant,
// original held NTFS bytes and identity, owner TokenUser, one-use consumption,
// backup, signed images and durable rollback under one unbroken fence.
NativeMaintenanceSignedIntentBinding
verify_native_maintenance_signed_intent_binding(
    std::string_view existing_canonical_ledger,
    std::span<const std::uint8_t> canonical_grant,
    std::span<const std::uint8_t, 64> signature,
    std::span<const std::uint8_t, 32> pinned_public_key,
    std::uint64_t now,
    const NativeMaintenanceGrant& independently_expected,
    std::string_view proposed_exact_row) noexcept;
}  // namespace kmj::supervisor
#endif
