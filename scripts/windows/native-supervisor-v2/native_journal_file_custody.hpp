#pragma once
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include "native_journal_snapshot.hpp"
#include "native_journal_state_machine.hpp"

namespace kmj::supervisor {
// Narrow read-only journal custody evidence from a fixed Program Files name.
// It never proves journal durability, held transaction lock, owner identity,
// signed release, installed pair identity or authority to activate SCM.
enum class NativeJournalFileCustody {
  protected_file_and_canonical_bytes_only,
  missing_read_only,
  unavailable_or_untrusted
};
bool valid_native_journal_file_acl(PSECURITY_DESCRIPTOR descriptor) noexcept;

// Opens exactly the machine-level signed updater root's existing journal,
// with FILE_SHARE_READ only. Root DACL, file owner/DACL, canonical handle
// path, file identity, content SHA256 and legal transitions are verified.
// The snapshot stays non-durable, and nothing is installed or written.
NativeJournalFileCustody observe_native_journal_file_custody(
    NativeJournalSnapshot& snapshot,
    NativeJournalLedgerObservation& ledger) noexcept;
}  // namespace kmj::supervisor
#endif
