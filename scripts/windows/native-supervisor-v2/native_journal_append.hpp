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
} // namespace kmj::supervisor
#endif
