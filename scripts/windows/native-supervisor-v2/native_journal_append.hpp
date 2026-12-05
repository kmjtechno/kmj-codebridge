#pragma once
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <string_view>

namespace kmj::supervisor {
// Internal storage primitive only. Its caller must hold the protected root,
// legacy-compatible exclusive transaction lock, verified journal handle and
// authenticated owner/signed transaction evidence. This function cannot
// establish any of those preconditions, and must not be exposed to RPC/CLI.
// It never opens paths, creates files, truncates or retries uncertain writes.
enum class NativeJournalAppendResult {
  rejected_before_write,
  recovery_required,
  flushed_readback_matches,
};
NativeJournalAppendResult append_native_journal_record(
    HANDLE exclusive_journal, std::string_view expected_before,
    std::string_view proposed_record) noexcept;

// Compare only against an independently retained exact pre-write journal
// and exact intended single canonical record. None of these observations
// authorizes a retry, truncation, lock removal or release activation.
enum class NativeJournalCrashObservation {
  exact_prior_bytes_only,
  exact_complete_record_only,
  exact_partial_record_prefix_only,
  unavailable_or_untrusted,
};
NativeJournalCrashObservation classify_native_journal_crash_bytes(
    std::string_view actual, std::string_view expected_before,
    std::string_view intended_record) noexcept;
// Read-only held-handle adapter. Caller must independently establish
// fixed-path ACL custody and exclusivity; never reopen a path here.
NativeJournalCrashObservation observe_native_journal_crash_bytes(
    HANDLE exclusive_journal, std::string_view expected_before,
    std::string_view intended_record) noexcept;
} // namespace kmj::supervisor
#endif
