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
  std::string active_revision;
  std::string active_native_pair_manifest_sha256;
  // Recovered ONLY from a validated PENDING -> READY transition in the
  // same complete history. An initial READY row cannot invent these slots.
  std::string active_native_pair_slot, active_native_runtime_slot;
  std::string active_archive_sha256, active_runtime_manifest_sha256;
  std::uint64_t active_archive_bytes = 0;
  std::uint64_t highest_accepted_sequence = 0;
  // Exact candidate identity is copied from the last pending/rollback
  // canonical record, never reconstructed from a filename or latest feed.
  // All candidate fields stay empty/zero for a READY journal.
  std::uint64_t candidate_sequence = 0;
  std::string candidate_revision;
  std::string candidate_archive_sha256;
  std::string candidate_manifest_sha256;
  std::string candidate_native_pair_manifest_sha256;
  std::string candidate_native_pair_slot;
  std::string candidate_native_runtime_slot;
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
// Pure proposal only. A caller must separately acquire the real transaction
// lock, prove durable journal custody, bind a pinned signature and attest
// exact running component identity and health before writing any bytes.
// This API never writes a file, restarts a service, or authorizes an action.
// A bounded, pure proposal for a native-pair reservation. The caller must
// independently verify the pinned signature, held stage bytes, enrolled owner,
// scope and protected journal under the transaction lock before appending.
// The returned row is NOT installation or journal-write authority.
struct NativeJournalReservationCandidate {
  std::uint64_t sequence = 0;
  std::string_view revision, archive_sha256, manifest_sha256,
      native_pair_manifest_sha256, native_pair_slot, native_runtime_slot;
  std::uint64_t archive_bytes = 0;
};
bool plan_native_journal_reservation(
    std::string_view exact_file_bytes, std::string_view device,
    std::string_view project, const NativeJournalReservationCandidate& candidate,
    std::string& proposed_append) noexcept;

// First installation: derive canonical protected READY source identity from
// independently signed/held pair + owner grant. Pure; the privileged writer
// MUST recheck signature, owner TokenUser, journal absence and ACL/custody.
bool plan_native_journal_initial_ready(
    std::string_view device, std::string_view project,
    const NativeJournalReservationCandidate& candidate,
    std::string& proposed_genesis) noexcept;

enum class NativeJournalFinalization {
  activated,
  rolled_back,
};
bool plan_native_journal_finalization(
    std::string_view exact_file_bytes,
    NativeJournalFinalization outcome,
    std::string_view observed_device,
    std::string_view observed_project,
    std::uint64_t observed_sequence,
    std::string_view observed_revision,
    std::string& proposed_append) noexcept;
}  // namespace kmj::supervisor
#endif
