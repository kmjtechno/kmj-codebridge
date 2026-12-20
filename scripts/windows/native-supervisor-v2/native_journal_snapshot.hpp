#pragma once
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <array>
#include <cstdint>

namespace kmj::supervisor {
struct NativeJournalSnapshot {
  std::array<std::uint8_t, 32> sha256{};
  std::uint64_t bytes = 0;
  std::uint32_t records = 0;
  // Framing and hashing are NOT signed/ACL/durability/state-transition
  // attestations and can never mint a TrustedNativeInstallAuthority.
  bool schema_verified = false;
  bool durable = false;
};
enum class NativeJournalSnapshotState {
  framing_and_hash_only,
  canonical_state_transitions_only,
  unavailable_or_untrusted,
};

// Input: an ALREADY OPENED non-reparse journal handle whose trusted caller
// separately verified its absolute fixed path, file ACL, parent root and
// exclusive transaction lock. This API does not open paths, change security,
// create a journal, append, flush or authorize any update.
// ReadFile requires a synchronous seekable file handle without write/delete
// sharing; that sharing/ACL property CANNOT be inferred from a HANDLE here.
NativeJournalSnapshotState read_native_journal_snapshot(
    HANDLE journal, NativeJournalSnapshot& output) noexcept;

// This overload validates canonical transitions against THE SAME in-memory
// bytes hashed from the held handle, before any successful result is exposed.
// Snapshot and ledger outputs are both cleared on failure. Still no proof of
// source ACL, protected lock, journal durability or installation authority.
struct NativeJournalLedgerObservation;
NativeJournalSnapshotState read_native_journal_canonical_snapshot(
    HANDLE journal, NativeJournalSnapshot& output,
    NativeJournalLedgerObservation& ledger) noexcept;
}  // namespace kmj::supervisor
#endif
