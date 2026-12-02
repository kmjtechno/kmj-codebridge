#pragma once
#ifdef _WIN32
#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

namespace kmj::supervisor {
// Pure bounded canonical JSONL + legal transition validation. This is NOT
// proof of protected journal file custody, root ACL, durable flush or an
// owner-signed release. No filesystem or runtime actions are performed.
enum class NativeJournalState {
  ready,
  pending,
  rolled_back
};
struct NativeJournalLedgerObservation {
  NativeJournalState state = NativeJournalState::ready;
  std::uint64_t active_sequence = 0;
  std::uint64_t highest_accepted_sequence = 0;
  // Exact candidate identity is copied from the last pending/rollback
  // canonical record, never reconstructed from a filename or latest feed.
  // All candidate fields stay empty/zero for a READY journal.
  std::uint64_t candidate_sequence = 0;
  std::string candidate_revision;
  std::string candidate_archive_sha256;
  std::string candidate_manifest_sha256;
  std::uint64_t candidate_archive_bytes = 0;
  std::uint32_t records = 0;
  std::string device;
  std::string project;
  bool canonical_state_transitions_verified = false;
  bool durable = false;
  bool activation_authorized = false;
};

// Matches canonical v1 JSON.stringify row shape in
// src/windows-update-journal.js and storage transitions. Strict fixed
// field order and ASCII scope/digests; reject duplicate/extra/escaped keys.
bool validate_native_journal_canonical_state(
    std::string_view exact_file_bytes,
    NativeJournalLedgerObservation& output) noexcept;
}  // namespace kmj::supervisor
#endif
