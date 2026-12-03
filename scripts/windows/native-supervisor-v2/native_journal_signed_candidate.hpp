#pragma once
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include "native_journal_state_machine.hpp"
#include "native_signed_pair_verifier.hpp"
#include "native_pair_component_handles.hpp"
#include <array>
#include <cstdint>
#include <span>
#include <string_view>

namespace kmj::supervisor {
// Exact canonical unpadded base64url used by native-pair.sig. Clears output
// on malformed input, including nonzero unused tail bits.
bool decode_native_pair_signature(
    std::string_view encoded, std::array<std::uint8_t,64>& output) noexcept;

// Pure ledger↔manifest matching. Caller MUST verify a pinned Elite signature
// separately. A matching candidate cannot mint native install authority.
bool matching_native_journal_candidate_bytes(
    const NativeJournalLedgerObservation& journal,
    const ParsedNativePairManifest& parsed,
    std::span<const std::uint8_t> exact_manifest_bytes) noexcept;

// Bind the verified predecessor/current native pair to the exact READY
// journal identity before any candidate mutation. This is data matching
// only: the caller still needs a pinned signature and protected custody.
bool matching_native_journal_active_bytes(
    const NativeJournalLedgerObservation& journal,
    const ParsedNativePairManifest& parsed,
    std::span<const std::uint8_t> exact_manifest_bytes) noexcept;

// Independent release-manifest signature and exact journal digest, bound to
// the native pair's sequence, revision, runtime archive size and SHA.
bool observe_native_retained_runtime_manifest(
    std::string_view expected_sha256,
    std::span<const std::uint8_t> raw,
    std::string_view encoded_signature,
    std::span<const std::uint8_t,32> owner_public_key,
    const ParsedNativePairManifest& pair) noexcept;

enum class NativeJournalSignedCandidateResult {
  matched_signature_and_open_component_bytes_only,
  no_eligible_pending_candidate,
  signature_manifest_or_file_mismatch
};

// Complete read-only signature+pending journal+3 file digest crosscheck.
// No path opens, journal writes, signing, owner elevation, activation,
// SCM control, journal lock custody or rollback are provided here.
// File handles must have been opened by trusted owner code without writes.
NativeJournalSignedCandidateResult observe_native_signed_pending_candidate(
    const NativeJournalLedgerObservation& journal,
    std::span<const std::uint8_t> exact_manifest_bytes,
    std::span<const std::uint8_t,64> detached_signature,
    std::span<const std::uint8_t,32> owner_public_key,
    NativePairOpenHandles component_handles) noexcept;
}  // namespace kmj::supervisor
#endif
